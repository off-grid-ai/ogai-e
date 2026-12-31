import { NativeModules, Platform } from 'react-native';
import { getBackendDevicesInfo } from '@ogai/llama.rn';
import type { EngineDevice } from '@ogai/router';
import type { LlamaDeviceInfo, PhoneIdentity } from './chips';
import { phoneFrom, type Phone } from './facts';
import { hasLiteRt, readLiteRtNpu } from './litert';
import type { LiteRtNpu } from './litertNpu';

export { phoneFrom, RANKING, type Phone } from './facts';

type OgaiDeviceModule = { identity?: () => Promise<PhoneIdentity> };

async function readIdentity(): Promise<PhoneIdentity> {
  const os = Platform.OS === 'ios' ? 'ios' : 'android';
  const osVersion = String(Platform.Version ?? '');
  const native = NativeModules.OgaiDevice as OgaiDeviceModule | undefined;
  if (!native?.identity) {
    // Without the native module we know the OS and nothing about the chip, so every accelerator that needs a
    // checked chip stays off. Rebuild the app after installing the package to link it.
    return { os, osVersion };
  }
  return { ...(await native.identity()), os, osVersion };
}

interface Read {
  identity: PhoneIdentity;
  llamaDevices: LlamaDeviceInfo[];
  litert?: { npu?: LiteRtNpu };
}
let probing: Promise<Read> | null = null;

async function readLiteRt(): Promise<Pick<Read, 'litert'>> {
  if (!hasLiteRt()) return {};
  const npu = await readLiteRtNpu();
  return { litert: npu ? { npu } : {} };
}

/** This phone, as the router sees it. Read once: the chip does not change while the app runs. */
export async function phone(verified: readonly EngineDevice[] = [], model?: string): Promise<Phone> {
  probing ??= (async () => ({
    identity: await readIdentity(),
    llamaDevices: (await getBackendDevicesInfo().catch(() => [])) as LlamaDeviceInfo[],
    ...(await readLiteRt())
  }))();
  const read = probing;
  try {
    const { identity, llamaDevices, litert } = await read;
    // An engine that listed nothing may answer next time; a phone always has at least its CPU.
    if (!llamaDevices.length) probing = null;
    return phoneFrom(identity, llamaDevices, verified, model, litert);
  } catch (error) {
    probing = null;
    throw error;
  }
}
