import { execFile, execFileSync, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NVIDIA_DRIVER_FLOORS, nvidiaDriverMeets } from '@ogai/router';

const run = promisify(execFile);

/** The graphics library an engine pack is built for. Every pack also carries processor-only engines. */
export type PackChip = 'cuda' | 'metal' | 'vulkan' | 'cpu';

export interface Machine {
  platform: NodeJS.Platform;
  arch: string;
  /** The NVIDIA driver version, when nvidia-smi answers. */
  nvidiaDriver: string | null;
  /** The pack this machine runs fastest on. */
  chip: PackChip;
}

export interface CardMemory {
  totalMB: number;
  freeMB: number;
}

/**
 * Where the driver puts nvidia-smi. It is run from one of these and never looked up on PATH, where a folder anyone can
 * write to could stand in for it. GPU containers mount it in /usr/local/nvidia/bin, and Windows gives it to its Linux
 * (WSL) in /usr/lib/wsl/lib.
 */
const NVIDIA_SMI: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  win32: ['C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'],
  linux: [
    '/usr/bin/nvidia-smi',
    '/usr/local/bin/nvidia-smi',
    '/usr/local/nvidia/bin/nvidia-smi',
    '/usr/lib/wsl/lib/nvidia-smi',
    '/run/current-system/sw/bin/nvidia-smi'
  ]
};

/** The installed nvidia-smi, or undefined where the driver put none. */
export const nvidiaSmi = (
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = fs.existsSync
): string | undefined => NVIDIA_SMI[platform]?.find(file => exists(file));

const MEMORY_QUERY = ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'];

/** Which of the cards a question is about. */
type PickCard = (cards: readonly CardMemory[]) => CardMemory | undefined;
const first: PickCard = cards => cards[0];
export const largest: PickCard = cards => [...cards].sort((a, b) => b.totalMB - a.totalMB)[0];
export const emptiest: PickCard = cards => [...cards].sort((a, b) => b.freeMB - a.freeMB)[0];

/** The cards in nvidia-smi's answer to MEMORY_QUERY, in its order. */
export const cardsSaid = (said: string): CardMemory[] =>
  said.split(/\r?\n/).flatMap(line => {
    const [totalMB, freeMB = NaN] = line.split(',').map(n => Number(n.trim()));
    return totalMB && Number.isFinite(freeMB) ? [{ totalMB, freeMB }] : [];
  });

/** An NVIDIA card's memory from nvidia-smi, the first one's unless told which, or null when there is no NVIDIA card or
 *  driver. */
export async function nvidiaMemory(pick: PickCard = first): Promise<CardMemory | null> {
  const program = nvidiaSmi();
  if (!program) return null;
  return run(program, MEMORY_QUERY, { timeout: 15_000, windowsHide: true }).then(
    ({ stdout }) => pick(cardsSaid(stdout)) ?? null,
    () => null
  );
}

/** The memory of the NVIDIA card with the most of it free, where a clip is made, for a caller that can't wait. It holds up
 *  the whole program for as long as nvidia-smi takes. */
export function nvidiaMemoryNow(): CardMemory | null {
  const program = nvidiaSmi();
  if (!program) return null;
  try {
    const stdio: StdioOptions = ['ignore', 'pipe', 'ignore'];
    const said = execFileSync(program, MEMORY_QUERY, { timeout: 2000, encoding: 'utf8', stdio, windowsHide: true });
    return emptiest(cardsSaid(said)) ?? null;
  } catch {
    return null;
  }
}

/** Memory programs can still get, in MB: what is free, and what the system only keeps files in. */
export async function freeRamMB(): Promise<number> {
  const free = os.freemem() / 2 ** 20;
  if (process.platform === 'linux') return meminfoAvailableMB(readText('/proc/meminfo') ?? '') ?? free;
  if (process.platform !== 'darwin') return free;
  const { stdout } = await run('vm_stat', [], { timeout: 5000 }).catch(() => ({ stdout: '' }));
  return vmStatAvailableMB(stdout) ?? free;
}

export function meminfoAvailableMB(meminfo: string): number | undefined {
  const kB = /^MemAvailable:\s+(\d+) kB/m.exec(meminfo)?.[1];
  return kB ? Number(kB) / 1024 : undefined;
}

