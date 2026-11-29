import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';

/** A complete Copilot-facing identity, or the minimal fingerprint fix. */
export type WireIdentityMode = 'basic' | 'full';
export type WireIdentitySetting = WireIdentityMode | 'off';

export interface CopilotWireIdentity {
  readonly mode: WireIdentityMode;
  readonly userAgent: string;
  readonly editorVersion: string;
  readonly editorPluginVersion: string;
  readonly copilotIntegrationId: string;
  readonly githubApiVersion: string;
  readonly userAgentLibraryVersion: string;
  readonly editorDeviceId?: string;
  readonly machineId?: string;
  readonly sessionId?: string;
}

export interface CopilotWireIdentityOverrides {
  readonly userAgent?: string;
  readonly editorVersion?: string;
  readonly editorPluginVersion?: string;
  readonly copilotIntegrationId?: string;
  readonly githubApiVersion?: string;
  readonly userAgentLibraryVersion?: string;
  readonly editorDeviceId?: string;
  readonly machineId?: string;
  readonly sessionId?: string;
}

const BASE_IDENTITY = Object.freeze({
  userAgent: 'GitHubCopilotChat/0.68.0',
  editorVersion: 'vscode/1.140.0',
  editorPluginVersion: 'copilot-chat/0.68.0',
  copilotIntegrationId: 'vscode-chat',
  githubApiVersion: '2026-08-01',
  userAgentLibraryVersion: 'electron-fetch',
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const HEADER_VALUE_UNSAFE = /[\u0000-\u001f\u007f]/u;
const INVALID_MACS = new Set(['00:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff', 'ac:de:48:00:11:22']);
const COPILOT_REQUEST_PATHS = ['/models', '/chat/completions', '/responses', '/v1/messages', '/embeddings'] as const;
const REMOVED_HEADERS = ['openai-organization', 'openai-project', 'anthropic-dangerous-direct-browser-access'] as const;
const GHE_COPILOT_HOST = /^copilot-api\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com$/u;

function assertIdentityValue(value: string, name: string): void {
  if (!value || value.length > 1024 || HEADER_VALUE_UNSAFE.test(value)) {
    throw new TypeError(`Invalid Copilot wire identity value: ${name}`);
  }
}

function xdgDirectory(value: string | undefined, fallback: string): string {
  return value !== undefined && value.trim() ? value : join(homedir(), fallback);
}

function machineIdPath(): string | undefined {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Code', 'machineid');
  if (process.platform === 'linux') return join(xdgDirectory(process.env.XDG_CONFIG_HOME, '.config'), 'Code', 'machineid');
  const appData = process.env.APPDATA;
  if (process.platform === 'win32' && appData !== undefined && appData.trim()) return join(appData, 'Code', 'machineid');
  return undefined;
}

function editorDeviceIdPath(): string | undefined {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Microsoft', 'DeveloperTools', 'deviceid');
  }
  if (process.platform === 'linux') {
    return join(xdgDirectory(process.env.XDG_CACHE_HOME, '.cache'), 'Microsoft', 'DeveloperTools', 'deviceid');
  }
  return undefined;
}

/** Read and validate a local UUID identity file; every failure is a safe absence. */
export function readStoredUuid(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  try {
    const value = readFileSync(path, 'utf8').trim();
    return UUID.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function firstMac(): string | undefined {
  try {
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries ?? []) {
        const mac = entry.mac.replaceAll('-', ':').toLowerCase();
        if (mac && !INVALID_MACS.has(mac)) return mac;
      }
    }
  } catch {
    // Best-effort hardware identity only.
  }
  return undefined;
}

/** A stable UUID-shaped fallback so the header never carries a MAC verbatim. */
export function machineIdFromMac(mac: string | undefined): string {
  const digest = createHash('sha256').update(mac ?? randomUUID(), 'utf8').digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

/**
 * Build the identity once per mount.
 *
 * `basic` never touches the filesystem. `full` uses the same local VS Code
 * identity files as the official client when present, with UUID fallbacks.
 */
export function createCopilotWireIdentity(
  mode: WireIdentityMode = 'full',
  overrides: CopilotWireIdentityOverrides = {},
): CopilotWireIdentity {
  if (mode !== 'basic' && mode !== 'full') throw new TypeError('Invalid Copilot wire identity mode');
  const userAgent = overrides.userAgent ?? BASE_IDENTITY.userAgent;
  const editorVersion = overrides.editorVersion ?? BASE_IDENTITY.editorVersion;
  const editorPluginVersion = overrides.editorPluginVersion ?? BASE_IDENTITY.editorPluginVersion;
  const copilotIntegrationId = overrides.copilotIntegrationId ?? BASE_IDENTITY.copilotIntegrationId;
  const githubApiVersion = overrides.githubApiVersion ?? BASE_IDENTITY.githubApiVersion;
  const userAgentLibraryVersion = overrides.userAgentLibraryVersion ?? BASE_IDENTITY.userAgentLibraryVersion;
  for (const [name, value] of Object.entries({
    userAgent, editorVersion, editorPluginVersion, copilotIntegrationId, githubApiVersion, userAgentLibraryVersion,
  })) assertIdentityValue(value, name);

  if (mode === 'basic') {
    // Explicitly ignore device/machine/session overrides: basic stays file-free.
    return Object.freeze({
      mode, userAgent, editorVersion, editorPluginVersion, copilotIntegrationId,
      githubApiVersion, userAgentLibraryVersion,
    });
  }

  const editorDeviceId = overrides.editorDeviceId ?? readStoredUuid(editorDeviceIdPath()) ?? randomUUID();
  const machineId = overrides.machineId ?? readStoredUuid(machineIdPath()) ?? machineIdFromMac(firstMac());
  const sessionId = overrides.sessionId ?? randomUUID();
  for (const [name, value] of Object.entries({ editorDeviceId, machineId, sessionId })) assertIdentityValue(value, name);
  return Object.freeze({
    mode, userAgent, editorVersion, editorPluginVersion, copilotIntegrationId,
    githubApiVersion, userAgentLibraryVersion, editorDeviceId, machineId, sessionId,
  });
}

/** The complete discovery trust shape: HTTPS, no userinfo, default port, known host. */
export function isTrustedCopilotUrl(url: URL): boolean {
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' ||
      (url.port !== '' && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return host.endsWith('.githubcopilot.com') || GHE_COPILOT_HOST.test(host);
}

/** Exact path or slash-delimited descendant, never a bare string prefix. */
export function isCopilotRequestPath(pathname: string): boolean {
  return COPILOT_REQUEST_PATHS.some((base) => pathname === base || pathname.startsWith(`${base}/`));
}

/**
 * Rewrite only Copilot identity and SDK-fingerprint headers.
 *
 * Behavior headers (`X-GitHub-Api-Version`, `Openai-Intent`, `X-Interaction-Type`,
 * `Content-Type`, `X-Interaction-Id`) are preserved exactly, including absence.
 * Only identity headers are overridden and SDK fingerprints removed.
 */
export function rewriteCopilotRequestHeaders(url: URL, headers: Headers, identity: CopilotWireIdentity): boolean {
  if (!isTrustedCopilotUrl(url) || !isCopilotRequestPath(url.pathname)) return false;

  for (const name of [...headers.keys()]) {
    if (name.startsWith('x-stainless-')) headers.delete(name);
  }
  for (const name of REMOVED_HEADERS) headers.delete(name);

  headers.set('user-agent', identity.userAgent);
  headers.set('editor-version', identity.editorVersion);
  headers.set('editor-plugin-version', identity.editorPluginVersion);
  headers.set('copilot-integration-id', identity.copilotIntegrationId);

  if (identity.mode === 'basic') return true;

  const { editorDeviceId, machineId, sessionId } = identity;
  if (editorDeviceId === undefined || machineId === undefined || sessionId === undefined) {
    throw new TypeError('Full Copilot wire identity requires device, machine, and session IDs');
  }
  headers.set('editor-device-id', editorDeviceId);
  headers.set('vscode-machineid', machineId);
  headers.set('vscode-sessionid', sessionId);
  headers.set('x-vscode-user-agent-library-version', identity.userAgentLibraryVersion);

  const requestId = headers.get('x-request-id')?.trim() || randomUUID();
  headers.set('x-request-id', requestId);
  if (!headers.get('x-agent-task-id')?.trim()) headers.set('x-agent-task-id', requestId);

  return true;
}

/** `full` is the default; `basic` is the minimal fingerprint fix; `0` disables. */
export function wireIdentityMode(env: NodeJS.ProcessEnv = process.env): WireIdentitySetting {
  const value = env.DSH_COPILOT_WIRE_IDENTITY?.trim().toLowerCase();
  if (value === '0' || value === 'off' || value === 'false') return 'off';
  if (value === 'basic') return 'basic';
  return 'full';
}

type Fetch = typeof globalThis.fetch;

/**
 * Rewrite one serialized Copilot request body before dispatch.
 *
 * Returning a string replaces the body; `undefined` keeps it byte-identical.
 * A throw is contained like every other pre-dispatch normalization failure.
 *
 * The transform receives the body whatever encoding the caller used: a string
 * `init.body`, or the body a single `Request` argument carries. A transport that
 * normalizes every call into a `Request` (as a fetch observer does) leaves no
 * `init` at all, so reading only `init.body` would silently skip every stage.
 */
export type CopilotRequestTransform = (request: { readonly url: URL; readonly body: string }) => string | undefined;

/**
 * Replace one Copilot response before the caller reads it.
 *
 * Returning a `Response` replaces the one the transport produced; returning
 * `undefined` keeps it byte-identical. A throw is contained like every other
 * wire failure. The replacement must carry the original status and headers: this
 * hook exists to rewrite a stream, not to reinterpret the exchange.
 */
export type CopilotResponseTransform = (response: Response, request: { readonly url: URL }) => Response | undefined;

interface ControllerState {
  active: boolean;
  identity: CopilotWireIdentity | null;
  transform: CopilotRequestTransform | null;
  response: CopilotResponseTransform | null;
  /** Header installers; the identity applies while at least one is live. */
  installs: number;
  /** Body installers; the transform applies while at least one is live. */
  transforms: number;
  /** Response installers; the response transform applies while at least one is live. */
  responses: number;
  readonly wrappers: WeakSet<Fetch>;
  readonly downstreams: WeakMap<Fetch, Fetch>;
  current?: { wrapper: Fetch; downstream: Fetch };
}

let controller: ControllerState | undefined;

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof Request) return new URL(input.url);
  if (input instanceof URL) return new URL(input.href);
  return new URL(input);
}

/**
 * Derive the effective header set without touching the body.
 *
 * A supplied `init.headers` replaces the Request's headers per Fetch; an
 * explicit empty set must therefore keep Authorization cleared.
 */
function effectiveHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  if (init?.headers !== undefined) return new Headers(init.headers);
  if (input instanceof Request) return new Headers(input.headers);
  return new Headers();
}

