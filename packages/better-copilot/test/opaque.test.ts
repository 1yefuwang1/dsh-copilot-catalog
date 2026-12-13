import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyOpaqueReplay,
  captureReasoningOpaque,
  OPAQUE_MARKER_FORMAT,
  OPAQUE_MARKER_ID,
  type OpaqueSettings,
} from '../dist/opaque.js';
import { drain, neonToolCallSse, PLAIN_SSE, sourceOf, SYNTHETIC_OPAQUE } from './opaque-fixtures.js';

const settings: OpaqueSettings = { enabled: true, maxOpaqueChars: 8192, maxMarkers: 4 };

/** The synthetic entry this plugin owns, in the shape pi-ai accepts and replays. */
const marker = (data: string): Record<string, unknown> => ({
  type: 'reasoning.encrypted', id: OPAQUE_MARKER_ID, format: OPAQUE_MARKER_FORMAT, data,
});

/** Every parseable `data:` payload in one stream. */
function payloads(text: string): Record<string, unknown>[] {
  const parsed: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]' || payload.length === 0) continue;
    try {
      parsed.push(JSON.parse(payload) as Record<string, unknown>);
    }
    catch {
      // Deliberately malformed control lines are the point of one test.
    }
  }
  return parsed;
}

/** The carrier entries a rewritten stream carries. */
function markers(text: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  for (const payload of payloads(text)) {
    for (const choice of (payload.choices as readonly Record<string, unknown>[])) {
      const delta = choice.delta as Record<string, unknown>;
      for (const detail of (delta.reasoning_details as readonly Record<string, unknown>[] | undefined) ?? []) {
        if (detail.format === OPAQUE_MARKER_FORMAT) found.push(detail);
      }
    }
  }
  return found;
}

test('a stream with no opaque field is forwarded byte-identically', async () => {
  const body = PLAIN_SSE;
  for (const chunks of [[body], [body.slice(0, 7), body.slice(7, 41), body.slice(41)], [body.slice(0, 1), body.slice(1)]]) {
    assert.equal(await drain(captureReasoningOpaque(sourceOf(chunks), settings)), body);
  }
});

test('the opaque value becomes a pi-ai replay entry on the same delta', async () => {
  const out = await drain(captureReasoningOpaque(sourceOf([neonToolCallSse()]), settings));
  const found = markers(out);
  assert.equal(found.length, 1, 'exactly one carrier entry');
  assert.deepEqual(found[0], marker(SYNTHETIC_OPAQUE));
  assert.ok(out.endsWith('data: [DONE]\n\n'), 'the terminal sentinel survives');
  // The provider's own fields are preserved: only the carrier was added.
  const first = payloads(out)[0]!.choices;
  assert.equal((first as Record<string, unknown>[])[0]!.finish_reason, null);
});

test('a data line split across transport chunks is still rewritten once', async () => {
  const body = neonToolCallSse();
  const cut = body.indexOf('reasoning_opaque') + 5;
  const out = await drain(captureReasoningOpaque(sourceOf([body.slice(0, cut), body.slice(cut)]), settings));
  assert.equal(markers(out).length, 1);
  assert.deepEqual(markers(out)[0], marker(SYNTHETIC_OPAQUE));
});

test('malformed and non-data lines pass through untouched', async () => {
  const body = `event: ping\n\ndata: {not json\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_opaque: 'x'.repeat(8) } }] })}\n\n`;
  const out = await drain(captureReasoningOpaque(sourceOf([body]), settings));
  assert.ok(out.startsWith('event: ping\n\ndata: {not json\n\n'), 'the malformed prefix is byte-identical');
  assert.equal(markers(out).length, 1, 'the valid line after it is still captured');
});

test('a value longer than the bound is left alone rather than truncated', async () => {
  const long = 'x'.repeat(64);
  const out = await drain(captureReasoningOpaque(sourceOf([neonToolCallSse(long)]), { ...settings, maxOpaqueChars: 32 }));
  assert.equal(out, neonToolCallSse(long), 'nothing changed means nothing re-serialized');
});

