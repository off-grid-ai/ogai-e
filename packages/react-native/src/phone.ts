import { NativeModules, Platform } from 'react-native';
import { getBackendDevicesInfo } from '@ogai/llama.rn';
import type { LlamaDeviceInfo, PhoneIdentity } from './chips';
import { phoneFrom, type Phone } from './facts';

export { phoneFrom, RANKING, type Phone } from './facts';

type OgaiDeviceModule = { identity?: () => Promise<PhoneIdentity>; prepareEngine?: () => Promise<boolean> };

async function readIdentity(): Promise<PhoneIdentity> {
  const os = Platform.OS === 'ios' ? 'ios' : 'android';
  const native = NativeModules.OgaiDevice as OgaiDeviceModule | undefined;
  if (!native?.identity) {
    // Without the native module we know the OS and nothing about the chip, so every accelerator that needs a
    // checked chip stays off. Rebuild the app after installing the package to link it.
    return { os };
  }
  return { ...(await native.identity()), os };
}

/** Android: load llama.rn and ask for one Hexagon session before the backend opens, so no phone hangs probing 16. */
async function prepareEngine(): Promise<void> {
  const native = NativeModules.OgaiDevice as OgaiDeviceModule | undefined;
  await native?.prepareEngine?.().catch(() => false);
}

let probing: Promise<Phone> | null = null;

/** This phone, as the router sees it. Read once: the chip does not change while the app runs. */
export function phone(): Promise<Phone> {
  probing ??= (async () => {
    const identity = await readIdentity();
    await prepareEngine();
    const llamaDevices = await getBackendDevicesInfo().catch(() => []);
    return phoneFrom(identity, llamaDevices as LlamaDeviceInfo[]);
  })();
  probing.catch(() => {
    probing = null;
  });
  return probing;
}
