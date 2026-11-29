/**
 * Synthetic provider recordings for the opaque reasoning-state tests.
 *
 * The shape mirrors a live `github-copilot/gemini-4-neon` tool-call response
 * recorded on 2026-11-28: one delta carrying `tool_calls` and a provider-issued
 * `reasoning_opaque` value, then a finish chunk with usage, then `[DONE]`. The
 * opaque value itself is synthetic — the wire behaviour under test does not
 * depend on its contents.
 */

/** A plausible-length opaque value: the live recording carried 1,080 characters. */
export const SYNTHETIC_OPAQUE = 'c2lnbmF0dXJlLWZpeHR1cmU='.repeat(45);

/** One assistant delta exactly as Copilot streams it, with the opaque carrier. */
const delta = (opaque: string): string => JSON.stringify({
  id: 'chatcmpl-fixture',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'gemini-4-neon',
  choices: [{
    index: 0,
    delta: {
      role: 'assistant',
      content: null,
      tool_calls: [{
        index: 0,
        id: 'call_fixture_1',
        type: 'function',
        function: { name: 'calc', arguments: '{"expression":"17 + 25"}' },
      }],
      reasoning_opaque: opaque,
    },
    finish_reason: null,
  }],
});

/** The terminal chunk: no delta content, a finish reason and usage. */
const finish = JSON.stringify({
  id: 'chatcmpl-fixture',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'gemini-4-neon',
  choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
  usage: { completion_tokens: 69, prompt_tokens: 99, total_tokens: 168, reasoning_tokens: 47 },
});

/** A complete `text/event-stream` body in the recorded shape. */
export function neonToolCallSse(opaque: string = SYNTHETIC_OPAQUE): string {
  return `data: ${delta(opaque)}\n\ndata: ${finish}\n\ndata: [DONE]\n\n`;
}

/** An event stream with no opaque field, used as the byte-identity control. */
export const PLAIN_SSE = 'data: {"id":"x","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}\n\n'
  + `data: ${finish}\n\ndata: [DONE]\n\n`;

/** Stream one body through a source that emits the given chunks verbatim. */
export function sourceOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

/** Drain a byte stream as UTF-8 text. */
export async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}
