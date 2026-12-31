import { execFile } from 'node:child_process';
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

/** The first NVIDIA card's memory from nvidia-smi, or null when there is no NVIDIA card or driver. */
export async function nvidiaMemory(): Promise<CardMemory | null> {
  try {
    const { stdout } = await run(
      'nvidia-smi',
      ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'],
      {
        timeout: 15_000,
        windowsHide: true
      }
    );
    const [totalMB, freeMB] = (stdout.split(/\r?\n/)[0] ?? '').split(',').map(n => Number(n.trim()));
    return totalMB && Number.isFinite(freeMB) ? { totalMB, freeMB } : null;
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

/** The NVIDIA driver version from nvidia-smi, or null when there is no NVIDIA card or driver. */
export async function nvidiaDriver(): Promise<string | null> {
  try {
    const { stdout } = await run('nvidia-smi', ['--query-gpu=driver_version', '--format=csv,noheader'], {
      timeout: 15_000,
      windowsHide: true
    });
    const version = stdout.split(/\r?\n/)[0]?.trim();
    return version && /^\d+(\.\d+)+$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** Whether NVIDIA's driver is on this computer, and new enough for CUDA 12 where its version can be read without running a program. */
export function hasNvidia(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32')
    return fs.existsSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvcuda.dll'));
  if (platform !== 'linux') return false;
  try {
    const version = /Kernel Module.*?\s(\d+(?:\.\d+)+)\s/.exec(
      fs.readFileSync('/proc/driver/nvidia/version', 'utf8')
    )?.[1];
    return nvidiaDriverMeets(version ?? null, NVIDIA_DRIVER_FLOORS.cuda12.linux);
  } catch {
    return false;
  }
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
