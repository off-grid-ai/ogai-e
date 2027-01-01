import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cutOffCalls,
  isOnlyToolCalls,
  offeredTools,
  readToolRequests,
  resolveToolName,
  ToolRequestReader,
  wasCutOff,
  withWrittenCalls,
  WrittenCallFrames
} from '../dist/index.mjs';

const TOOLS = ['web_search', 'calculator', 'read_url', 'web_use'];
const calls = text => readToolRequests(text, TOOLS).calls.map(c => [c.name, JSON.parse(c.arguments)]);
const search = [['web_search', { query: 'weather' }]];

const WRITTEN = {
  'json in tool_call': '<tool_call>{"name":"web_search","arguments":{"query":"weather"}}</tool_call>',
  'json in mcp_tool_call': '<mcp_tool_call>{"name":"web_search","arguments":{"query":"weather"}}</mcp_tool_call>',
  'json in tool_call_start':
    '<|tool_call_start|>{"name":"web_search","arguments":{"query":"weather"}}<|tool_call_end|>',
  'name({json})': '<|tool_call_start|>web_search({"query":"weather"})<|tool_call_end|>',
  'name{json}': '<tool_call>web_search{"query":"weather"}</tool_call>',
  'keys without quotes': '<tool_call>{name: "web_search", arguments: {query: "weather"}}</tool_call>',
  'curly quotes and a trailing comma':
    '<tool_call>{“name”: “web_search”, “arguments”: {“query”: “weather”,}}</tool_call>',
  'arguments as a string': '<tool_call>{"name":"web_search","parameters":"{\\"query\\":\\"weather\\"}"}</tool_call>',
  'gemma, its own quotes': '<|tool_call>call:web_search{query:<|"|>weather<|"|>}<tool_call|>',
  'gemma, plain quotes, never closed': '<|tool_call>call:web_search{query: "weather"}\n',
  'gemma, name then key': '<|tool_call>call:web_search:query:weather<tool_call|>',
  'gemma, name in the tag': '<tool_call:web_search{"query":"weather"}<tool_call|>',
  'function and parameter tags':
    '<tool_call><function=web_search><parameter=query>weather</parameter></function></tool_call>',
  'function tag alone': '<function=web_search><parameter=query>weather</parameter></function>',
  invoke: '<invoke name="web_search"><parameter name="query">weather</parameter></invoke>',
  'invoke in a namespace':
    '<minimax:tool_call><invoke name="web_search"><parameter name="query">weather</parameter></invoke></minimax:tool_call>',
  'fenced json': 'Sure:\n```json\n{"name":"web_search","arguments":{"query":"weather"}}\n```',
  'bare json': '{"name": "web_search", "arguments": {"query": "weather"}}',
  'openai in text': '{"function": {"name": "web_search", "arguments": {"query": "weather"}}}',
  'namespace with no bracket':
    'mcp:tool_call <invoke name="web_search"><parameter name="query">weather</parameter></invoke></mcp:tool_call>',
  'gemma, name twice': '<|tool_call>call:web_search:web_search{"query":"weather"}<tool_call|>',
  'bare name({json})': 'web_search({"query":"weather"})',
  'llama, bare with a brace missing':
    '{"type":"function","function":{"name":"web_search","parameters":{"query":"weather"}}',
  'bare, then again in a tag':
    '{"name": "web_search", "parameters": {"query": "weather"}}\n<tool_call>{"name":"web_search","arguments":{"query": "weather"}}',
  'closed twice': '<tool_call>{"name":"web_search","arguments":{"query":"weather"}}</tool_call></tool_call>',
  'cut off inside the call': '<tool_call>{"name":"web_search","arguments":{"query":"weather"'
};
for (const [format, text] of Object.entries(WRITTEN))
  test(`reads ${format}`, () => {
    assert.deepEqual(calls(text), search);
    assert.doesNotMatch(readToolRequests(text, TOOLS).text, /[<{`]/);
  });

test('streams the same calls and never shows a piece of one, however the text is cut', () => {
  for (const text of Object.values(WRITTEN))
    for (const size of [1, 3, 7]) {
      const reader = new ToolRequestReader(TOOLS);
      let shown = '';
      for (let i = 0; i < text.length; i += size) shown += reader.add(text.slice(i, i + size));
      const end = reader.end();
      assert.deepEqual(
        end.calls.map(c => [c.name, JSON.parse(c.arguments)]),
        search,
        text
      );
      if (!/^Sure|^mcp:/.test(text)) assert.equal((shown + end.text).trim(), '', text);
    }
});

test('keeps the words around a call', () => {
  const read = readToolRequests(
    'Checking. <tool_call>{"name":"calculator","arguments":{"expression":"2+2"}}</tool_call> Done.',
    TOOLS
  );
  assert.equal(read.text, 'Checking.  Done.');
});

test('reads several calls, in one block or many', () => {
  const two = '{"name":"web_search","arguments":{"query":"a"}}\n{"name":"read_url","arguments":{"url":"b"}}';
  for (const text of [
    `<tool_call>${two}</tool_call>`,
    two
      .split('\n')
      .map(c => `<tool_call>${c}</tool_call>`)
      .join('\n')
  ])
    assert.deepEqual(
      calls(text).map(([name]) => name),
      ['web_search', 'read_url']
    );
});

test('a name on its own is a call with no arguments', () => {
  assert.deepEqual(calls('<tool_call>calculator</tool_call>'), [['calculator', {}]]);
});

test('a call with words it cannot read still names its tool', () => {
  assert.deepEqual(calls('<|tool_call>call:web_search: !!!nokeyhere<tool_call|>'), [['web_search', {}]]);
});

test('arguments that cannot be read stay as written, so the app can ask again', () => {
  assert.deepEqual(readToolRequests('<tool_call>calculator({"expression": 2+})</tool_call>', TOOLS).calls, [
    { name: 'calculator', arguments: '{"expression": 2+}' }
  ]);
});

test('leaves answers alone: prose, code, data, and everything when no tools were offered', () => {
  for (const text of [
    'Here is the answer: 42.',
    '{"name": "Dishit", "role": "engineer"}',
    '{"name": "Dishit", "arguments": {"a": 1}}',
    'Use `if (a < b) { return }` and x <y.',
    '```js\nfunction f() { return { a: 1 } }\n```'
  ])
    for (const size of [1, 1000]) {
      const reader = new ToolRequestReader(TOOLS);
      let shown = '';
      for (let i = 0; i < text.length; i += size) shown += reader.add(text.slice(i, i + size));
      const end = reader.end();
      assert.equal(shown + end.text, text);
      assert.deepEqual(end.calls, []);
    }
  const tag = '<tool_call>{"name":"web_search","arguments":{}}</tool_call>';
  assert.deepEqual(readToolRequests(tag, undefined), { text: tag, calls: [] });
});

test('an ordinary answer streams as it arrives', () => {
  const reader = new ToolRequestReader(TOOLS);
  assert.equal(reader.add('The weather '), 'The weather ');
  assert.equal(reader.add('is fine <'), 'is fine ');
  assert.equal(reader.add('b> and'), '<b> and');
  assert.equal(reader.add(' { so '), ' { so ');
});

const CALL = '<tool_call>{"name":"web_search","arguments":{"query":"weather"}}</tool_call>';
const frames = (pieces, finish = 'stop') => [
  ...pieces.map(content => ({ id: 'x', choices: [{ index: 0, delta: { content }, finish_reason: null }] })),
  { id: 'x', choices: [{ index: 0, delta: {}, finish_reason: finish }] }
];
const said = sent => sent.map(f => f.choices[0].delta.content ?? '').join('');

test('a whole reply carries the call as a call', () => {
  const body = {
    choices: [{ index: 0, message: { role: 'assistant', content: `One moment. ${CALL}` }, finish_reason: 'stop' }]
  };
  const [choice] = withWrittenCalls(body, TOOLS).choices;
  assert.equal(choice.message.content, 'One moment.');
  assert.equal(choice.finish_reason, 'tool_calls');
  assert.equal(choice.message.tool_calls[0].type, 'function');
  assert.match(choice.message.tool_calls[0].id, /^call_\w+$/);
  assert.deepEqual(choice.message.tool_calls[0].function, { name: 'web_search', arguments: '{"query":"weather"}' });
  assert.deepEqual(withWrittenCalls(body, undefined), body);
});

test('a streamed reply carries the call as a call, and its text never shows', () => {
  const stream = new WrittenCallFrames(TOOLS);
  const sent = frames(['One moment. ', ...CALL.match(/.{1,4}/g)]).map(f => stream.frame(f));
  assert.equal(said(sent), 'One moment. ');
  const last = sent.at(-1).choices[0];
  assert.equal(last.finish_reason, 'tool_calls');
  assert.equal(last.delta.tool_calls[0].index, 0);
  assert.equal(last.delta.tool_calls[0].function.name, 'web_search');
  assert.equal(stream.rest(), undefined);
});

test("the engine's own calls win, and a reply that stops short keeps its words", () => {
  const own = new WrittenCallFrames(TOOLS);
  own.frame({
    choices: [
      { index: 0, delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'web_search', arguments: '{}' } }] } }
    ]
  });
  const end = own.frame({ choices: [{ index: 0, delta: { content: CALL }, finish_reason: 'tool_calls' }] });
  assert.equal(end.choices[0].delta.tool_calls, undefined);

  const short = new WrittenCallFrames(TOOLS);
  assert.equal(said([short.frame(frames(['less than <'])[0])]), 'less than ');
  assert.equal(said([short.rest()]), '<');
});

test('only offered tools count, and none when the request says so', () => {
  const tools = [{ type: 'function', function: { name: 'web_search' } }, { type: 'other' }];
  assert.deepEqual(offeredTools({ tools }), ['web_search']);
  assert.deepEqual(offeredTools({ tools, tool_choice: 'none' }), []);
  assert.equal(offeredTools({ messages: [{ role: 'user', content: 'Hi' }] }), undefined);
  assert.deepEqual(offeredTools({ messages: [{ role: 'tool', content: '21 degrees' }] }), []);
});

test('the last turn of a conversation that used tools hides a call and makes none', () => {
  assert.deepEqual(readToolRequests(`It is 21 degrees. ${CALL}`, []), { text: 'It is 21 degrees.', calls: [] });
  const json = '{"name":"web_search","arguments":{"query":"weather"}}';
  assert.equal(readToolRequests(json, []).text, json);
});

test('a call thought about is never shown in the thinking', () => {
  const stream = new WrittenCallFrames(TOOLS);
  const thinking = ['I should look. ', ...CALL.match(/.{1,4}/g)].map(
    reasoning_content =>
      stream.frame({ choices: [{ index: 0, delta: { reasoning_content } }] }).choices[0].delta.reasoning_content
  );
  assert.equal(thinking.join(''), 'I should look. ');
});

test('a reply that only asks for tools is told from an answer', () => {
  const call = '{"name": "text_create", "parameters": {"input_text": "What is a llama?"}}';
  for (const reply of [
    call,
    `${call}; ${call}`,
    `[${call}, ${call}]`,
    `${call}\n<tool_call>${call}</tool_call>`,
    `<tool_call>${call}</tool_call>`,
    '{"name": "web_search", "parameters": {"query": "llama"'
  ])
    assert.equal(isOnlyToolCalls(reply), true, reply);
  for (const reply of ['', 'A llama is a camelid.', `Here: ${call}`, `${call} is how.`, '{"name": "Ann", "age": 4}'])
    assert.equal(isOnlyToolCalls(reply), false, reply);
});

test("a call closed with another format's tag ends there", () => {
  const read = readToolRequests(
    'Looking. <tool_call>{"name":"web_search","arguments":{"query":"weather"}}<tool_call|> Done.',
    TOOLS
  );
  assert.equal(read.text, 'Looking.  Done.');
  assert.equal(read.calls.length, 1);
});

test('a letter in the middle of a word shows at once, though a tool starts with it', () => {
  const reader = new ToolRequestReader(['read_url', 'edit_note']);
  const shown = [...'sunlight and chlor'].map(letter => reader.add(letter)).join('');
  assert.equal(shown, 'sunlight and chlor');
});

test('a tool call written letter by letter is still never shown', () => {
  const reader = new ToolRequestReader(['read_url']);
  const written = 'One moment. read_url({"url":"https://a.example"})';
  const shown = [...written].map(letter => reader.add(letter)).join('');
  const end = reader.end();
  assert.equal((shown + end.text).trim(), 'One moment.');
  assert.deepEqual(
    end.calls.map(call => call.name),
    ['read_url']
  );
});

/** What a person sees while the reply arrives a letter at a time, and the calls read from it. */
function live(text, tools = TOOLS) {
  const reader = new ToolRequestReader(tools);
  const shown = [...text].map(letter => reader.add(letter)).join('');
  const end = reader.end();
  return { text: (shown + end.text).trim(), calls: end.calls };
}

test("an answer's own data, examples and code are never run as a tool, and nothing is cut out of them", () => {
  for (const text of [
    'Here are three:\n[{"name": "Apple"}, {"name": "Google"}, {"name": "Microsoft"}]',
    '[{"name": "Google"}]',
    '{"name": "web_search"} is how a model asks for it.',
    'The tools are:\n```json\n{"name": "calculator"}\n```',
    'Call it like `calculator({"expression": "2+2"})` in your code.',
    'Write `{"name": "web_search", "arguments": {"query": "cats"}}` to search.',
    '`calculator({"expression": "2+2"})` adds two numbers.',
    'A model closes it with </tool_call> at the end.',
    '{"name": "demo", "tools": [{"name": "web_search", "arguments": {"query": "cats"}}]}'
  ]) {
    assert.deepEqual(readToolRequests(text, TOOLS), { text, calls: [] }, text);
    assert.deepEqual(live(text), { text, calls: [] }, text);
  }
});

test('a call that is the whole reply still counts, however it is wrapped', () => {
  for (const text of [
    '{"name": "calculator"}',
    '`{"name": "calculator"}`',
    '`calculator({})`',
    '```json\ncalculator({})\n```',
    '```json\n{"name": "calculator"}\n```'
  ])
    for (const read of [readToolRequests(text, TOOLS), live(text)])
      assert.deepEqual(read, { text: '', calls: [{ name: 'calculator', arguments: '{}' }] }, text);
});

test('a call cut off before it can be read is never shown, and words that only look like one are kept', () => {
  const stopped = text => {
    const reader = new ToolRequestReader(['web_search']);
    const shown = [...text].map(letter => reader.add(letter)).join('');
    const end = reader.end(true);
    assert.deepEqual(end.calls, [], text);
    return (shown + end.text).trim();
  };
  for (const [half, left] of [
    ['Sure {"name": "web_search", "argum', 'Sure'],
    ['{"tool": "web_search", "query": "wea', ''],
    ['```json\n{"name": "web_search", "arg', ''],
    ['{"name": "web_se', ''],
    ['{"type": "function", "function": {"name": "web_search", "arg', ''],
    ['{"function": {"name": "web_search", "arg', ''],
    ['{"name": "search", "arguments": {"q', ''],
    ['Looking. web_search({"que', 'Looking.'],
    ['Hi <tool_c', 'Hi']
  ])
    assert.equal(stopped(half), left, half);
  for (const words of [
    '{"na',
    '{"name": "Ann',
    '{"name": "Google"',
    'Use the code: {',
    'a < b and <',
    'Write `web_search({"q'
  ])
    assert.equal(stopped(words), words);
});

test('a reply that gives no reason for its end was cut off', () => {
  for (const reason of ['length', null, undefined, '']) assert.equal(wasCutOff(reason), true);
  for (const reason of ['stop', 'tool_calls', 'eos']) assert.equal(wasCutOff(reason), false);
  const half = { choices: [{ index: 0, message: { content: '<tool_call>{"name":"web_search","arguments":{"que' } }] };
  const [choice] = withWrittenCalls(half, TOOLS).choices;
  assert.throws(() => JSON.parse(choice.message.tool_calls[0].function.arguments));
  assert.equal(wasCutOff(choice.finish_reason), true);
});

test('a page or a text with tags in it reaches the tool whole', () => {
  const page = '<p>One</p>\n<p>Two</p>';
  const note = 'use </tool_call> to close, then go on';
  for (const [text, want] of [
    [`<tool_call><function=web_use><parameter=text>${page}</parameter></function></tool_call>`, { text: page }],
    [
      `<invoke name="web_use"><parameter name="text">${page}</parameter><parameter name="key">a</parameter></invoke>`,
      { text: page, key: 'a' }
    ],
    [`<tool_call>${JSON.stringify({ name: 'web_use', arguments: { text: note } })}</tool_call>`, { text: note }],
    ['<function=web_use>{"text": "cats"}</function>', { text: 'cats' }],
    ['{"id": "call_1", "name": "web_use", "arguments": {"text": "cats"}}', { text: 'cats' }]
  ])
    for (const read of [readToolRequests(text, TOOLS), live(text)]) {
      assert.deepEqual(
        read.calls.map(one => [one.name, JSON.parse(one.arguments)]),
        [['web_use', want]],
        text
      );
      assert.equal(read.text, '', text);
    }
  // A value that was never ended is not whole, so it is never given as a finished call.
  const [half] = readToolRequests('<tool_call>{"name":"web_use","arguments":{"text":"use </tool_call>', TOOLS).calls;
  assert.throws(() => JSON.parse(half.arguments));
});

test('what a tool is, and JSON inside a program, are answers', () => {
  for (const text of [
    '{"name": "web_search", "description": "Looks online", "parameters": {"query": "string"}}',
    '{"type": "function", "function": {"name": "web_search", "parameters": {"type": "object", "properties": {"query": {}}}}}',
    'Like this:\n```python\ncall = {"name": "web_search", "arguments": {"query": "cats"}}\n```'
  ])
    for (const read of [readToolRequests(text, TOOLS), live(text)]) assert.deepEqual(read, { text, calls: [] }, text);
  const split = new ToolRequestReader(TOOLS);
  const pieces = ['{"name": "demo", "said": "a \\', '" b"} ', '{"name":"web_search","arguments":{"query":"weather"}}'];
  const shown = pieces.map(piece => split.add(piece)).join('');
  assert.equal(shown + split.end().text, '{"name": "demo", "said": "a \\" b"} ');
  assert.equal(split.end().calls.length, 1);
});

test('a loose brace in the words before a call does not hide the call', () => {
  const text = 'Open it with { so it runs. {"name":"web_search","arguments":{"query":"weather"}}';
  for (const read of [readToolRequests(text, TOOLS), live(text)]) {
    assert.equal(read.text, 'Open it with { so it runs.');
    assert.equal(read.calls.length, 1);
  }
});

test('JSON that is an answer shows as it is written', () => {
  const answers = [
    { name: 'demo-app', version: '1.0.0', scripts: { dev: 'vite', build: 'vite build' }, files: ['dist'] },
    { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  ];
  for (const answer of answers) {
    const text = JSON.stringify(answer, null, 2);
    const reader = new ToolRequestReader(TOOLS);
    let shown = '';
    for (const [at, letter] of [...text].entries()) {
      shown += reader.add(letter);
      if (at >= 30) assert.ok(at + 1 - shown.length < 12, `${at + 1 - shown.length} letters held at ${at}`);
    }
    assert.equal(shown + reader.end().text, text);
  }
});

test('a name close to an offered tool means that tool', () => {
  const offered = ['web_search', 'read_url', 'get_datetime', 'open_url'];
  const meant = { 'functions.web_search': 'web_search', webSearch: 'web_search', search: 'web_search' };
  Object.assign(meant, { fetch: 'read_url', current_time: 'get_datetime', web_search: 'web_search' });
  for (const [name, tool] of Object.entries(meant)) assert.equal(resolveToolName(name, offered), tool);
  // Never a tool that was not offered, and a name that means none stays as it is.
  for (const name of ['calc', 'teleport', 'constructor', '']) assert.equal(resolveToolName(name, offered), name);
  for (const text of [
    '{"name":"functions.web_search","arguments":{"query":"weather"}}',
    '```json\n{"name":"search","arguments":{"query":"weather"}}\n```',
    'call:web_search{query:"weather"}'
  ]) {
    assert.deepEqual(calls(text), search, text);
    assert.deepEqual(live(text), readToolRequests(text, TOOLS), text);
    assert.equal(live(text).text, '', text);
  }
});

test('a fenced name alone is a call with no arguments', () => {
  assert.deepEqual(calls('```json\n{"name":"calculator"}\n```'), [['calculator', {}]]);
});

test('a call cut off at any depth keeps what it said', () => {
  const cut = {
    '{"a":{"b":{"c":"d"': { a: { b: { c: 'd' } } },
    '{"a":[1,{"b":"d': { a: [1, { b: 'd' }] },
    '{"text":"one\\': { text: 'one' }
  };
  for (const [given, read] of Object.entries(cut))
    assert.deepEqual(calls(`<tool_call>{"name":"web_use","arguments":${given}`), [['web_use', read]], given);
});

test('a tagged call that cannot be read still names its tool, so the app can ask again', () => {
  const [call] = readToolRequests(
    "<tool_call>{'name': 'web_search', 'arguments': {'query': 'a'}}</tool_call>",
    TOOLS
  ).calls;
  assert.equal(call.name, 'web_search');
  assert.match(call.arguments, /^\{'query': 'a'\}/);
});

test('an answer about a tag keeps all its words, streamed or whole', () => {
  for (const text of [
    'Write `<invoke name="x">` first. Then the rest of the answer.',
    'Write `<invoke name="web_search">` first.',
    'Use std::function<function=int> in C++ and go on.',
    'The id is chat:tool_call and it is unique, so use it.',
    'The tag <tool_call> is what a model writes.',
    'Put it in `<tool_call>` tags.',
    'Then call the office, or recall it.'
  ])
    for (const tools of [TOOLS, []]) {
      assert.deepEqual(readToolRequests(text, tools), { text, calls: [] });
      assert.deepEqual(live(text, tools), { text, calls: [] });
    }
});

test('thinking keeps every word, and ends before the answer or with the reply', () => {
  const send = (...deltas) => {
    const stream = new WrittenCallFrames(TOOLS);
    const sent = deltas.map(delta => stream.frame({ choices: [{ index: 0, delta, finish_reason: null }] }));
    return [...sent, stream.rest()].map(frame => frame?.choices[0].delta.reasoning_content ?? '').join('');
  };
  for (const thought of ['with x <', 'end {', 'a fence ```', 'The tag <tool_call> is not needed.']) {
    assert.equal(send({ reasoning_content: thought }, { content: 'Yes.' }), thought);
    assert.equal(send({ reasoning_content: thought }), thought);
    const stream = new WrittenCallFrames(TOOLS);
    const only = { index: 0, delta: { reasoning_content: thought }, finish_reason: 'stop' };
    assert.equal(stream.frame({ choices: [only] }).choices[0].delta.reasoning_content, thought);
  }
});

test('a call the model had no room to finish never runs as a whole one', () => {
  const half = [
    '<tool_call>{"name":"web_use","arguments":{"point":[412,3',
    '{"name":"web_use","arguments":{"point":[412,3',
    '<tool_call><function=web_use><parameter=point>[412, 3]</parameter><parameter=text>send the mon',
    '<tool_call>call:web_use:text:send the mon'
  ];
  const readable = given => {
    try {
      return Boolean(JSON.parse(given));
    } catch {
      return false;
    }
  };
  for (const text of half) {
    for (const call of readToolRequests(text, TOOLS, true).calls) assert.equal(readable(call.arguments), false, text);
    const choice = { index: 0, finish_reason: 'length' };
    const whole = withWrittenCalls({ choices: [{ ...choice, message: { content: text } }] }, TOOLS).choices[0];
    const sent = new WrittenCallFrames(TOOLS).frame({ choices: [{ ...choice, delta: { content: text } }] }).choices[0];
    for (const { finish_reason, message, delta } of [whole, sent]) {
      assert.equal(finish_reason, 'length', 'the app is told why');
      for (const call of (message ?? delta).tool_calls ?? []) assert.equal(readable(call.function.arguments), false);
    }
  }
  // Only its closing tag is missing: the call itself is whole.
  assert.deepEqual(readToolRequests('<tool_call>{"name":"web_use","arguments":{"text":"a"}}', TOOLS, true).calls, [
    { name: 'web_use', arguments: '{"text":"a"}' }
  ]);
});

test('the same call in two tags is two calls; bare and then in a tag is one', () => {
  const tab = '{"name":"web_use","arguments":{"key":"Tab"}}';
  const tagged = `<tool_call>${tab}</tool_call>`;
  assert.equal(readToolRequests(tagged + tagged, TOOLS).calls.length, 2);
  assert.equal(readToolRequests(`${tab}\n${tagged}`, TOOLS).calls.length, 1);
});

test('a list or an object given as a parameter is read as one, and other words stay words', () => {
  const text =
    '<tool_call><function=web_use><parameter=point>[500, 250]</parameter><parameter=text>12</parameter></function></tool_call>';
  assert.deepEqual(calls(text), [['web_use', { point: [500, 250], text: '12' }]]);
});

const pieces = (text, size) => {
  const reader = new ToolRequestReader(TOOLS);
  let said = '';
  for (let at = 0; at < text.length; at += size) said += reader.add(text.slice(at, at + size));
  const { text: last, calls } = reader.end();
  return { text: said + last, calls };
};

test('a call written the Python way is a call', () => {
  const list = String.raw`[web_search(query="it's \"cats\"", limit=3, safe=True, sites=["a.com", 'b.com'], more={"x": None})]`;
  const given = { query: 'it\'s "cats"', limit: 3, safe: true, sites: ['a.com', 'b.com'], more: { x: null } };
  for (const text of [
    `<|tool_call_start|>${list}<|tool_call_end|>`,
    `<tool_call>${list}</tool_call>`,
    `<|tool_call_start|>${list}`
  ])
    for (const size of [1, 3, 7, 999]) {
      const read = pieces(text, size);
      assert.deepEqual(
        read.calls.map(c => [c.name, JSON.parse(c.arguments)]),
        [['web_search', given]],
        text
      );
      assert.equal(read.text.trim(), '');
    }
  const two = '<|tool_call_start|>[web_search(query="a"), calculator(expression="(1+2)*3")]<|tool_call_end|>';
  assert.deepEqual(calls(two), [
    ['web_search', { query: 'a' }],
    ['calculator', { expression: '(1+2)*3' }]
  ]);
  assert.deepEqual(calls('<|tool_call_start|>[web_search()]<|tool_call_end|>'), [['web_search', {}]]);
});

test('a Python call that was cut off or can not be read is handed back in its own words', () => {
  for (const inside of ['[web_search(query="send the mon', '[web_search(query=cats and dogs)]']) {
    const [call, ...more] = readToolRequests(`<|tool_call_start|>${inside}`, TOOLS, true).calls;
    assert.equal(call.name, 'web_search');
    assert.equal(more.length, 0);
    assert.throws(() => JSON.parse(call.arguments));
  }
});

test('a call shown in a block of code is an example, and the answer keeps every word', () => {
  for (const line of [
    'web_search({"query": "x"})',
    'print(web_search({"query": "x"}))',
    'const r = web_search({"query": "x"});'
  ]) {
    const text = `Like this:\n\`\`\`python\n${line}\n\`\`\`\nThat is all.`;
    for (const size of [1, 3, 7, 999]) assert.deepEqual(pieces(text, size), { text, calls: [] }, `${line} by ${size}`);
  }
  // After the block has closed, a call is a call again.
  const after = '```python\nx = 1\n```\nweb_search({"query": "x"})';
  for (const size of [1, 3, 7, 999]) assert.equal(pieces(after, size).calls.length, 1, `by ${size}`);
  assert.equal(readToolRequests('```json\nweb_search({"query": "x"})\n```', TOOLS).calls.length, 1);
});

test('a call cut off right after its name is not a call without arguments', () => {
  for (const text of ['<tool_call><function=web_search>', '<tool_call>{"name":"web_search","arguments":']) {
    const [call, ...more] = readToolRequests(text, TOOLS, true).calls;
    assert.equal(call.name, 'web_search', text);
    assert.equal(more.length, 0);
    assert.throws(() => JSON.parse(call.arguments), undefined, text);
  }
  // Cut off before its arguments were even begun, nothing is asked for.
  assert.deepEqual(readToolRequests('<tool_call>{"name":"web_search"', TOOLS, true).calls, []);
  // One that was closed takes no arguments, and the words after it are what ran out of room.
  const closed = readToolRequests('<tool_call><function=web_search></function></tool_call>And then', TOOLS, true).calls;
  assert.deepEqual(
    closed.map(call => JSON.parse(call.arguments)),
    [{}]
  );
  const own = [
    { name: 'a', arguments: '' },
    { name: 'b', arguments: ' ' }
  ];
  assert.deepEqual(
    cutOffCalls(own, true).map(call => call.arguments),
    ['', '{']
  );
  assert.deepEqual(cutOffCalls(own, false), own);
});
