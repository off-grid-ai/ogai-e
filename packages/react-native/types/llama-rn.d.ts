// The slice of @ogai/llama.rn this package uses, as its own types declare it, so the workspace typechecks without
// installing the engine (its postinstall downloads native binaries). Not shipped; apps use the real package's types.
declare module '@ogai/llama.rn' {
  export interface NativeBackendDeviceInfo {
    backend: string;
    type: string;
    deviceName: string;
    maxMemorySize: number;
    ops?: number;
    metadata?: Record<string, unknown>;
  }
  export interface TokenData {
    token: string;
  }
  export interface NativeCompletionResult {
    text: string;
    content: string;
    reasoning_content: string;
    tokens_predicted: number;
    tokens_evaluated: number;
    timings: { prompt_per_second: number; predicted_per_second: number };
  }
  export interface CompletionParams {
    messages?: { role: string; content?: string | { type: string; text?: string; image_url?: { url?: string } }[] }[];
    jinja?: boolean;
    n_predict?: number;
    temperature?: number;
    top_p?: number;
    stop?: string[];
    enable_thinking?: boolean;
    reasoning_format?: 'none' | 'auto' | 'deepseek';
  }
  export interface ContextParams {
    model: string;
    n_ctx?: number;
    n_batch?: number;
    n_ubatch?: number;
    n_gpu_layers?: number;
    devices?: string[];
    flash_attn_type?: 'auto' | 'on' | 'off';
    cache_type_k?: string;
    cache_type_v?: string;
    embedding?: boolean;
    pooling_type?: 'none' | 'mean' | 'cls' | 'last' | 'rank';
  }
  export class LlamaContext {
    id: number;
    gpu: boolean;
    reasonNoGPU: string;
    devices?: string[];
    completion(params: CompletionParams, callback?: (data: TokenData) => void): Promise<NativeCompletionResult>;
    embedding(text: string): Promise<{ embedding: number[] }>;
    initMultimodal(options: { path: string; use_gpu?: boolean }): Promise<boolean>;
    release(): Promise<void>;
  }
  export function initLlama(params: ContextParams, onProgress?: (progress: number) => void): Promise<LlamaContext>;
  export function getBackendDevicesInfo(): Promise<NativeBackendDeviceInfo[]>;
}