/** macOS: its free pages leave out the files it keeps in memory, which it gives up at once. */
export function vmStatAvailableMB(vmStat: string): number | undefined {
  const page = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const pages = ['Pages free', 'File-backed pages', 'Pages purgeable'].map(name =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(vmStat)?.[1] ?? NaN)
  );
  const bytes = page * pages.reduce((sum, count) => sum + count, 0);
  return Number.isFinite(bytes) ? bytes / 2 ** 20 : undefined;
}

/** "Kernel Module  580.82.07", also "Open Kernel Module for x86_64  580.82.07". */
export const linuxDriverVersion = (said: string): string | null =>
  /Kernel Module.*?\s(\d+(?:\.\d+)+)\s/i.exec(said)?.[1] ?? null;

const kernelDriver = (): string => readText('/proc/driver/nvidia/version') ?? '';

/** The NVIDIA driver version, or null when there is no driver or it does not say. Linux's own kernel has it in a file;
 *  elsewhere, and in the Linux inside Windows, nvidia-smi is asked. */
export async function nvidiaDriver(): Promise<string | null> {
  const known = process.platform === 'linux' ? linuxDriverVersion(kernelDriver()) : null;
  const program = nvidiaSmi();
  if (known || !program) return known;
  try {
    const { stdout } = await run(program, ['--query-gpu=driver_version', '--format=csv,noheader'], {
      timeout: 15_000,
      windowsHide: true
    });
    const version = stdout.split(/\r?\n/)[0]?.trim();
    return version && /^\d+(\.\d+)+$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** Whether an NVIDIA card and its driver are on this computer, whatever the version. Starts no program. On Linux the
 *  card's own device says so: the driver can be loaded with no card to drive. */
export function hasNvidiaDriver(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32')
    return fs.existsSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvcuda.dll'));
  if (platform !== 'linux') return false;
  if (fs.existsSync('/usr/lib/wsl/lib/nvidia-smi')) return true;
  try {
    return fs.readdirSync('/dev').some(name => /^nvidia\d+$/.test(name));
  } catch {
    return false;
  }
}

/** Whether the driver is there, and new enough for CUDA 12 where its version can be read without running a program. */
export function hasNvidia(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux'
    ? nvidiaDriverMeets(linuxDriverVersion(kernelDriver()), NVIDIA_DRIVER_FLOORS.cuda12.linux)
    : hasNvidiaDriver(platform);
}

/**
 * The pack for a machine: Metal on Apple silicon; the processor on an Intel Mac; CUDA on Linux with an NVIDIA driver new enough for CUDA 12;
 * Vulkan everywhere else, which runs on any graphics card and falls back to the processor by itself.
 */
export function packChip(platform: NodeJS.Platform, arch: string, driver: string | null): PackChip {
  if (platform === 'darwin') return arch === 'arm64' ? 'metal' : 'cpu';
  if (platform === 'linux' && arch === 'x64' && nvidiaDriverMeets(driver, NVIDIA_DRIVER_FLOORS.cuda12.linux)) {
    return 'cuda';
  }
  return 'vulkan';
}

export async function probeMachine(): Promise<Machine> {
  const platform = process.platform;
  const arch = process.arch;
  const driver = platform === 'darwin' ? null : await nvidiaDriver();
  return { platform, arch, nvidiaDriver: driver, chip: packChip(platform, arch, driver) };
}

/** The cores a Linux container may use (cgroup v2's `cpu.max`, or v1's quota and period), or null without a limit. */
export function coreQuota(read: (file: string) => string | null = readText): number | null {
  const v2 = read('/sys/fs/cgroup/cpu.max');
  const [quota, period] = v2
    ? v2.trim().split(/\s+/)
    : [read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'), read('/sys/fs/cgroup/cpu/cpu.cfs_period_us')];
  // No limit is written as `max` or -1.
  const cores = Number(quota) / Number(period);
  return Number.isFinite(cores) && cores > 0 ? cores : null;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Whole cores to plan threads with, never below 1. */
export function usableCores(logical: number, quota: number | null): number {
  return Math.max(1, quota === null ? logical : Math.min(logical, Math.floor(quota)));
}

/** One line for the start-up banner. */
export function describeMachine(machine: Machine): string {
  const gpu = machine.nvidiaDriver ? `NVIDIA driver ${machine.nvidiaDriver}` : `${os.cpus()[0]?.model ?? 'CPU'}`;
  return `${machine.platform}-${machine.arch}, ${gpu}`;
}
