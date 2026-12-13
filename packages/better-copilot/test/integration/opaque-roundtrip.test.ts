import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import { applyOpaqueReplay, captureReasoningOpaque, OPAQUE_MARKER_FORMAT, type OpaqueSettings } from '../../dist/opaque.js';
import { neonToolCallSse, PLAIN_SSE, SYNTHETIC_OPAQUE } from '../opaque-fixtures.js';

type StreamArgs = Parameters<ReturnType<typeof openAICompletionsApi>['stream']>;
const MODEL = {
  id: 'gemini-4-neon', name: 'Gemini 4 Neon', api: 'openai-completions', provider: 'github-copilot',
  baseUrl: 'https://api.enterprise.githubcopilot.com', contextWindow: 1048576, maxTokens: 65536,
  input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true,
  headers: { 'User-Agent': 'GitHubCopilotChat/0.68.0', 'Editor-Version': 'vscode/1.140.0' },
} as unknown as StreamArgs[0];

/** The plugin's schema default: capture off, restore/strip on. */
const settings: OpaqueSettings = { enabled: true, capture: false, maxOpaqueChars: 8192, maxMarkers: 4 };
/** Direct-caller settings, where an omitted `capture` still means enabled. */
const capturing: OpaqueSettings = { enabled: true, maxOpaqueChars: 8192, maxMarkers: 4 };

interface CapturedMessage {
  role?: string;
  content?: unknown;
  reasoning_details?: readonly Record<string, unknown>[];
  reasoning_opaque?: string;
  tool_calls?: readonly Record<string, unknown>[];
}

interface AssistantShape {
  content: readonly { type: string; thinking?: string; thinkingSignature?: string; text?: string }[];
  stopReason?: string;
}

/**
 * Drive one real pi-ai completion over a synthetic transport, recording every
 * request body the adapter built.
 */
