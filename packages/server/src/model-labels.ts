// The label that says what kind of work a model does. Lemonade refuses a kind it does not run on an engine itself, though
// OGAI-E does: a voice or Parakeet on the ONNX engine, a listener on llama.cpp. Those go to Lemonade under a name it
// lets through, and come back as what they are.
const OURS: Readonly<Record<string, readonly string[]>> = {
  onnxruntime: ['tts', 'transcription'],
  llamacpp: ['transcription']
};
const MARK = 'ogai-';

/** The labels as Lemonade takes them for this engine. */
export const labelsForLemonade = (recipe: unknown, labels: readonly string[]): string[] =>
  labels.map(label => (OURS[String(recipe)]?.includes(label) ? MARK + label : label));

/** The labels Lemonade kept, as the caller gave them. */
export const labelsFromLemonade = (labels: readonly string[]): string[] =>
  labels.map(label => (label.startsWith(MARK) ? label.slice(MARK.length) : label));
