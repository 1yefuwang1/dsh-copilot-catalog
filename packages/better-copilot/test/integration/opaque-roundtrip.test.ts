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

const settings: OpaqueSettings = { enabled: true, maxOpaqueChars: 8192, maxMarkers: 4 };

interface CapturedMessage {
  role?: string;
  content?: unknown;
  reasoning_details?: readonly Record<string, unknown>[];
  reasoning_opaque?: string;
  tool_calls?: readonly Record<string, unknown>[];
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

async function complete(messages: readonly unknown[], fetchImpl: typeof fetch): Promise<unknown> {
  const api = openAICompletionsApi();
  const stream = api.stream(MODEL, normalizeContext({ messages } as never), { apiKey: 'unused', fetch: fetchImpl });
  let done: { message: unknown } | undefined;
  for await (const event of stream) {
    if (event.type === 'done') done = event as unknown as { message: unknown };
  }
  assert.ok(done, 'the synthetic stream must reach a terminal event');
  return done.message;
}

test('the captured opaque value survives pi-ai and comes back as a provider field', async () => {
  // Call 1: the recorded response, rewritten by the capture half.
  // Call 2: the next turn, whose request body is what this test inspects.
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = transport(bodies, [neonToolCallSse(), PLAIN_SSE]);
  const capturing = (async (url: unknown, init: { body?: string }) => {
    const response = await fetchImpl(url as never, init as never);
    return new Response(captureReasoningOpaque(response.body!, settings), {
      status: response.status,
      headers: response.headers,
    });
  }) as unknown as typeof fetch;

  const assistant = await complete([{ role: 'user', content: 'Use the calc tool to add 17 and 25', timestamp: 0 }], capturing) as {
    content: readonly { type: string; thinking?: string; thinkingSignature?: string; text?: string }[];
    stopReason?: string;
  };

  const thinking = assistant.content.find((block) => block.type === 'thinking');
  assert.ok(thinking, 'pi-ai must create the thinking block its signature rides on');
  assert.ok(thinking.thinkingSignature, 'the carrier must survive into the thinking signature');
  const carried = JSON.parse(thinking.thinkingSignature) as readonly Record<string, unknown>[];
  assert.ok(carried.some((detail) => detail.format === OPAQUE_MARKER_FORMAT && detail.data === SYNTHETIC_OPAQUE), 'the carrier entry must round-trip through pi-ai');
  assert.equal(assistant.stopReason, 'toolUse');

  // Call 2: replay the assistant turn; pi-ai rebuilds `reasoning_details` from the signature.
  await complete([
    { role: 'user', content: 'Use the calc tool to add 17 and 25', timestamp: 0 },
    assistant,
    { role: 'user', content: 'Continue.', timestamp: 0 },
  ], fetchImpl);

  const next = bodies[1] as { messages: CapturedMessage[] };
  const replayed = next.messages.find((message) => message.role === 'assistant');
  assert.ok(replayed, 'the assistant turn must be re-sent');
  assert.ok(Array.isArray(replayed.reasoning_details), 'pi-ai must re-emit the carrier as reasoning_details');
  assert.ok(replayed.reasoning_details!.some((detail) => detail.format === OPAQUE_MARKER_FORMAT));

  // The wire stage turns the carrier into the provider's own field and strips it.
  assert.deepEqual(applyOpaqueReplay(next as unknown as Record<string, unknown>, settings), { changed: true, replayed: 1 });
  assert.equal(replayed.reasoning_opaque, SYNTHETIC_OPAQUE);
  assert.equal(replayed.reasoning_details, undefined);
});

test('without the capture half pi-ai drops the opaque value', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = transport(bodies, [neonToolCallSse(), PLAIN_SSE]);
  const assistant = await complete([{ role: 'user', content: 'hi', timestamp: 0 }], fetchImpl) as {
    content: readonly { type: string; thinkingSignature?: string }[];
  };
  const thinking = assistant.content.find((block) => block.type === 'thinking');
  if (thinking?.thinkingSignature !== undefined) {
    assert.ok(!thinking.thinkingSignature.includes(OPAQUE_MARKER_FORMAT), 'the control path must not carry our marker');
  }
  // The captured body proves the provider really sent the field; the failure is in the adapter.
  const first = JSON.stringify(bodies[0]);
  assert.ok(!first.includes('reasoning_opaque'), 'the request never carried the field outbound');
});