/**
 * Read the serialized body a Fetch call carries, whichever way it was encoded.
 *
 * `init.body` covers the SDK-shaped call. A single `Request` argument covers a
 * transport that normalizes calls itself; its body must be cloned so the caller's
 * Request stays undelivered and unread. Everything else has no body this
 * transform can read: a stream, a `Blob`, a `FormData`, or a GET.
 */
async function requestBodyText(input: RequestInfo | URL, init?: RequestInit): Promise<string | undefined> {
  if (typeof init?.body === 'string') return init.body;
  if (!(input instanceof Request) || input.body === null || input.bodyUsed) return undefined;
  return input.clone().text();
}

/**
 * Hand one dispatched response to the live response transform, contained.
 *
 * The transform may only replace the body it is given; status and headers stay
 * the transport's. A transform failure returns the untouched response, which is
 * still unread here because a replacement is built from its stream, so the
 * caller's read path is never left half-consumed.
 */
async function applyResponse(pending: Promise<Response>, state: ControllerState, url: URL): Promise<Response> {
  const response = await pending;
  const transform = state.response;
  if (transform === null) return response;
  try {
    return transform(response, { url }) ?? response;
  }
  catch {
    return response;
  }
}

function createWrapper(state: ControllerState, downstream: Fetch): Fetch {
  const wrapper: Fetch = async (input, init) => {
    // Cached SDK clients may still call this wrapper after the last release.
    if (!state.active) return downstream(input, init);
    let url: URL;
    let headers: Headers;
    let body: string | undefined;
    try {
      url = requestUrl(input);
      if (!isTrustedCopilotUrl(url) || !isCopilotRequestPath(url.pathname)) return downstream(input, init);
      headers = effectiveHeaders(input, init);
      if (state.identity !== null) rewriteCopilotRequestHeaders(url, headers, state.identity);
      if (state.transform !== null) {
        const original = await requestBodyText(input, init);
        if (original !== undefined && original.length > 0) {
          body = state.transform({ url, body: original });
          // A replaced body usually changes length, so its framing cannot be reused.
          if (body !== undefined) { headers.delete('content-length'); headers.delete('transfer-encoding'); }
        }
      }
    } catch {
      // Only pre-dispatch normalization failures are fail-open; the request is
      // delegated once and its eventual rejection is never caught or retried.
      return downstream(input, init);
    }
    if (body !== undefined && input instanceof Request && typeof init?.body !== 'string') {
      // The body lives on the Request, so only a new Request can carry the rewrite.
      return applyResponse(downstream(new Request(input, { ...init, headers, body })), state, url);
    }
    return applyResponse(
      downstream(input, body === undefined ? { ...init, headers } : { ...init, headers, body }),
      state,
      url,
    );
  };
  state.wrappers.add(wrapper);
  state.downstreams.set(wrapper, downstream);
  return wrapper;
}

