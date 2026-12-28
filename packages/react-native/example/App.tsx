import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  phone,
  plan,
  run,
  releaseAll,
  type EngineRanOn,
  type Phone,
  type RunRequest,
  type RunResult
} from '@ogai/react-native';
import { RED_CIRCLE } from './picture';
import { addNativeLogListener, toggleNativeLog } from '@ogai/llama.rn';

/** Each chip as people say it. */
const CHIP: Record<string, string> = {
  hexagon: 'Hexagon NPU',
  opencl: 'Adreno GPU (OpenCL)',
  vulkan: 'GPU (Vulkan)',
  metal: 'Apple GPU (Metal)',
  cpu: 'CPU',
  unknown: 'unknown chip'
};
const chip = (device: string) => CHIP[device] ?? device;

interface Row {
  id: string;
  title: string;
  status: 'waiting' | 'downloading' | 'running' | 'done' | 'failed';
  note?: string;
  answer?: string;
  ranOn?: EngineRanOn;
  speed?: string;
}

const QUESTION = 'In one short sentence: what is the capital of France?';

function chatRequest(device?: RunRequest['device']): RunRequest {
  return {
    type: 'chat',
    model: 'qwen3-0.6b',
    ...(device ? { device } : {}),
    input: { messages: [{ role: 'user', content: QUESTION }] },
    params: { max_tokens: 48, temperature: 0 }
  };
}

// A chat turn as apps send it: a few hundred tokens to read, a long answer to write. Same words on every chip.
const LONG_READ = Array.from(
  { length: 12 },
  (_, i) =>
    `Note ${i + 1}: the river town keeps its grain in the north barn, trades salt with the hill villages every spring, and counts its boats each autumn before the ice comes.`
).join(' ');

function speedRequest(device: RunRequest['device']): RunRequest {
  return {
    type: 'chat',
    model: 'qwen3-0.6b',
    device,
    input: {
      messages: [
        {
          role: 'user',
          content: `${LONG_READ}\n\nNow write the numbers from 1 to 60, separated by commas, and nothing else.`
        }
      ]
    },
    params: { max_tokens: 160, temperature: 0 }
  };
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb);
};

