#!/usr/bin/env node
// Every Windows program and library in an engine pack must find each DLL it needs on a clean Windows: beside it, as part
// of Windows, or for NVIDIA's libraries in the pack's cuda-runtime folder. Microsoft's C++ runtime (MSVCP140.dll and
// others) is not part of Windows: without it beside them, search and page reading start only on computers that happen to
// have it.
//
//   node packages/server/engines/check-windows-dlls.mjs <engine folder>
//
// It reads the files' own import tables, so it runs on any system. Of the DLLs loaded later, on first use, it knows only
// the ones in LOADED_LATER.
import fs from 'node:fs';
import path from 'node:path';

/** What every supported Windows has, lowercase, and the loaders a graphics or NPU driver puts there (nvcuda, vulkan-1,
 *  ze_loader, opencl): an engine that needs one runs only where that driver is. */
const WINDOWS_DLLS = new Set(
  `advapi32 advapi32res authz bcrypt bcryptprimitives cabinet cfgmgr32 clbcatq comctl32 comdlg32
  crypt32 cryptbase cryptnet cryptsp d2d1 d3d10warp d3d11 d3d12 d3d9 d3dcompiler_47 dbgeng dbghelp
  dcomp ddraw devobj dhcpcsvc dinput8 dnsapi dpapi dsound dwmapi dwrite dxcore dxgi dxva2 esent
  evr fltlib gdi32 gdi32full gdiplus glu32 hid imagehlp imm32 iphlpapi kernel32 kernelbase ksuser
  mf mfplat mfreadwrite mfuuid mpr msacm32 msasn1 mscms msctf msi msimg32 mswsock msvcrt ncrypt
  netapi32 normaliz ntdll ntmarta ole32 oleacc oleaut32 opengl32 pdh powrprof profapi propsys
  psapi rpcrt4 rstrtmgr sechost secur32 setupapi shcore shell32 shlwapi sspicli ucrtbase urlmon
  user32 userenv usp10 uxtheme version winhttp wininet winmm winspool wintrust wldap32 wlanapi
  ws2_32 wsock32 wtsapi32 xinput1_4 dxva2 mfcore ninput nvcuda vulkan-1 ze_loader libcdsprpc opencl comppkgsup windows.storage
  combase avrt avicap32 wevtapi wer winusb hidparse srvcli netutils samcli logoncli wkscli cryptui credui`
    .split(/\s+/)
    .filter(Boolean)
)

/** DLLs a program loads on first use and looks for only in its own folder. Without the DirectX compiler, LiteRT can't
 *  start on any graphics card. repack.sh puts it there from ort-server's folder. */
const LOADED_LATER = { 'litert-server.exe': ['dxcompiler.dll', 'dxil.dll'] }

/** The DLL names a PE file imports (not delay-loaded), or null when the file is not PE. */
function peImports(file) {
  const buf = fs.readFileSync(file)
  if (buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null
  const pe = buf.readUInt32LE(0x3c)
  if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x00004550) return null
  const sections = buf.readUInt16LE(pe + 6)
  const optionalSize = buf.readUInt16LE(pe + 20)
  const optional = pe + 24
  const magic = buf.readUInt16LE(optional)
  const dataDirs = optional + (magic === 0x20b ? 112 : 96)
  const importRva = buf.readUInt32LE(dataDirs + 8)
  if (!importRva) return []
  const table = optional + optionalSize
  const offset = (rva) => {
    for (let i = 0; i < sections; i++) {
      const s = table + i * 40
      const va = buf.readUInt32LE(s + 12)
      const size = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16))
      if (rva >= va && rva < va + size) return rva - va + buf.readUInt32LE(s + 20)
    }
    return -1
  }
  const names = []
  for (let entry = offset(importRva); entry >= 0 && entry + 20 <= buf.length; entry += 20) {
    const nameRva = buf.readUInt32LE(entry + 12)
    if (!nameRva) break
    const at = offset(nameRva)
    if (at < 0) break
    names.push(buf.toString('latin1', at, buf.indexOf(0, at)))
  }
  return names
}


const root = process.argv[2]
if (!root || !fs.existsSync(root)) {
  console.error('node check-windows-dlls.mjs <engine folder>')
  process.exit(2)
}
const namesIn = (dir) => new Set(fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => name.toLowerCase()) : [])
const nvidia = namesIn(path.join(root, 'bin', 'cuda-runtime'))
const partOfWindows = (name) => /^(api-ms-win|ext-ms)-/.test(name) || WINDOWS_DLLS.has(name.replace(/\.(dll|drv|sys)$/, ''))
let missing = 0
for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(exe|dll)$/i.test(entry.name)) continue
  const beside = namesIn(entry.parentPath)
  const absent = (peImports(path.join(entry.parentPath, entry.name)) ?? []).filter((dll) => {
    const name = dll.toLowerCase()
    return !beside.has(name) && !nvidia.has(name) && !partOfWindows(name)
  })
  absent.push(...(LOADED_LATER[entry.name.toLowerCase()] ?? []).filter((dll) => !beside.has(dll)))
  if (!absent.length) continue
  missing++
  console.error(`${path.relative(root, path.join(entry.parentPath, entry.name))} needs ${absent.join(', ')}`)
}
if (missing) {
  console.error(`${missing} programs or libraries would not load on a clean Windows.`)
  process.exit(1)
}
