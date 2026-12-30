import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';
import { NVIDIA_DRIVER_FLOORS, nvidiaDriverMeets } from '@ogai/router';

const run = promisify(execFile);

/** The graphics library an engine pack is built for. Every pack also carries processor-only engines. */
export type PackChip = 'cuda' | 'metal' | 'vulkan';

export interface Machine {
  platform: NodeJS.Platform;
  arch: string;
  /** The NVIDIA driver version, when nvidia-smi answers. */
  nvidiaDriver: string | null;
  /** The pack this machine runs fastest on. */
  chip: PackChip;
}

/** The first NVIDIA card's memory from nvidia-smi, in MB, or null when there is no NVIDIA card or driver. */
export async function nvidiaMemory(): Promise<{ totalMB: number; freeMB: number } | null> {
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

/**
 * The pack for a machine: Metal on Apple silicon; CUDA on Linux with an NVIDIA driver new enough for CUDA 12;
 * Vulkan everywhere else, which runs on any graphics card and falls back to the processor by itself.
 */
export function packChip(platform: NodeJS.Platform, arch: string, driver: string | null): PackChip {
  if (platform === 'darwin' && arch === 'arm64') return 'metal';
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