export default function App() {
  const [here, setHere] = useState<Phone | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const update = (id: string, patch: Partial<Row>) =>
    setRows(all => all.map(r => (r.id === id ? { ...r, ...patch } : r)));

  const step = useCallback(
    async (id: string, request: RunRequest, show: (result: RunResult) => Pick<Row, 'answer' | 'speed'>) => {
      update(id, { status: 'running' });
      try {
        const result = await run(request, {
          onDownload: p =>
            update(id, {
              status: 'downloading',
              note: `Downloading ${p.file}: ${Math.round((100 * p.bytesWritten) / Math.max(1, p.contentLength))}%`
            })
        });
        update(id, { status: 'done', note: undefined, ranOn: result.ran_on, ...show(result) });
        console.log(
          `[OGAI-RN] ${JSON.stringify({ id, ran_on: result.ran_on, timings: result.timings, ...(result.type === 'chat' ? { usage: result.usage, text: result.text } : { dims: result.embeddings[0]?.length }) })}`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        update(id, { status: 'failed', note: message });
        console.log(`[OGAI-RN] ${JSON.stringify({ id, error: message })}`);
      }
    },
    []
  );

  const runAll = useCallback(async () => {
    setBusy(true);
    // The engine's own load log: where layers land, which backend runs what. Safe before phone(): the Hexagon
    // backend reads its session count on the first engine call, which phone() makes after pinning it to one.
    addNativeLogListener((_level, text) => {
      if (/ggml-hex|HTP|offload|load_tensors|buffer size|graph|n_threads|flash|backend|REPACK|device/i.test(text))
        console.log(`[OGAI-NATIVE] ${text.trim()}`);
    });
    await toggleNativeLog(true).catch(() => {});
    const p = await phone();
    setHere(p);
    console.log(
      `[OGAI-RN] ${JSON.stringify({ phone: p.identity, facts: p.facts, gpu: p.gpu, hexagonArch: p.hexagonArch, unavailable: p.engines.unavailable })}`
    );
    const chatPlan = (await plan(chatRequest())).plan;
    const chips = chatPlan.steps.map(s => s.device);
    const list: Row[] = [
      { id: 'chat-auto', title: 'Chat, fastest chip', status: 'waiting' },
      ...chips.map(d => ({ id: `chat-${d}`, title: `Chat on the ${chip(d)}`, status: 'waiting' as const })),
      ...chips.flatMap(d =>
        [1, 2].map(n => ({
          id: `speed-${d}-${n}`,
          title: `Long turn on the ${chip(d)}, run ${n}`,
          status: 'waiting' as const
        }))
      ),
      { id: 'vision', title: 'Vision: what is in this picture?', status: 'waiting' },
      { id: 'embed', title: 'Embeddings', status: 'waiting' }
    ];
    setRows(list);
    const chatShow = (r: RunResult) =>
      r.type === 'chat'
        ? {
            answer: r.text,
            speed: r.timings.tokens_per_second
              ? `${r.timings.tokens_per_second.toFixed(1)} tokens/s`
              : `${r.timings.ms} ms`
          }
        : {};
    await step('chat-auto', chatRequest(), chatShow);
    for (const d of chips) await step(`chat-${d}`, chatRequest(d), chatShow);
    const speedShow = (r: RunResult) =>
      r.type === 'chat'
        ? {
            answer: `${r.usage.prompt_tokens} read, ${r.usage.completion_tokens} written: ${r.text.slice(0, 60)}...`,
            speed: `reads ${Math.round(r.timings.prompt_tokens_per_second ?? 0)} tok/s · writes ${(r.timings.tokens_per_second ?? 0).toFixed(1)} tok/s · ${r.timings.ms} ms`
          }
        : {};
    for (const d of chips) for (const n of [1, 2]) await step(`speed-${d}-${n}`, speedRequest(d), speedShow);
    await releaseAll();
    await step(
      'vision',
      {
        type: 'chat',
        model: 'lfm2-vl-450m',
        input: {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: RED_CIRCLE } },
                { type: 'text', text: 'What shape is in this picture, and what colour is it? One sentence.' }
              ]
            }
          ]
        },
        params: { max_tokens: 40, temperature: 0 }
      },
      chatShow
    );
    await releaseAll();
    await step(
      'embed',
      {
        type: 'embed',
        model: 'all-minilm-l6-v2',
        input: {
          input: ['A cat sits on the mat.', 'A kitten is lying on the rug.', 'Interest rates rose this quarter.']
        }
      },
      r => {
        if (r.type !== 'embed') return {};
        const [a, b, c] = r.embeddings;
        return {
          answer: `${a.length} numbers each. Cat vs kitten: ${cosine(a, b).toFixed(2)}. Cat vs interest rates: ${cosine(a, c).toFixed(2)}.`,
          speed: `${r.timings.ms} ms for 3 texts`
        };
      }
    );
    console.log('[OGAI-RN] done');
    setBusy(false);
  }, [step]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    runAll();
  }, [runAll]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.screen}>
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={styles.h1}>@ogai/react-native</Text>
          <Text style={styles.sub}>
            run({'{'} type, model, input {'}'}) on this phone. No server, no network after the download.
          </Text>
          {here && (
            <View style={styles.phone}>
              <Text style={styles.phoneLine}>
                {here.identity.model ?? here.identity.machine ?? here.facts.os} ·{' '}
                {here.identity.socModel || here.appleChip || here.facts.vendor}
                {here.hexagonArch ? ` · Hexagon v${here.hexagonArch}` : ''}
              </Text>
              <Text style={styles.small}>
                Chips open to chat:{' '}
                {here.engines.capabilities
                  .flatMap(c => c.devices)
                  .map(chip)
                  .join(', ') || 'CPU'}
              </Text>
              {here.engines.unavailable
                .filter(u => u.types.includes('chat'))
                .map(u => (
                  <Text key={`${u.runtime}-${u.device}`} style={styles.small}>
                    {chip(u.device)} off: {'detail' in u.reason && u.reason.detail ? u.reason.detail : u.reason.code}
                  </Text>
                ))}
            </View>
          )}
          {rows.map(r => (
            <View key={r.id} style={styles.card}>
              <Text style={styles.title}>{r.title}</Text>
              {r.ranOn && (
                <Text style={styles.ranOn} testID={`ran-on-${r.id}`}>
                  Ran on {chip(r.ranOn.device)} · {r.ranOn.runtime}
                  {r.speed ? ` · ${r.speed}` : ''}
                </Text>
              )}
              {r.ranOn?.processor_share !== undefined && (
                <Text style={styles.small}>
                  Processor share of the heavy steps: {Math.round(r.ranOn.processor_share * 100)}%
                </Text>
              )}
              {r.ranOn?.fallback_from.map((f, i) => (
                <Text key={i} style={styles.fallback}>
                  Not on {chip(f.device)}: {f.reason}
                </Text>
              ))}
              {r.answer ? <Text style={styles.answer}>{r.answer}</Text> : null}
              <Text style={r.status === 'failed' ? styles.failed : styles.small}>
                {r.note ??
                  (r.status === 'done'
                    ? ''
                    : r.status === 'running'
                      ? 'Running…'
                      : r.status === 'waiting'
                        ? 'Waiting'
                        : '')}
              </Text>
            </View>
          ))}
          <Pressable style={[styles.button, busy && styles.buttonOff]} disabled={busy} onPress={runAll}>
            <Text style={styles.buttonText}>{busy ? 'Running…' : 'Run again'}</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f5f2' },
  body: { padding: 16, paddingBottom: 48 },
  h1: { fontSize: 22, fontWeight: '700', color: '#111' },
  sub: { fontSize: 14, color: '#555', marginTop: 4, marginBottom: 12 },
  phone: { backgroundColor: '#111', borderRadius: 10, padding: 12, marginBottom: 12 },
  phoneLine: { color: '#fff', fontSize: 15, fontWeight: '600' },
  card: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#ddd'
  },
  title: { fontSize: 15, fontWeight: '600', color: '#111' },
  ranOn: { fontSize: 16, fontWeight: '700', color: '#0a6b2d', marginTop: 6 },
  answer: { fontSize: 15, color: '#222', marginTop: 6 },
  fallback: { fontSize: 13, color: '#8a5a00', marginTop: 4 },
  small: { fontSize: 13, color: '#666', marginTop: 4 },
  failed: { fontSize: 13, color: '#b00020', marginTop: 4 },
  button: { backgroundColor: '#111', borderRadius: 10, padding: 14, alignItems: 'center', marginTop: 8 },
  buttonOff: { opacity: 0.4 },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 15 }
});