test('the per-response budget bounds how many values are carried', async () => {
  const line = (value: string): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_opaque: value } }] })}\n\n`;
  const body = line('a'.repeat(16)) + line('b'.repeat(16)) + line('c'.repeat(16));
  const out = await drain(captureReasoningOpaque(sourceOf([body]), { ...settings, maxMarkers: 2 }));
  assert.equal(markers(out).length, 2, 'only the first two fit the budget');
});

test('CRLF line endings survive on unchanged lines', async () => {
  const body = 'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\r\n\r\n';
  assert.equal(await drain(captureReasoningOpaque(sourceOf([body]), settings)), body);
});

test('a carried value is moved back to the provider field and the carrier is stripped', () => {
  const request = {
    model: 'gemini-4-neon',
    messages: [
      { role: 'user', content: 'Add 17 and 25' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'calc', arguments: '{}' } }], reasoning_details: [marker(SYNTHETIC_OPAQUE)] },
      { role: 'tool', tool_call_id: 'call_1', content: '42' },
    ],
  };
  const result = applyOpaqueReplay(request, settings);
  assert.deepEqual(result, { changed: true, replayed: 1 });
  const assistant = request.messages[1] as Record<string, unknown>;
  assert.equal(assistant.reasoning_opaque, SYNTHETIC_OPAQUE);
  assert.equal(assistant.reasoning_details, undefined, 'the synthetic entry never reaches the provider');
  // A second pass has nothing left to do.
  assert.deepEqual(applyOpaqueReplay(request, settings), { changed: false, replayed: 0 });
});

test('foreign reasoning details are preserved and ours is still stripped', () => {
  const foreign = { type: 'reasoning.text', text: 'visible thought' };
  const request = {
    messages: [{
      role: 'assistant',
      content: 'ok',
      reasoning_details: [foreign, marker('carried')],
    }],
  };
  assert.deepEqual(applyOpaqueReplay(request, settings), { changed: true, replayed: 1 });
  const assistant = request.messages[0] as Record<string, unknown>;
  assert.deepEqual(assistant.reasoning_details, [foreign]);
  assert.equal(assistant.reasoning_opaque, 'carried');
});

test('a provider-written opaque field is never overwritten', () => {
  const request = {
    messages: [{ role: 'assistant', content: 'ok', reasoning_opaque: 'provider', reasoning_details: [marker('carried')] }],
  };
  assert.deepEqual(applyOpaqueReplay(request, settings), { changed: true, replayed: 0 });
  const assistant = request.messages[0] as Record<string, unknown>;
  assert.equal(assistant.reasoning_opaque, 'provider');
  assert.equal(assistant.reasoning_details, undefined);
});

test('an oversize carried value is stripped without being replayed', () => {
  const request = { messages: [{ role: 'assistant', content: 'ok', reasoning_details: [marker('x'.repeat(64))] }] };
  assert.deepEqual(applyOpaqueReplay(request, { ...settings, maxOpaqueChars: 32 }), { changed: true, replayed: 0 });
  const assistant = request.messages[0] as Record<string, unknown>;
  assert.equal(assistant.reasoning_opaque, undefined);
  assert.equal(assistant.reasoning_details, undefined);
});

test('non-assistant messages and unrelated bodies are untouched', () => {
  const request = {
    messages: [
      { role: 'user', content: 'hi', reasoning_details: [marker('carried')] },
      { role: 'assistant', content: 'plain' },
    ],
  };
  assert.deepEqual(applyOpaqueReplay(request, settings), { changed: false, replayed: 0 });
});

test('an omitted capture setting keeps the synthetic capture half on for direct callers', async () => {
  // `OpaqueSettings.capture` is optional: omitted means enabled, so direct callers
  // keep the historical behaviour while the plugin passes the schema default false.
  const out = await drain(captureReasoningOpaque(sourceOf([neonToolCallSse()]), settings));
  assert.equal(markers(out).length, 1);
  assert.deepEqual(markers(out)[0], marker(SYNTHETIC_OPAQUE));
});

test('capture: false turns only the capture half off', async () => {
  const body = neonToolCallSse();
  assert.equal(await drain(captureReasoningOpaque(sourceOf([body]), { ...settings, capture: false })), body);
  // The replay half is gated by `enabled` alone: it still restores and strips.
  const request = { messages: [{ role: 'assistant', content: 'ok', reasoning_details: [marker('carried')] }] };
  assert.deepEqual(applyOpaqueReplay(request, { ...settings, capture: false }), { changed: true, replayed: 1 });
  const assistant = request.messages[0] as Record<string, unknown>;
  assert.equal(assistant.reasoning_opaque, 'carried');
  assert.equal(assistant.reasoning_details, undefined);
});

test('a disabled group makes only the capture half inert', async () => {
  const off = { ...settings, enabled: false };
  const body = neonToolCallSse();
  assert.equal(await drain(captureReasoningOpaque(sourceOf([body]), off)), body);
});

test('a disabled group still strips its own marker without restoring the value', () => {
  const off = { ...settings, enabled: false };
  const request = { messages: [{ role: 'assistant', content: 'ok', reasoning_details: [marker('carried')] }] };
  assert.deepEqual(applyOpaqueReplay(request, off), { changed: true, replayed: 0 });
  const assistant = request.messages[0] as Record<string, unknown>;
  assert.equal(Object.hasOwn(assistant, 'reasoning_opaque'), false, 'a disabled group never restores the value');
  assert.equal(assistant.reasoning_details, undefined, 'the plugin-owned entry is stripped regardless');
});

test('a disabled group strips its marker while preserving foreign reasoning details', () => {
  const foreign = { type: 'reasoning.text', text: 'visible thought' };
  const request = { messages: [{ role: 'assistant', content: 'ok', reasoning_details: [foreign, marker('carried')] }] };
  const off = { ...settings, enabled: false };
  assert.deepEqual(applyOpaqueReplay(request, off), { changed: true, replayed: 0 });
  const assistant = request.messages[0] as Record<string, unknown>;
  assert.deepEqual(assistant.reasoning_details, [foreign]);
  assert.equal(Object.hasOwn(assistant, 'reasoning_opaque'), false);
});

test('a marker-free body stays unchanged whether or not the group is enabled', () => {
  for (const enabled of [true, false]) {
    const native = { messages: [{ role: 'assistant', content: 'ok', reasoning_opaque: 'provider-native' }] };
    assert.deepEqual(applyOpaqueReplay(native, { ...settings, enabled }), { changed: false, replayed: 0 });
    const details = { messages: [{ role: 'assistant', content: 'ok', reasoning_details: [{ type: 'reasoning.text', text: 'native' }] }] };
    assert.deepEqual(applyOpaqueReplay(details, { ...settings, enabled }), { changed: false, replayed: 0 });
  }
});

