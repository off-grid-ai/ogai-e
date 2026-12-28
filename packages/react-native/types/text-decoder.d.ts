// The router's GGUF reader decodes header strings with TextDecoder, a global in Node and browsers. This workspace
// typechecks against the router's source without Node's types, so declare the slice it uses. The package never
// calls that reader on a phone; it is not shipped.
declare class TextDecoder {
  constructor(label?: string);
  decode(input?: ArrayBufferView | ArrayBuffer): string;
}
