// Typed errors for every refusal docs/API.md names. Catch the class you care about; everything else is an
// OgaiError with the server's status, code and message.

export interface ErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: string;
    suggested_model?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export class OgaiError extends Error {
  /** HTTP status, or 0 when the server could not be reached. */
  readonly status: number;
  /** The server's error code: model_not_installed, model_load_error, engine_pin_not_met... */
  readonly code: string;
  /** The whole error body the server sent. */
  readonly body: ErrorBody | undefined;

  constructor(message: string, status: number, code: string, body?: ErrorBody) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** No server answered at the address. Off Grid AI is closed, or `npx ogai-e` is not running. */
export class ConnectionError extends OgaiError {
  constructor(message: string, cause?: unknown) {
    super(message, 0, 'connection_error');
    if (cause !== undefined) Object.defineProperty(this, 'cause', { value: cause, enumerable: false });
  }
}

/** 401: the server wants an API key, or the one sent is wrong. */
export class AuthenticationError extends OgaiError {}

/** 409 model_not_installed: no model of that type is on this machine yet. `suggestedModel` names one to get. */
export class ModelNotInstalledError extends OgaiError {
  readonly suggestedModel: string | undefined;
  constructor(message: string, status: number, code: string, body?: ErrorBody) {
    super(message, status, code, body);
    this.suggestedModel = body?.error?.suggested_model ?? (body?.suggested_model as string | undefined);
  }
}

/** 409 engine_pin_not_met: you pinned an engine or chip and it can't run there. Nothing ran elsewhere. */
export class EnginePinNotMetError extends OgaiError {}

/**
 * 500 model_load_error: the engine could not load the model on that chip. The message says why, and `reason` is the
 * same as a code: model_corrupt, out_of_memory, engine_outdated...
 */
export class ModelLoadError extends OgaiError {
  get reason(): string | undefined {
    const cause = this.body?.error?.cause;
    return typeof cause === 'string' ? cause : undefined;
  }
}

/** 402 pro_required: this needs Off Grid AI Pro (video today). */
export class ProRequiredError extends OgaiError {}

/** 422: nothing on this machine can run the request as asked. `body.error.rejected` lists why. */
export class NoEngineError extends OgaiError {}

/** 400: the request itself is wrong. The message says which field. */
export class BadRequestError extends OgaiError {}

/** Turn a failed reply into the right error class. */
export function errorFrom(status: number, body: unknown, fallbackText = ''): OgaiError {
  const b = (body && typeof body === 'object' ? body : undefined) as ErrorBody | undefined;
  const e = b?.error;
  const named = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const code = named(e?.code) ?? named(e?.type) ?? (status === 401 ? 'authentication_error' : 'error');
  const message = e?.message ?? named(b?.error) ?? (fallbackText || `The server answered ${status}.`);
  if (code === 'model_not_installed') return new ModelNotInstalledError(message, status, code, b);
  if (code === 'engine_pin_not_met') return new EnginePinNotMetError(message, status, code, b);
  if (code === 'model_load_error') return new ModelLoadError(message, status, code, b);
  if (code === 'pro_required' || status === 402) return new ProRequiredError(message, status, code, b);
  if (status === 401 || code === 'authentication_error') return new AuthenticationError(message, status, code, b);
  if (status === 422) return new NoEngineError(message, status, code, b);
  if (status === 400) return new BadRequestError(message, status, code, b);
  return new OgaiError(message, status, code, b);
}
