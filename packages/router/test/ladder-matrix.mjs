// The input matrix for the one-router proof: every modality x preference x realistic desktop scan.
export const MODALITIES = ['llm', 'image', 'video', 'stt', 'tts', 'grounding', 'decision', 'embeddings'];
export const PREFERENCES = ['auto', 'cuda', 'vulkan', 'metal', 'webgpu', 'directml', 'cpu'];

const cand = (id, backend, usable = true) => ({
  id,
  backend,
  usable,
  ...(usable ? {} : { reason: { code: 'no-device' } })
});
const scan = list => Object.fromEntries(MODALITIES.map(m => [m, list.map(([b, u]) => cand(`${m}-${b}`, b, u))]));

const base = (platform, arch, engines, extra = {}) => ({
  platform,
  arch,
  engines,
  nvidiaDriver: null,
  pack: { offered: false, installed: false },
  onnxCuda: { usable: false, reason: { code: 'needs-pack' } },
  demoted: {},
  ...extra
});

export const FACTS = {
  mac: base('darwin', 'arm64', scan([['metal'], ['cpu']])),
  macCpuOnly: base('darwin', 'arm64', scan([['cpu']])),
  linuxNvidia: base('linux', 'x64', scan([['cuda'], ['vulkan'], ['cpu']]), { nvidiaDriver: '580' }),
  linuxNvidiaPack: base('linux', 'x64', scan([['cuda'], ['vulkan'], ['cpu']]), {
    nvidiaDriver: '580',
    pack: { offered: true, installed: true },
    onnxCuda: { usable: true }
  }),
  linuxCudaUnusable: base('linux', 'x64', scan([['cuda', false], ['vulkan'], ['cpu']])),
  linuxVulkanDemoted: base('linux', 'x64', scan([['cuda'], ['vulkan'], ['cpu']]), {
    demoted: { llm: ['cuda'], image: ['vulkan'], stt: ['cuda', 'vulkan'] }
  }),
  linuxCpu: base('linux', 'x64', scan([['cpu']])),
  linuxNoCpuEngine: base('linux', 'x64', scan([['vulkan']])),
  linuxEmpty: base('linux', 'x64', {}),
  winNvidia: base('win32', 'x64', scan([['cuda'], ['vulkan'], ['cpu']]), {
    nvidiaDriver: '580',
    onnxCuda: { usable: true }
  }),
  winAmd: base('win32', 'x64', scan([['vulkan'], ['cpu']]))
};

export function* cases() {
  for (const [name, facts] of Object.entries(FACTS))
    for (const modality of MODALITIES)
      for (const preference of PREFERENCES) yield { name, facts, modality, preference };
}
