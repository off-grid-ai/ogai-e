import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clientThinking,
  detectThinkingDialect,
  requestedThinking,
  templateThinks,
  THINKING_MARKS,
  ThinkingReader,
  thinkingRequest,
  withoutThinking,
  StrayMarks
} from '../dist/index.mjs';

const read = (pieces, before = () => {}) => {
  const reader = new ThinkingReader();
  before(reader);
  const parts = [...pieces.flatMap(piece => reader.add(piece)), ...reader.end()];
  const words = thinking =>
    parts
      .filter(part => part.thinking === thinking)
      .map(part => part.text)
      .join('');
  return { said: words(false), thought: words(true), answer: reader.answer };
};

test('the switch comes from the template', () => {
  assert.equal(detectThinkingDialect(undefined), 'none');
  assert.equal(detectThinkingDialect('plain'), 'none');
  assert.equal(detectThinkingDialect('{% if enable_thinking %}'), 'enable-thinking');
  assert.equal(detectThinkingDialect('{{ reasoning_strength }}'), 'reasoning-strength');
  assert.equal(templateThinks('<think>\n'), true);
  assert.equal(templateThinks('{% if enable_thinking %}'), true);
  assert.equal(templateThinks('<|channel>thought'), true);
  assert.equal(templateThinks('plain'), false);
});

test('a request holds only what the model reads', () => {
  assert.deepEqual(thinkingRequest('enable-thinking', true), {
    chat_template_kwargs: { enable_thinking: true },
    reasoning_format: 'deepseek'
  });
  assert.deepEqual(thinkingRequest('enable-thinking', false), { chat_template_kwargs: { enable_thinking: false } });
  assert.deepEqual(thinkingRequest('reasoning-strength', true), {
    chat_template_kwargs: { reasoning_strength: 'high' }
  });
  assert.deepEqual(thinkingRequest('none', true), {});
});

test('a client may ask for thinking in any common form', () => {
  assert.equal(requestedThinking({ think: true }), undefined);
  assert.equal(clientThinking({ think: true }), true);
  assert.equal(clientThinking({ reasoning_effort: 'none' }), false);
  assert.equal(clientThinking({ reasoning: { effort: 'low' } }), true);
  assert.equal(clientThinking({ reasoning: { enabled: false } }), false);
  assert.equal(clientThinking({ chat_template_kwargs: { enable_thinking: false }, think: true }), false);
  assert.equal(clientThinking({}), undefined);
});

for (const { open, close } of THINKING_MARKS)
  test(`thinking between ${open} and ${close} is told from the answer, whole or a letter at a time`, () => {
    const reply = `Hi. ${open}\nweigh it up${close}Yes.`;
    for (const pieces of [[reply], [...reply]])
      assert.deepEqual(read(pieces), { said: 'Hi. Yes.', thought: 'weigh it up', answer: 'Hi. Yes.' });
    assert.equal(withoutThinking(reply), 'Hi. Yes.');
  });

test('text that only looks like the start of a mark is shown', () => {
  assert.equal(read(['2 <', ' 3 and <thi']).said, '2 < 3 and <thi');
});

test('a reply that starts inside the thinking', () => {
  const inside = reader => reader.startInside();
  assert.deepEqual(read(['weigh', '</think>Yes'], inside), { said: 'Yes', thought: 'weigh', answer: 'Yes' });
  // Never closed: the model answered without thinking.
  assert.equal(read(['Yes'], inside).answer, 'Yes');
  // The server sends the thinking on its own.
  assert.equal(read(['Yes'], reader => (reader.startInside(), reader.leave())).said, 'Yes');
  assert.equal(withoutThinking('weigh</think>Yes'), 'Yes');
});

test('a reply cut off while thinking has no answer', () => {
  assert.equal(withoutThinking('<think>half a thought'), '');
  assert.equal(read(['<think>half']).answer, '');
});

test('a thinking mark left in what is shown is taken out, whole or in pieces', () => {
  const shown = (...pieces) => {
    const marks = new StrayMarks();
    return pieces.map(piece => marks.add(piece)).join('') + marks.end();
  };
  assert.equal(shown('Here is your ', 'answer.'), 'Here is your answer.');
  assert.equal(shown('if a < b and c > d then done'), 'if a < b and c > d then done');
  assert.equal(shown('a </thi'), 'a </thi');
  assert.equal(shown('I will search for that.</thi', 'nk>\nNext.'), 'I will search for that.\nNext.');
});

test('thinking marks in capitals are marks too', () => {
  assert.equal(withoutThinking('<Think>maybe</THINK>Yes.'), 'Yes.');
  const reader = new ThinkingReader();
  const parts = [...'<Think>maybe</Think>Yes.'].flatMap(one => reader.add(one)).concat(reader.end());
  const said = thinking =>
    parts
      .filter(part => part.thinking === thinking)
      .map(part => part.text)
      .join('');
  assert.deepEqual([said(true), said(false)], ['maybe', 'Yes.']);
});