function transport(bodies: Record<string, unknown>[], responses: readonly string[]) {
  let served = 0;
  return (async (_url: unknown, init: { body?: string }) => {
    bodies.push(JSON.parse(init.body ?? '{}') as Record<string, unknown>);
    const body = responses[Math.min(served, responses.length - 1)]!;
    served += 1;
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as typeof fetch;
}

async function complete(messages: readonly unknown[], fetchImpl: typeof fetch): Promise<AssistantShape> {
  const api = openAICompletionsApi();
  const stream = api.stream(MODEL, normalizeContext({ messages } as never), { apiKey: 'unused', fetch: fetchImpl });
  let done: { message: unknown } | undefined;
  for await (const event of stream) {
    if (event.type === 'done') done = event as unknown as { message: unknown };
  }
  assert.ok(done, 'the synthetic stream must reach a terminal event');
  return done.message as AssistantShape;
}

/** The thinking block pi-ai creates for the reasoning replay metadata. */
function thinkingOf(assistant: AssistantShape) {
  const thinking = assistant.content.find((block) => block.type === 'thinking');
  assert.ok(thinking, 'pi-ai must create the thinking block its signature rides on');
  assert.ok(thinking.thinkingSignature, 'the replay metadata must survive into the thinking signature');
  return thinking;
}

/** The assistant turn of one captured request body. */
function replayedAssistant(body: Record<string, unknown>): CapturedMessage {
  const messages = (body as { messages: CapturedMessage[] }).messages;
  const assistant = messages.find((message) => message.role === 'assistant');
  assert.ok(assistant, 'the assistant turn must be re-sent');
  return assistant;
}

test('with capture off, pi-ai 1.9 replays reasoning_opaque natively on the next request', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = transport(bodies, [neonToolCallSse(), PLAIN_SSE]);

  // Turn 1: the plain adapter path, with no plugin capture stage in the middle.
  const assistant = await complete(
    [{ role: 'user', content: 'Use the calc tool to add 17 and 25', timestamp: 0 }], fetchImpl);
  assert.equal(assistant.stopReason, 'toolUse');
  assert.equal(JSON.stringify(bodies[0]).includes('reasoning_opaque'), false, 'the field first arrives on the response');
  // pi-ai 1.9 captured the provider field itself, and added no plugin carrier.
  const thinking = thinkingOf(assistant);
  assert.ok(thinking.thinkingSignature!.includes('reasoning_opaque'), 'the native signature carries the provider field');
  assert.equal(thinking.thinkingSignature!.includes(OPAQUE_MARKER_FORMAT), false, 'no synthetic marker was invented');

  // Turn 2: replay the assistant turn and inspect the request pi-ai built.
  await complete([
    { role: 'user', content: 'Use the calc tool to add 17 and 25', timestamp: 0 },
    assistant,
    { role: 'user', content: 'Continue.', timestamp: 0 },
  ], fetchImpl);

  const replayed = replayedAssistant(bodies[1]!);
  assert.equal(replayed.reasoning_opaque, SYNTHETIC_OPAQUE, 'pi-ai replays the value as the provider field');
  assert.equal(JSON.stringify(bodies[1]).includes(OPAQUE_MARKER_FORMAT), false, 'no synthetic carrier is sent');
  // Nothing is left for the plugin's wire stage to repair.
  assert.deepEqual(applyOpaqueReplay(structuredClone(bodies[1]!), settings), { changed: false, replayed: 0 });
});

test('a 0.5.12 carrier is rewritten to reasoning_opaque and stripped, and only stripped when disabled', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = transport(bodies, [neonToolCallSse(), PLAIN_SSE]);
  // Turn 1 runs the retired synthetic capture so the session stores what 0.5.12 stored.
  const capturingFetch = (async (url: unknown, init: { body?: string }) => {
    const response = await fetchImpl(url as never, init as never);
    return new Response(captureReasoningOpaque(response.body!, capturing), {
      status: response.status,
      headers: response.headers,
    });
  }) as unknown as typeof fetch;
  const assistant = await complete(
    [{ role: 'user', content: 'Use the calc tool to add 17 and 25', timestamp: 0 }], capturingFetch);
  const carried = JSON.parse(thinkingOf(assistant).thinkingSignature!) as readonly Record<string, unknown>[];
  assert.ok(carried.some((detail) => detail.format === OPAQUE_MARKER_FORMAT && detail.data === SYNTHETIC_OPAQUE),
    'the 0.5.12 session carrier round-trips through pi-ai');

  // Turn 2: pi-ai replays the stored carrier as reasoning_details.
  await complete([
    { role: 'user', content: 'Use the calc tool to add 17 and 25', timestamp: 0 },
    assistant,
    { role: 'user', content: 'Continue.', timestamp: 0 },
  ], fetchImpl);

  const legacy = bodies[1]!;
  const legacyAssistant = replayedAssistant(legacy);
  assert.ok(Array.isArray(legacyAssistant.reasoning_details), 'pi-ai re-emits the stored carrier');
  assert.ok(legacyAssistant.reasoning_details!.some((detail) => detail.format === OPAQUE_MARKER_FORMAT));

  // Enabled: the carrier becomes the provider field and is stripped.
  const enabled = structuredClone(legacy);
  assert.deepEqual(applyOpaqueReplay(enabled, settings), { changed: true, replayed: 1 });
  const restored = replayedAssistant(enabled);
  assert.equal(restored.reasoning_opaque, SYNTHETIC_OPAQUE);
  assert.equal(restored.reasoning_details, undefined, 'the plugin carrier never reaches the provider');
  assert.equal(JSON.stringify(enabled).includes(OPAQUE_MARKER_FORMAT), false);

  // Disabled: the carrier is still stripped, and its value is never restored.
  const disabled = structuredClone(legacy);
  assert.deepEqual(applyOpaqueReplay(disabled, { ...settings, enabled: false }), { changed: true, replayed: 0 });
  const stripped = replayedAssistant(disabled);
  assert.equal(Object.hasOwn(stripped, 'reasoning_opaque'), false, 'a disabled group never restores the value');
  assert.equal(stripped.reasoning_details, undefined, 'the plugin carrier never reaches the provider');
  assert.equal(JSON.stringify(disabled).includes(OPAQUE_MARKER_FORMAT), false);
});
