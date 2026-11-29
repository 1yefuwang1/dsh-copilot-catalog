import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import { createConfig } from '../dist/config.js';
import { OPAQUE_MARKER_FORMAT } from '../dist/opaque.js';
import { createPlugin } from '../dist/plugin.js';
import { minimalDependencies } from './merged-fixtures.js';
import { neonToolCallSse, PLAIN_SSE, SYNTHETIC_OPAQUE } from './opaque-fixtures.js';

const Config = createConfig(minimalDependencies().original.Config);
const COPILOT_URL = 'https://api.enterprise.githubcopilot.com/chat/completions';
const OTHER_URL = 'https://api.deepseek.com/chat/completions';

/** The assistant turn a later request replays, carrying the synthetic entry. */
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
  config: unknown,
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

test('the mounted plugin captures the opaque value on a Copilot event stream', async () => {
  await withPlugin(Config({ providers: {} }), () => sse(neonToolCallSse()), async () => {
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
  await withPlugin(Config({ providers: {} }), () => sse(PLAIN_SSE), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), PLAIN_SSE);
  });
});

test('a non-event-stream response is not rewritten', async () => {
  const json = JSON.stringify({ choices: [{ message: { content: 'ok' } }] });
  await withPlugin(Config({ providers: {} }), () => new Response(json, { status: 200, headers: { 'content-type': 'application/json' } }), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), json);
  });
});

test('a failed response is passed through untouched', async () => {
  const failure = JSON.stringify({ error: { message: 'invalid request body' } });
  await withPlugin(Config({ providers: {} }), () => new Response(failure, { status: 400, headers: { 'content-type': 'text/event-stream' } }), async () => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    assert.equal(response.status, 400);
    assert.equal(await response.text(), failure);
  });
});

test('another origin is never rewritten', async () => {
  await withPlugin(Config({ providers: {} }), () => sse(neonToolCallSse()), async () => {
    const response = await globalThis.fetch(OTHER_URL, { method: 'POST', body: carriedBody() });
    assert.equal(await response.text(), neonToolCallSse());
  });
});

test('the mounted wire transform restores the provider field and strips the carrier', async () => {
  await withPlugin(Config({ providers: {} }), () => new Response('ok'), async ({ captures }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    await response.text();
    assert.equal(captures.length, 1, 'exactly one request reached the transport');
    const sent = JSON.parse(String(captures[0]!.init!.body)) as { messages: Record<string, unknown>[] };
    const assistant = sent.messages[1]!;
    assert.equal(assistant.reasoning_opaque, SYNTHETIC_OPAQUE);
    assert.equal(assistant.reasoning_details, undefined, 'the synthetic entry never reaches the provider');
  });
});

test('disabling the group leaves requests and responses byte-identical', async () => {
  const disabled = Config({ providers: {}, reasoningOpaque: { enabled: false } });
  await withPlugin(disabled, () => sse(neonToolCallSse()), async () => {
    const request = carriedBody();
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: request });
    assert.equal(await response.text(), neonToolCallSse(), 'nothing captured');
  });
});

test('enabling logFixes reports the restored message count', async () => {
  await withPlugin(Config({ providers: {}, reasoningOpaque: { logFixes: true } }), () => new Response('ok'), async ({ logs }) => {
    const response = await globalThis.fetch(COPILOT_URL, { method: 'POST', body: carriedBody() });
    await response.text();
    assert.ok(logs.info.some((line) => line.includes('restored opaque reasoning state on 1 assistant message(s)')), 'the count is logged once');
  });
});