function attach(state: ControllerState): void {
  const currentFetch = globalThis.fetch;
  if (state.wrappers.has(currentFetch)) {
    const downstream = state.downstreams.get(currentFetch);
    if (downstream === undefined) throw new Error('Copilot wire identity wrapper state is inconsistent');
    state.current = { wrapper: currentFetch, downstream };
    return;
  }
  const wrapper = createWrapper(state, currentFetch);
  state.current = { wrapper, downstream: currentFetch };
  globalThis.fetch = wrapper;
}

/**
 * Install a process-wide Copilot header interceptor.
 *
 * Each install owns an idempotent release handle. The first live install owns
 * the identity; later installs share it. The last release deactivates every
 * wrapper this controller created, so SDK clients that cached one pass through
 * untouched. A later install after an external fetch replacement re-wraps the
 * current fetch rather than reusing stale installation state.
 */
export function installCopilotIdentityHeaders(identity: CopilotWireIdentity = createCopilotWireIdentity()): () => void {
  return install({ identity });
}

/**
 * Install a process-wide Copilot request-body normalizer.
 *
 * It shares the header interceptor's controller, trust checks and release
 * discipline, so both halves are installed once and released independently. A
 * body is normalized only when the request is a trusted Copilot inference call,
 * and the body is read from either a string `init.body` or the `Request` the
 * caller passed; every other shape is delegated untouched. A rewrite of a
 * Request-carried body is dispatched as a new Request built from the caller's
 * one, so method, signal and unread caller state survive.
 */
