import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { createConfig, type BetterCopilotConfig } from '../dist/config.js';
import { OPAQUE_MARKER_FORMAT } from '../dist/opaque.js';
import { createPlugin } from '../dist/plugin.js';
import { minimalDependencies } from './merged-fixtures.js';
import { neonToolCallSse, PLAIN_SSE, SYNTHETIC_OPAQUE } from './opaque-fixtures.js';

const Config = createConfig(minimalDependencies().original.Config);
const COPILOT_URL = 'https://api.enterprise.githubcopilot.com/chat/completions';
const OTHER_URL = 'https://api.deepseek.com/chat/completions';
/** The loader rewrites a volatile leaf through this well-known symbol. */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

/** Simulate the loader committing a new value into a stable volatile leaf. */
function setVolatile<T>(leaf: { get(): T }, value: T): void {
  const write = (leaf as unknown as Record<symbol, ((next: T) => void) | undefined>)[VOLATILE_WRITE];
  assert.ok(write, 'a live config leaf exposes the runtime write hook');
  write(value);
}

/** The assistant turn a 0.5.12 session replays, carrying the synthetic entry. */
const carriedBody = (): string => JSON.stringify({
  model: 'gemini-4-neon',
  stream: true,
  messages: [
    { role: 'user', content: 'Add 17 and 25' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_fixture_1', type: 'function', function: { name: 'calc', arguments: '{"expression":"17 + 25"}' } }],
      reasoning_details: [{
        type: 'reasoning.encrypted', id: 'dsh-copilot-opaque', format: OPAQUE_MARKER_FORMAT, data: SYNTHETIC_OPAQUE,
      }],
    },
    { role: 'tool', tool_call_id: 'call_fixture_1', content: '42' },
  ],
});

/**
 * The same legacy turn next to reasoning details this plugin does not own: a
 * native encrypted entry and a visible thought must both survive the strip.
 */
const NATIVE_DETAIL = { type: 'reasoning.encrypted', id: 'provider-native', format: 'provider/opaque/v2', data: 'native-carried' };
const FOREIGN_DETAIL = { type: 'reasoning.text', text: 'visible thought' };
const mixedBody = (): string => JSON.stringify({
  model: 'gemini-4-neon',
  stream: true,
  messages: [
    { role: 'user', content: 'Add 17 and 25' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_fixture_1', type: 'function', function: { name: 'calc', arguments: '{"expression":"17 + 25"}' } }],
      reasoning_details: [
        FOREIGN_DETAIL,
        NATIVE_DETAIL,
        { type: 'reasoning.encrypted', id: 'dsh-copilot-opaque', format: OPAQUE_MARKER_FORMAT, data: SYNTHETIC_OPAQUE },
      ],
    },
    { role: 'tool', tool_call_id: 'call_fixture_1', content: '42' },
    { role: 'assistant', content: 'ok', reasoning_opaque: 'provider-native-value' },
  ],
});

function harness() {
  const logs = { info: [] as string[], warn: [] as string[] };
  const sink = (target: string[]) => (...args: unknown[]) => {
    let index = 1;
    target.push(String(args[0]).replace(/%[sd]/gu, () => String(args[index++])));
  };
  const ctx = {
    logger: { info: sink(logs.info), warn: sink(logs.warn) },
    effect(execute: () => () => void) { return execute(); },
    inject() { return () => {}; },
    get() { return undefined; },
    on() { return () => {}; },
  };
  return { ctx, logs };
}

interface Capture { input: RequestInfo | URL; init?: RequestInit }

/**
 * Mount the plugin over a fake transport and delegate one request, recording
 * what reached the transport so a rewrite can be observed.
 */
async function withPlugin(
  config: BetterCopilotConfig | unknown,
  downstream: () => Response | Promise<Response>,
  operate: (state: { logs: { info: string[]; warn: string[] }; captures: Capture[] }) => Promise<void>,
): Promise<void> {
  const state = harness();
  const captures: Capture[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captures.push({ input, init });
    return downstream();
  }) as typeof fetch;
  try {
    await createPlugin(minimalDependencies()).apply(state.ctx as unknown as Context, config as never);
    await operate({ logs: state.logs, captures });
  }
  finally {
    globalThis.fetch = original;
  }
}

const sse = (body: string): Response => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });

/** The provider body one request produced, parsed. */
function sentBody(captures: Capture[]): { messages: Record<string, unknown>[] } {
  assert.equal(captures.length, 1, 'exactly one request reached the transport');
  return JSON.parse(String(captures[0]!.init!.body)) as { messages: Record<string, unknown>[] };
}

test('the synthetic capture half is off by default: a Copilot stream passes through untouched', async () => {
  await withPlugin(Config({ providers: {} }), () => sse(neonToolCallSse()), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    const text = await response.text();
    assert.equal(text, neonToolCallSse(), 'no synthetic entry is added');
    assert.equal(text.includes(OPAQUE_MARKER_FORMAT), false);
  });
});

