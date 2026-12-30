/** Off switches of the libraries inside our engines that report usage by themselves. */
const REPORTS_OFF = {
  // ONNX Runtime, to Microsoft: the first on Linux and macOS, the second on Windows, where the first does nothing.
  ORT_DISABLE_TELEMETRY: '1',
  ORT_RUNNING_UNIT_TESTS: '1',
  // Hugging Face's Python libraries, vLLM, and tools that follow the shared switch.
  HF_HUB_DISABLE_TELEMETRY: '1',
  VLLM_NO_USAGE_STATS: '1',
  DO_NOT_TRACK: '1'
} as const;

/** The environment every program we start for a model gets: the computer's own, with those reports off whatever it says. */
export const quietEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...env, ...REPORTS_OFF });
