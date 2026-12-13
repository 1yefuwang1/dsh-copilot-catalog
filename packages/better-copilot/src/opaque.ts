/**
 * Capture and replay the provider-issued `reasoning_opaque` field.
 *
 * GitHub Copilot's Gemini routes stream an opaque reasoning signature on the
 * response delta and expect it back on the same assistant message in later
 * requests. pi-ai 1.9.0 captures and replays the value natively, so this module
 * is the fallback for hosts whose adapter drops it — and it always strips the
 * markers older releases wrote (pi-ai used to read only `reasoning`,
 * `reasoning_content` and `reasoning_text`).
 *
 * The value is carried through the one channel pi-ai does preserve: a
 * `reasoning_details` entry of type `reasoning.encrypted`. pi-ai stores it as
 * the thinking block's signature on the durable message and re-emits it as
 * `reasoning_details` on the next request. The capture half appends that entry
 * to the response delta; the replay half moves it back to the provider's
 * top-level field and strips the synthetic entry, so nothing this plugin
 * invented ever reaches the provider.
 *
 * Both halves are fail-open. A body or stream this module cannot parse is
 * passed through byte-identically rather than rejected or repaired, because the
 * opaque field is an optimisation: losing it costs provider fidelity, never
 * correctness of the request itself.
 *
 * @module dsh-better-copilot/opaque
 */

/** Format tag that marks the synthetic `reasoning_details` entry as ours. */
export const OPAQUE_MARKER_FORMAT = 'dsh-copilot/opaque/v1';

/** Marker id, so a foreign or stale entry is never mistaken for ours. */
export const OPAQUE_MARKER_ID = 'dsh-copilot-opaque';

/** One resolved snapshot of the reasoning-state replay group. */
export interface OpaqueSettings {
  /** Whether the value is captured and restored at all. Stripping always runs. */
  readonly enabled: boolean;
  /**
   * Whether the synthetic capture half runs. An omitted value means enabled, so
   * direct callers keep the historical default while the plugin passes the
   * schema default `false`.
   */
  readonly capture?: boolean;
  /** Longest opaque value carried; longer values are left alone. */
  readonly maxOpaqueChars: number;
  /** Most opaque values carried in one response. */
  readonly maxMarkers: number;
}

/** What one replay pass changed. */
export interface OpaqueReplayResult {
  /** Whether the request body differs from what the adapter built. */
  readonly changed: boolean;
  /** Assistant messages that gained a provider `reasoning_opaque` field. */
  readonly replayed: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const LF = 0x0a;
const NEWLINE = new Uint8Array([LF]);
/** The SSE field prefix this module rewrites; every other line stays untouched. */
const DATA_PREFIX = new Uint8Array([0x64, 0x61, 0x74, 0x61, 0x3a]);

/**
 * The largest partial line this rewriter buffers before giving up.
 *
 * A stream that never terminates a line cannot be rewritten safely, and holding
 * an unbounded tail would turn one malformed response into a memory leak. Past
 * this bound the rest of the stream is forwarded untouched.
 */
const MAX_PENDING_LINE_BYTES = 2 * 1024 * 1024;

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const joined = new Uint8Array(left.length + right.length);
  joined.set(left);
  joined.set(right, left.length);
  return joined;
}

/** Whether one line carries the `data:` SSE field. */
function hasDataPrefix(line: Uint8Array): boolean {
  if (line.length < DATA_PREFIX.length) return false;
  for (let index = 0; index < DATA_PREFIX.length; index += 1) {
    if (line[index] !== DATA_PREFIX[index]) return false;
  }
  return true;
}

/** The synthetic entry that carries one opaque value through pi-ai's replay channel. */
function opaqueMarker(opaque: string): Record<string, unknown> {
  return { type: 'reasoning.encrypted', id: OPAQUE_MARKER_ID, format: OPAQUE_MARKER_FORMAT, data: opaque };
}

/** Whether one `reasoning_details` entry is this module's carrier. */
function isOpaqueMarker(detail: unknown): detail is Record<string, unknown> & { data: string } {
  return isRecord(detail)
    && detail.type === 'reasoning.encrypted'
    && detail.id === OPAQUE_MARKER_ID
    && detail.format === OPAQUE_MARKER_FORMAT
    && typeof detail.data === 'string';
}

/**
 * Rewrite one SSE line, adding the carrier to every delta that streams an
 * opaque value.
 *
 * @param line - one complete line, without its terminating newline.
 * @param settings - the resolved group snapshot.
 * @param state - the per-response marker budget, mutated on a hit.
 * @returns the replacement line, or `undefined` when the line is unchanged.
 */
