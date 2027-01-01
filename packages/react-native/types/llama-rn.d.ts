// The slice of @ogai/llama.rn this package uses, as its own types declare it, so the workspace typechecks without
// installing the engine (its postinstall downloads native binaries). Not shipped; apps use the real package's types.
declare module '@ogai/llama.rn' {
  export const BuildInfo: { number: string; commit: string } | undefined;
  export function installJsi(): Promise<void>;
  export interface NativeBackendDeviceInfo {
    backend: string;
    type: string;
    deviceName: string;
    maxMemorySize: number;
    ops?: number;
    metadata?: Record<string, unknown>;
  }
  export interface ToolCall {
    type: 'function';
    id?: string;
    function: { name: string; arguments: string };
  }
  export interface TokenData {
    token: string;
    /** The answer, the thinking and the tool calls so far, each whole. */
    content?: string;
    reasoning_content?: string;
    tool_calls?: ToolCall[];
    /** Everything written so far, marks included. */
    accumulated_text?: string;
  }
  export interface NativeCompletionResult {
    text: string;
    content: string;
    reasoning_content: string;
    tool_calls: ToolCall[];
    tokens_predicted: number;
    tokens_evaluated: number;
    truncated: boolean;
    stopped_eos: boolean;
    stopped_word: string;
    stopped_limit: number;
    context_full: boolean;
    interrupted: boolean;
    timings: { prompt_per_second: number; predicted_per_second: number };
    completion_probabilities?: { probs: { tok_id: number; prob: number }[] }[];
  }
  export interface ChatPart {
    type: string;
    text?: string;
    image_url?: { url?: string };
    input_audio?: { format: string; url?: string; data?: string };
  }
  export interface RNLlamaOAICompatibleMessage {
    role: string;
    content?: string | ChatPart[];
    tool_calls?: ToolCall[];
    tool_call_id?: string;
    name?: string;
  }
  export interface CompletionParams {
    messages?: RNLlamaOAICompatibleMessage[];
    prompt?: string;
    media_paths?: string[];
    jinja?: boolean;
    tools?: object;
    tool_choice?: string;
    n_predict?: number;
    temperature?: number;
    top_p?: number;
    top_k?: number;
    penalty_repeat?: number;
    stop?: string[];
    ctx_shift?: boolean;
    ignore_eos?: boolean;
    n_probs?: number;
    post_sampling_probs?: boolean;
    enable_thinking?: boolean;
    thinking_budget_tokens?: number;
    reasoning_format?: 'none' | 'auto' | 'deepseek';
  }
  export interface TemplateCaps {
    tools: boolean;
    toolCalls: boolean;
  }
  export class LlamaContext {
    id: number;
    gpu: boolean;
    reasonNoGPU: string;
    gpuFallbackFrom: string;
    devices?: string[];
    model: {
      nEmbd: number;
      nParams: number;
      metadata: object;
      chatTemplates: { jinja: { toolUse: boolean; defaultCaps: TemplateCaps; toolUseCaps?: TemplateCaps } };
    };
    parallel: {
      enable(config?: { n_parallel?: number; n_batch?: number }): Promise<unknown>;
      rerank(query: string, documents: string[]): Promise<{ promise: Promise<{ index: number; score: number }[]> }>;
    };
    completion(params: CompletionParams, callback?: (data: TokenData) => void): Promise<NativeCompletionResult>;
    stopCompletion(): Promise<void>;
    getFormattedChat(
      messages: RNLlamaOAICompatibleMessage[],
      template?: string | null,
      params?: { jinja?: boolean; add_generation_prompt?: boolean; enable_thinking?: boolean; tools?: object }
    ): Promise<{ prompt: string; media_paths?: string[] }>;
    tokenize(text: string): Promise<{ tokens: number[] }>;
    detokenize(tokens: number[]): Promise<string>;
    bench(pp: number, tg: number, pl: number, nr: number): Promise<{ speedTg: number; nGpuLayers: number }>;
    embedding(text: string): Promise<{ embedding: number[] }>;
    initMultimodal(options: { path: string; use_gpu?: boolean }): Promise<boolean>;
    getMultimodalSupport(): Promise<{ vision: boolean; audio: boolean }>;
    saveSession(path: string): Promise<number>;
    loadSession(path: string): Promise<{ tokens_loaded: number }>;
    holdState(): Promise<boolean>;
    restoreHeldState(): Promise<boolean>;
    clearCache(clearData?: boolean): Promise<void>;
    release(): Promise<void>;
  }
  export interface ContextParams {
    model: string;
    n_ctx?: number;
    n_gpu_layers?: number;
  }
  export function initLlama(params: ContextParams, onProgress?: (progress: number) => void): Promise<LlamaContext>;
  export function loadLlamaModelInfo(path: string): Promise<object>;
  export function getBackendDevicesInfo(): Promise<NativeBackendDeviceInfo[]>;
  export function toggleNativeLog(enabled: boolean): Promise<void>;
  export function addNativeLogListener(listener: (level: string, text: string) => void): { remove: () => void };
}