test('the mounted plugin captures the opaque value on a Copilot event stream when capture is on', async () => {
  await withPlugin(Config({ providers: {}, reasoningOpaque: { capture: true } }), () => sse(neonToolCallSse()), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    const text = await response.text();
    const rewritten = text.split('\n').find((line) => line.startsWith('data:') && line.includes(OPAQUE_MARKER_FORMAT));
    assert.ok(rewritten, 'the response must carry the synthetic reasoning-details entry');
    const payload = JSON.parse(rewritten.slice(5).trim()) as { choices: { delta: { reasoning_details?: unknown[] } }[] };
    const details = payload.choices[0]!.delta.reasoning_details ?? [];
    assert.ok(details.some((detail) => (detail as Record<string, unknown>).data === SYNTHETIC_OPAQUE));
    assert.ok(text.endsWith('data: [DONE]\n\n'), 'the terminal sentinel survives the rewrite');
  });
});

test('a stream without the field stays byte-identical', async () => {
  await withPlugin(Config({ providers: {}, reasoningOpaque: { capture: true } }), () => sse(PLAIN_SSE), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), PLAIN_SSE);
  });
});

test('a non-event-stream response is not rewritten', async () => {
  const json = JSON.stringify({ choices: [{ message: { content: 'ok' } }] });
  await withPlugin(Config({ providers: {}, reasoningOpaque: { capture: true } }), () => new Response(json, { status: 200, headers: { 'content-type': 'application/json' } }), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), json);
  });
});

test('a failed response is passed through untouched', async () => {
  const failure = JSON.stringify({ error: { message: 'invalid request body' } });
  await withPlugin(Config({ providers: {}, reasoningOpaque: { capture: true } }), () => new Response(failure, { status: 400, headers: { 'content-type': 'text/event-stream' } }), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(response.status, 400);
    assert.equal(await response.text(), failure);
  });
});

test('another origin is never rewritten', async () => {
  await withPlugin(Config({ providers: {}, reasoningOpaque: { capture: true } }), () => sse(neonToolCallSse()), async () => {
    const response = await globalThis.fetch(OTHER_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), neonToolCallSse());
  });
});

test('the mounted wire transform restores the provider field and strips the carrier', async () => {
  await withPlugin(Config({ providers: {} }), () => new Response('ok'), async ({ captures }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    await response.text();
    const assistant = sentBody(captures).messages[1]!;
    assert.equal(assistant.reasoning_opaque, SYNTHETIC_OPAQUE);
    assert.equal(assistant.reasoning_details, undefined, 'the synthetic entry never reaches the provider');
  });
});

test('disabling the group leaves responses untouched but still strips the carrier without restoring', async () => {
  const disabled = Config({ providers: {}, reasoningOpaque: { enabled: false } });
  await withPlugin(disabled, () => sse(neonToolCallSse()), async ({ captures }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), neonToolCallSse(), 'nothing captured');
    const assistant = sentBody(captures).messages[1]!;
    assert.equal(Object.hasOwn(assistant, 'reasoning_opaque'), false, 'a disabled group never restores the value');
    assert.equal(assistant.reasoning_details, undefined, 'the plugin carrier is stripped regardless');
  });
});

test('enabled: false with capture: true neither captures nor restores the value', async () => {
  const config = Config({ providers: {}, reasoningOpaque: { enabled: false, capture: true } });
  await withPlugin(config, () => sse(neonToolCallSse()), async ({ captures }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), neonToolCallSse(), 'capture is gated by enabled, not by capture');
    assert.equal(Object.hasOwn(sentBody(captures).messages[1]!, 'reasoning_opaque'), false);
  });
});

test('a live capture toggle takes effect without remounting', async () => {
  const config = Config({ providers: {} });
  await withPlugin(config, () => sse(neonToolCallSse()), async () => {
    const before = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await before.text(), neonToolCallSse(), 'the mounted default captures nothing');
    // The loader rewrites the stable volatile leaf; the plugin re-reads it on every response.
    setVolatile(config.reasoningOpaque.capture, true);
    assert.equal(config.reasoningOpaque.capture.get(), true);
    const after = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    const text = await after.text();
    assert.ok(text.includes(OPAQUE_MARKER_FORMAT), 'capture starts without a remount');
    assert.ok(text.endsWith('data: [DONE]\n\n'));
  });
});

test('a legacy marker in the request is stripped even when the group is disabled', async () => {
  const config = Config({ providers: {}, reasoningOpaque: { enabled: false } });
  await withPlugin(config, () => new Response('ok'), async ({ captures }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: mixedBody() });
    await response.text();
    assert.equal(String(captures[0]!.init!.body).includes(OPAQUE_MARKER_FORMAT), false, 'no plugin marker reaches the provider');
    const sent = sentBody(captures);
    const stripped = sent.messages[1]!;
    assert.equal(Object.hasOwn(stripped, 'reasoning_opaque'), false, 'no value is restored while disabled');
    assert.deepEqual(stripped.reasoning_details, [FOREIGN_DETAIL, NATIVE_DETAIL], 'foreign and native details are untouched');
    const nativeOpaque = sent.messages[3]!;
    assert.equal(nativeOpaque.reasoning_opaque, 'provider-native-value', 'a provider-written field is never removed');
  });
});

test('enabling logFixes reports the restored message count', async () => {
  await withPlugin(Config({ providers: {}, reasoningOpaque: { logFixes: true } }), () => new Response('ok'), async ({ logs }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    await response.text();
    assert.ok(logs.info.some((line) => line.includes('restored opaque reasoning state on 1 assistant message(s)')), 'the count is logged once');
  });
});