export function installCopilotRequestTransform(transform: CopilotRequestTransform): () => void {
  return install({ transform });
}

/**
 * Install a process-wide Copilot response transform.
 *
 * It shares the same controller, trust checks and release discipline as the
 * header and body halves. Only a response the transport actually produced for a
 * trusted Copilot inference call reaches it; every other response is handed to
 * the caller untouched. Like the body transform, the latest live installer owns
 * the transform while at least one install is live.
 */
export function installCopilotResponseTransform(transform: CopilotResponseTransform): () => void {
  return install({ response: transform });
}

function install(options: {
  identity?: CopilotWireIdentity;
  transform?: CopilotRequestTransform;
  response?: CopilotResponseTransform;
}): () => void {
  if (typeof globalThis.fetch !== 'function') return () => {};
  if (controller === undefined) {
    controller = {
      active: true,
      identity: null,
      transform: null,
      response: null,
      installs: 0,
      transforms: 0,
      responses: 0,
      wrappers: new WeakSet(),
      downstreams: new WeakMap(),
    };
  }
  const state = controller;
  const ownsIdentity = options.identity !== undefined, ownsTransform = options.transform !== undefined;
  const ownsResponse = options.response !== undefined;
  // The first live identity install owns it; later concurrent installs share it.
  if (ownsIdentity && state.installs === 0) state.identity = options.identity!;
  // A body or response transform is per installer, and the latest live one wins.
  if (ownsTransform) state.transform = options.transform!;
  if (ownsResponse) state.response = options.response!;
  try {
    attach(state);
  } catch (error) {
    if (state.installs === 0 && state.transforms === 0 && state.responses === 0 && controller === state) controller = undefined;
    throw error;
  }
  if (ownsIdentity) state.installs += 1;
  if (ownsTransform) state.transforms += 1;
  if (ownsResponse) state.responses += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (ownsIdentity) { state.installs -= 1; if (state.installs === 0) state.identity = null; }
    if (ownsTransform) { state.transforms -= 1; if (state.transforms === 0) state.transform = null; }
    if (ownsResponse) { state.responses -= 1; if (state.responses === 0) state.response = null; }
    if (state.installs > 0 || state.transforms > 0 || state.responses > 0) return;
    state.active = false;
    if (state.current !== undefined && globalThis.fetch === state.current.wrapper) {
      globalThis.fetch = state.current.downstream;
    }
    if (controller === state) controller = undefined;
  };
}
