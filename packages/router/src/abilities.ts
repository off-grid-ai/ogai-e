import { templateThinks } from './thinking';

/** What a chat model can do, told before it is loaded. Once it is, the engine's own answer counts. */
export interface ExpectedAbilities {
  tools: boolean;
  thinking: boolean;
}

/**
 * Whether a model's chat template can list the tools on offer, or write the calls made earlier. Only what stands in a
 * `{% %}` or `{{ }}` counts: the prompt's own words may name tools too.
 */
export const templateTakesTools = (template: string | null | undefined): boolean =>
  (template ?? '')
    .split(/\{[%{]/)
    .slice(1)
    .some(part => /\btool(?:s|_calls)\b/.test(part.split(/[%}]\}/, 1)[0] ?? ''));

/** Families whose templates think, and take tools: a guess from the name, for a file nobody has read yet. */
const THINKS = 'gemma-4 gemma4 qwen3 deepseek-r1 smollm3 gpt-oss magistral minicpm5'.split(' ');
const TAKES_TOOLS =
  'gemma-4 gemma4 qwen llama-3 llama3 mistral smollm3 deepseek gpt-oss hermes minicpm5 lfm2 lfm-2 lfm3 lfm-3'.split(
    ' '
  );

/**
 * By the model's own template when there is one, whatever the model is called. By its names (repo, title, file) until
 * then. A name nobody knows promises nothing.
 */
export function expectedAbilities(model: {
  names: readonly (string | undefined)[];
  template?: unknown;
}): ExpectedAbilities {
  const { names, template } = model;
  if (typeof template === 'string' && template)
    return { tools: templateTakesTools(template), thinking: templateThinks(template) };
  const written = names
    .join(' ')
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  const named = (families: readonly string[]): boolean => families.some(family => written.includes(family));
  return { tools: named(TAKES_TOOLS), thinking: named(THINKS) };
}
