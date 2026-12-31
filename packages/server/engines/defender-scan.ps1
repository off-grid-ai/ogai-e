# Windows Defender must find nothing in an unpacked Windows engine pack.
#
#   powershell -ExecutionPolicy Bypass -File defender-scan.ps1 <folder>
#
# It scans every file with up-to-date definitions and removes nothing. First it scans the harmless EICAR test file every
# antivirus knows, so that a scan which finds nothing means something.
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
$folderPath = (Resolve-Path $Folder).Path
$defender = Get-ChildItem "$env:ProgramData\Microsoft\Windows Defender\Platform\*\MpCmdRun.exe" -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
if (-not $defender) { $defender = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" }
if (-not (Test-Path $defender)) { throw 'This Windows has no Defender' }
$out = Join-Path $env:TEMP "defender-$PID.txt"

function Invoke-Defender([string]$Arguments) {
  $run = Start-Process $defender $Arguments -PassThru -NoNewWindow -Wait -RedirectStandardOutput $out
  return $run.ExitCode
}
# With remediation off, Defender also scans the folders it is told to leave alone, as GitHub's runners tell it.
function Test-Folder([string]$Path) { return Invoke-Defender "-Scan -ScanType 3 -File `"$Path`" -DisableRemediation" }

[void](Invoke-Defender '-SignatureUpdate')
$status = Get-MpComputerStatus
"Defender definitions $($status.AntivirusSignatureVersion), $($status.AntivirusSignatureAge) days old"
if ($status.AntivirusSignatureAge -gt 3) { throw 'Defender is out of date, so this scan would prove little' }

$control = Join-Path $env:TEMP "defender-control-$PID"
[void](New-Item -ItemType Directory -Force $control)
try {
  # In two pieces, so that this script is not taken for the test file itself.
  try { [IO.File]::WriteAllText("$control\eicar.com", 'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-' + 'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*') } catch {}
  $caught = (Test-Folder $control) -eq 2 -or -not (Test-Path "$control\eicar.com")
} finally { Remove-Item -Recurse -Force $control -ErrorAction SilentlyContinue }
if (-not $caught) { throw 'Defender missed its own test file, so its scans prove nothing here' }

$files = @(Get-ChildItem $folderPath -Recurse -File).Count
$code = Test-Folder $folderPath
Get-Content $out | Where-Object { $_.Trim() }
Remove-Item $out -ErrorAction SilentlyContinue
if ($code -ne 0) { "DEFENDER FOUND SOMETHING in $folderPath (exit $code)"; exit 1 }
"Defender finds nothing in $files files"