function rewriteDataLine(
  line: Uint8Array,
  settings: OpaqueSettings,
  state: { markers: number },
  decoder: TextDecoder,
  encoder: TextEncoder,
): Uint8Array | undefined {
  if (!hasDataPrefix(line)) return undefined;
  let payload: string;
  try {
    payload = decoder.decode(line.subarray(DATA_PREFIX.length)).trim();
  }
  catch {
    return undefined;
  }
  if (payload.length === 0 || payload === '[DONE]') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  }
  catch {
    return undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.choices)) return undefined;
  let changed = false;
  for (const choice of parsed.choices) {
    if (state.markers >= settings.maxMarkers) break;
    if (!isRecord(choice) || !isRecord(choice.delta)) continue;
    const delta = choice.delta;
    const opaque = delta.reasoning_opaque;
    if (typeof opaque !== 'string' || opaque.length === 0 || opaque.length > settings.maxOpaqueChars) continue;
    const details = Array.isArray(delta.reasoning_details) ? delta.reasoning_details : [];
    if (details.some((detail) => isOpaqueMarker(detail))) continue;
    delta.reasoning_details = [...details, opaqueMarker(opaque)];
    state.markers += 1;
    changed = true;
  }
  if (!changed) return undefined;
  return concat(encoder.encode('data: '), encoder.encode(JSON.stringify(parsed)));
}

/**
 * Rewrite one Copilot event-stream so the opaque reasoning value survives into
 * the durable transcript.
 *
 * The rewriter is byte-oriented: lines are split on `\n`, only `data:` lines
 * that carry a fresh opaque value are re-serialized, and every other byte is
 * forwarded exactly as it arrived. A malformed line, an oversized tail or an
 * internal failure switches the remainder of the stream to pass-through, so a
 * capture defect can never break a model response.
 *
 * @param source - the provider response body.
 * @param settings - the resolved group snapshot.
 * @returns the rewritten body; identical to `source` when nothing matched.
 */
export function captureReasoningOpaque(
  source: ReadableStream<Uint8Array>,
  settings: OpaqueSettings,
): ReadableStream<Uint8Array> {
  if (!settings.enabled || settings.capture === false) return source;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const state = { markers: 0 };
  let pending: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let passthrough = false;
  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (passthrough) {
        controller.enqueue(chunk);
        return;
      }
      let buffer: Uint8Array;
      try {
        buffer = pending.length === 0 ? chunk : concat(pending, chunk);
      }
      catch {
        // An allocation failure must not swallow the provider's bytes.
        controller.enqueue(chunk);
        return;
      }
      pending = new Uint8Array(0);
      let start = 0;
      for (let index = 0; index < buffer.length; index += 1) {
        if (buffer[index] !== LF) continue;
        const line = buffer.subarray(start, index);
        let rewritten: Uint8Array | undefined;
        try {
          rewritten = rewriteDataLine(line, settings, state, decoder, encoder);
        }
        catch {
          rewritten = undefined;
        }
        const out = rewritten ?? line;
        if (out.length > 0) controller.enqueue(out);
        controller.enqueue(NEWLINE);
        start = index + 1;
      }
      const rest = buffer.subarray(start);
      if (rest.length > MAX_PENDING_LINE_BYTES) {
        controller.enqueue(rest);
        passthrough = true;
        return;
      }
      pending = rest;
    },
    flush(controller) {
      if (pending.length > 0) controller.enqueue(pending);
    },
  }));
}

/**
 * Move every carried opaque value back onto its provider message.
 *
 * The synthetic entry is always stripped, even when the group is disabled or no
 * value can be moved: it is this plugin's invention and must never reach the
 * provider. The carried value is restored only while `enabled` is true, so a
 * legacy marker can never smuggle provider state through a disabled group. A
 * message that already carries `reasoning_opaque` keeps its value, so a
 * replayed body is idempotent and a provider-written field is never overwritten.
 *
 * @param request - the parsed Copilot request body, mutated in place.
 * @param settings - the resolved group snapshot.
 * @returns whether the body changed and how many messages were restored.
 */
export function applyOpaqueReplay(request: Record<string, unknown>, settings: OpaqueSettings): OpaqueReplayResult {
  if (!Array.isArray(request.messages)) return { changed: false, replayed: 0 };
  let changed = false;
  let replayed = 0;
  for (const message of request.messages) {
    if (!isRecord(message) || message.role !== 'assistant') continue;
    const details = message.reasoning_details;
    if (!Array.isArray(details) || details.length === 0) continue;
    const markers = details.filter((detail) => isOpaqueMarker(detail));
    if (markers.length === 0) continue;
    const kept = details.filter((detail) => !isOpaqueMarker(detail));
    if (settings.enabled) {
      const current = message.reasoning_opaque;
      if (typeof current !== 'string' || current.length === 0) {
        const carried = markers[markers.length - 1]?.data;
        if (carried !== undefined && carried.length > 0 && carried.length <= settings.maxOpaqueChars) {
          message.reasoning_opaque = carried;
          replayed += 1;
        }
      }
    }
    if (kept.length === 0) delete message.reasoning_details;
    else message.reasoning_details = kept;
    changed = true;
  }
  return { changed, replayed };
}
