import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedAbilities, templateTakesTools } from '../dist/index.mjs';

const TOOLS = `{%- if tools %}{{- 'You have tools: ' }}{%- for tool in tools %}{{ tool | tojson }}{% endfor %}{% endif %}`;
const PLAIN = `{% for message in messages %}{{ '<|im_start|>' + message['role'] + message['content'] }}{% endfor %}`;

test('a template that reads the tools, or the calls made earlier, takes tools', () => {
  assert.equal(templateTakesTools(TOOLS), true);
  assert.equal(templateTakesTools(`{%- if message.tool_calls is defined %}x{% endif %}`), true);
  assert.equal(
    templateTakesTools(`{%- if messages[0].role == 'system'\n   and not tools is none %}x{% endif %}`),
    true
  );
});

test('a template that only mentions tools in its words takes none', () => {
  assert.equal(templateTakesTools(PLAIN), false);
  assert.equal(
    templateTakesTools(`You have no tools.{% for m in messages %}{{ m }}{% endfor %} Use tools {{ x }}`),
    false
  );
  assert.equal(templateTakesTools(undefined), false);
});

test('the template counts over the name, both ways', () => {
  assert.deepEqual(expectedAbilities({ names: ['Qwen3 8B'], template: PLAIN }), { tools: false, thinking: false });
  assert.deepEqual(
    expectedAbilities({ names: ['My model'], template: `${TOOLS}{% if enable_thinking %}<think>{% endif %}` }),
    {
      tools: true,
      thinking: true
    }
  );
});

test('with no template, any of its names tells the family', () => {
  const both = { tools: true, thinking: true };
  for (const name of ['unsloth/gemma-4-E2B-it-GGUF', 'Gemma 4 E2B', 'gemma_4_E2B.gguf', 'MiniCPM5 8B'])
    assert.deepEqual(expectedAbilities({ names: [undefined, name] }), both, name);
  assert.deepEqual(expectedAbilities({ names: ['Mistral-7B-Instruct'] }), { tools: true, thinking: false });
  assert.deepEqual(expectedAbilities({ names: ['LFM3-VL-2B-Q4_K_M.gguf'] }), { tools: true, thinking: false });
});

test('a name nobody knows promises nothing', () => {
  assert.deepEqual(expectedAbilities({ names: ['m', 'Test Model', 'ggml-small.gguf'] }), {
    tools: false,
    thinking: false
  });
  assert.deepEqual(expectedAbilities({ names: [] }), { tools: false, thinking: false });
});
