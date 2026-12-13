import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment';
import { isCredentialKeySegment } from '@deepseek-ai/dsh-credentials';
import { createCopilotAuthResolver } from './auth.js';
import { createConfig, type BetterCopilotConfig, type BetterCopilotConfigSchema, type ProviderProfile, type ProvidersValue } from './config.js';
import { DiscoveryError, syncCopilotCatalog } from './discovery.js';
import { createCopilotWireIdentity, installCopilotIdentityHeaders, installCopilotRequestTransform, installCopilotResponseTransform, wireIdentityMode, type CopilotRequestTransform, type CopilotResponseTransform } from './identity.js';
import { isChatCompletionsSurface } from './messages.js';
import { captureReasoningOpaque, type OpaqueSettings } from './opaque.js';
import { CopilotSearchProvider } from './provider.js';
import { TOOL_SCHEMA_SKIPPED } from './schema.js';
import type { BetterCopilotRuntime } from './runtime.js';
import type {
  CopilotAuthOptions,
  CredentialReader,
  DiscoveryOptions,
  OriginalAdapter,
  PluginConfig,
  PluginContext,
  SyncResult,
} from './catalog-types.js';
import type { CopilotSearchOptions, SearchContext, SearchRuntime } from './search-types.js';
import type { GuardSettings } from './guard-types.js';
import { installAutoReviewRouting } from './auto-review.js';
import { normalizeCopilotRequest } from './wire.js';
import { createCatalogController } from './catalog-controller.js';
import { createOpencodeCatalogController } from './opencode-controller.js';
import { openCatalogStore } from './catalog-store.js';
import { adapterContext, type StreamGuardOptions } from './catalog-adapter.js';
import type { CatalogCache, ModelCatalog } from './catalog-types.js';
import { OPENCODE_GO_PROVIDER } from './opencode.js';
import type { DomainFacility } from '@deepseek-ai/dsh-storage-domain';
import { DEFAULT_STREAM_IDLE_TIMEOUT_MS } from './stream-guard.js';

export const name = 'better-copilot';

/** Search and guard are optional capabilities; the adapter requires these two. */
export const inject = ['llm', 'credentials'];

/**
 * Dependencies for the merged plugin. The merged runtime already contains the
 * adapter, its catalog and its raw OAuth hooks, so the default factory is just
 * `createPlugin(await loadRuntime())`; tests inject narrower doubles.
 */
export interface BetterCopilotDependencies extends Omit<BetterCopilotRuntime, 'opencodeGoCatalog'> {
  /** Applied OpenCode Go chat catalog; narrow test doubles may omit it to disable that discovery. */
  opencodeGoCatalog?: ModelCatalog;
  fetcher?: typeof globalThis.fetch;
  timeoutMs?: number;
  now?: () => number;
  /** Test seam for the process-wide wire-identity installer. */
  installIdentity?: () => () => void;
  /** Search-owned view; defaults to the merged runtime. */
  searchRuntime?: SearchRuntime;
  /** Optional test/embedding persistence seam; the Host normally provides storageDomain. */
  cache?: CatalogCache;
  /**
   * Test seam: the mount refresh `apply()` starts but does not await. It
   * always resolves; a mount never fails for a discovery outcome.
   */
  onStartupRefresh?: (flight: Promise<void>) => void;
}

export interface BetterCopilotPlugin {
  readonly name: string;
  readonly Config: BetterCopilotConfigSchema;
  readonly inject: string[];
  /** Root convenience wrapper preserved from the predecessor catalog package. */
  sync(credentials?: CredentialReader, authOptions?: CopilotAuthOptions): Promise<SyncResult>;
  apply(ctx: PluginContext, config: BetterCopilotConfig): Promise<void>;
}

/** The minimum web seam this plugin uses; the host supplies the real service. */
interface WebSeam {
  registerSearchProvider(provider: unknown): unknown;
}
interface InjectContext {
  web: WebSeam;
}

/** An explicit API-key reference wins over the stored grant, as in pi-ai. */
type CredentialRef = Parameters<Parameters<OriginalAdapter['apply']>[0]['credentials']['resolve']>[0];

/** One settings snapshot per assembly: the guard never mixes configuration revisions. */
function guardSettings(config: BetterCopilotConfig['toolSchema']): GuardSettings {
  return { providers: config.providers.get(), families: config.families.get(), logFixes: config.logFixes.get() };
}

/** Read the empty-text repair flags once per request, never per message. */
function messageSettings(config: BetterCopilotConfig['messages']): { dropEmpty: boolean; logFixes: boolean } {
  return { dropEmpty: config.dropEmpty.get(), logFixes: config.logFixes.get() };
}

/** Read the opaque reasoning-state flags once per request or response. */
function opaqueSettings(config: BetterCopilotConfig['reasoningOpaque']): OpaqueSettings {
  return {
    enabled: config.enabled.get(),
    capture: config.capture.get(),
    maxOpaqueChars: config.maxOpaqueChars.get(),
    maxMarkers: config.maxMarkers.get(),
  };
}

/**
 * Read live stream-guard settings. An explicit timeout wins. Otherwise the
 * route's own stream idle timeout is the bound, so the guard is not stricter
 * than the adapter's existing watchdog unless the configuration asks for it.
 * @param config - the resolved plugin configuration.
 * @returns the guard policy consumed by the adapter decorator.
 */
export function createStreamGuardPolicy(config: BetterCopilotConfig): StreamGuardOptions {
  return {
    enabled: (provider) => config.streamGuard.enabled.get() && config.streamGuard.providers.get().includes(provider),
    timeoutMs: (provider) => {
      const configured = config.streamGuard.noProgressTimeoutMs.get();
      if (configured !== undefined) return configured;
      const route = config.providers.get()[provider]?.streamIdleTimeoutMs;
      return typeof route === 'number' && Number.isFinite(route) && route > 0
        ? route
        : DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    },
  };
}

/**
 * Keep the adapter's reactive protocol while adding the discovered endpoint.
 * Explicit user baseURL wins; other providers and settings are never overwritten.
 * Volatile references are frozen, so their protocol (including symbols) is copied
 * into a detached facade instead of violating frozen-property proxy rules.
 */
export function providersFacade(source: ProvidersValue, endpoint: string | undefined | (() => string | undefined), revision?: () => number): ProvidersValue {
  if (!endpoint && !revision) return source;
  let previous: Record<string, ProviderProfile> | undefined;
  let resolved: Record<string, ProviderProfile> | undefined;
  let lastRevision: number | undefined;
  let lastEndpoint: string | undefined;
  const get = () => {
    const raw = source.get();
    const currentRevision = revision?.();
    const currentEndpoint = typeof endpoint === 'function' ? endpoint() : endpoint;
    if (raw === previous && resolved !== undefined && currentRevision === lastRevision && currentEndpoint === lastEndpoint) return resolved;
    const profile = raw['github-copilot'];
    previous = raw; lastRevision = currentRevision; lastEndpoint = currentEndpoint;
    resolved = currentEndpoint && profile && (profile.baseURL === undefined || profile.baseURL === null)
      ? Object.freeze({ ...raw, 'github-copilot': Object.freeze({ ...profile, baseURL: currentEndpoint }) })
      : revision ? Object.freeze({ ...raw }) : raw;
    return resolved;
  };
  return Object.freeze({ ...source, get }) as ProvidersValue;
}

export function createPlugin(dependencies: BetterCopilotDependencies): BetterCopilotPlugin {
  const { original } = dependencies;
  if (typeof original?.apply !== 'function' || typeof original.name !== 'string' ||
      !isCredentialKeySegment(original.name) ||
      !original.Config || !Array.isArray(original.inject)) {
    throw new Error('Incompatible DSH/pi-ai runtime; see the supported versions in README');
  }
  const searchRuntime: SearchRuntime = dependencies.searchRuntime ?? dependencies;
  let accountEndpoint: string | undefined;
  const baselineCatalog = structuredClone(dependencies.catalog);
  const opencodeBaseline = dependencies.opencodeGoCatalog === undefined
    ? undefined : structuredClone(dependencies.opencodeGoCatalog);

  /** Explicit standalone discovery retains its predecessor semantics. */
  const sync = (credentials?: CredentialReader, authOptions?: CopilotAuthOptions): Promise<SyncResult> => {
    accountEndpoint = undefined;
    const options: DiscoveryOptions = {
      catalog: dependencies.catalog,
      oauth: dependencies.oauth,
      recordKey: dependencies.recordKeyFor('github-copilot'),
      ...(dependencies.fetcher === undefined ? {} : { fetcher: dependencies.fetcher }),
      ...(dependencies.timeoutMs === undefined ? {} : { timeoutMs: dependencies.timeoutMs }),
      ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
      ...authOptions,
      onEndpoint: (endpoint: string) => { accountEndpoint = endpoint; },
    };
    return syncCopilotCatalog(credentials, options);
  };

  const plugin: BetterCopilotPlugin = {
    name,
    Config: createConfig(original.Config),
    inject,
    sync,
    async apply(ctx, config) {
      // Logging is diagnostics only: a throwing exporter must never change behaviour.
      const log = (level: 'info' | 'warn', message: string, ...args: unknown[]): void => {
        try { ctx.logger?.[level]?.(message, ...args); } catch { /* diagnostics only */ }
      };
      const contain = (capability: string, description: string, execute: () => void): void => {
        try {
          execute();
        } catch {
          log('warn', 'better-copilot: %s registration failed; %s stays unavailable', capability, description);
        }
      };

      // 1. Wire identity: best effort, effect-scoped, never blocks the adapter.
      const mode = wireIdentityMode();
      if (mode !== 'off') {
        contain('wire identity', 'Copilot request identity', () => {
          const install = dependencies.installIdentity ?? (() => installCopilotIdentityHeaders(createCopilotWireIdentity(mode)));
          // Install inside the effect factory: an inactive context throws before
          // this runs, leaving no process-global wrapper behind.
          ctx.effect(() => install(), 'copilot: wire identity headers');
        });
      }

      // 2. Copilot tool defaults, empty-turn repair and the Gemini guard: one
      //    contained wire transform. The assembly waterfall no longer sees
      //    provider-owned declarations, and a content-less retry turn survives in
      //    the durable history, so both defects are rewritten in the serialized
      //    request at the boundary that measures them. It is installed even when
      //    wire identity is opted out, and it must stay the single body transform:
      //    a second installer would replace this one.
      contain('tool-schema guard', 'Gemini tool-schema normalization', () => {
        // Every stage shares one parse and at most one re-serialization. A stage
        // whose settings group cannot be read is disabled on its own, so an
        // unreadable group never takes the other stages down with it.
        const transform: CopilotRequestTransform = ({ url, body }) => {
          let toolSchema: GuardSettings | undefined;
          try {
            toolSchema = guardSettings(config.toolSchema);
          } catch {
            log('warn', 'better-copilot: skipped tool-schema normalization after an internal error');
          }
          let dropEmpty = false;
          let messageLogFixes = false;
          try {
            const messages = messageSettings(config.messages);
            dropEmpty = messages.dropEmpty;
            messageLogFixes = messages.logFixes;
          } catch {
            log('warn', 'better-copilot: skipped empty-message repair after an internal error');
          }
          let opaque: OpaqueSettings | undefined;
          let opaqueLogFixes = false;
          try {
            opaque = opaqueSettings(config.reasoningOpaque);
            opaqueLogFixes = config.reasoningOpaque.logFixes.get();
          } catch {
            log('warn', 'better-copilot: skipped reasoning-state replay after an internal error');
          }
          try {
            const result = normalizeCopilotRequest(url, body, {
              catalog: dependencies.catalog,
              toolSchema,
              dropEmptyMessages: dropEmpty,
              opaque,
            });
            if (toolSchema?.logFixes === true) {
              if (result.fixedTools.length > 0) log('info', 'better-copilot: added a properties bucket to %d tool schema(s) on the Copilot wire', result.fixedTools.length);
              if (result.skippedTools.length > 0) log('warn', 'better-copilot: %s left %d tool schema(s) unchanged: %s', TOOL_SCHEMA_SKIPPED, result.skippedTools.length, JSON.stringify(result.skippedTools));
            }
            if (messageLogFixes && result.droppedMessages > 0) {
              log('info', 'better-copilot: dropped %d empty-text message(s) from the Copilot wire', result.droppedMessages);
            }
            if (opaqueLogFixes && result.replayedOpaques > 0) {
              log('info', 'better-copilot: restored opaque reasoning state on %d assistant message(s)', result.replayedOpaques);
            }
            return result.body;
          } catch {
            // One contained failure leaves the request exactly as the adapter built it.
            log('warn', 'better-copilot: skipped one request after an internal error');
            return undefined;
          }
        };
        ctx.effect(() => installCopilotRequestTransform(transform), 'copilot: tool-schema wire normalization');
      });

      // 3. Reasoning-state capture: pi-ai 1.9 replays the provider-issued
      //    `reasoning_opaque` value natively, so this plugin's synthetic carrier
      //    is off by default (`reasoningOpaque.capture`). It stays available for
      //    hosts whose adapter drops the value: the carrier rides pi-ai's
      //    structured reasoning-details channel, which the harness persists in
      //    its replay envelope. The hook stays registered for the plugin's
      //    lifetime, so a live `capture` toggle takes effect without a restart.
      //    Capture is fail-open: anything that is not a Copilot event stream is
      //    returned exactly as the transport produced it. The wire layer still
      //    strips this plugin's own markers regardless of these settings.
      contain('reasoning opaque', 'Copilot reasoning-state capture', () => {
        const transform: CopilotResponseTransform = (response, { url }) => {
          if (!isChatCompletionsSurface(url) || !response.ok || response.body === null) return undefined;
          const contentType = response.headers.get('content-type') ?? '';
          if (!contentType.toLowerCase().includes('text/event-stream')) return undefined;
          let settings: OpaqueSettings;
          try {
            settings = opaqueSettings(config.reasoningOpaque);
          } catch {
            log('warn', 'better-copilot: skipped reasoning-state capture after an internal error');
            return undefined;
          }
          if (!settings.enabled || settings.capture === false) return undefined;
          return new Response(captureReasoningOpaque(response.body, settings), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        };
        ctx.effect(() => installCopilotResponseTransform(transform), 'copilot: reasoning opaque capture');
      });

      // 4. Search provider: mounts only when the web service exists.
      contain('search provider', 'Copilot web search', () => {
        (ctx as unknown as { inject(deps: string[], callback: (child: InjectContext) => void): unknown }).inject(['web'], (child) => {
          contain('search provider', 'Copilot web search', () => {
            const resolveAuth = createCopilotAuthResolver(ctx as unknown as SearchContext, searchRuntime);
            const fetcher = dependencies.fetcher;
            child.web.registerSearchProvider(new CopilotSearchProvider((): CopilotSearchOptions => {
              // Snapshot every setting once: a search cannot mix configuration revisions.
              const apiKeyEnv = config.search.apiKeyEnv.get();
              const baseURL = config.search.baseURL.get();
              const authOptions = {
                ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
                ...(baseURL === undefined ? {} : { baseURL }),
              };
              return {
                model: config.search.model.get(),
                maxTokens: config.search.maxTokens.get(),
                timeoutMs: config.search.timeoutMs.get(),
                maxResponseBytes: config.search.maxResponseBytes.get(),
                includeSources: config.search.includeSources.get(),
                searchMode: config.search.searchMode.get(),
                forceSearch: config.search.forceSearch.get(),
                resolveAuth: (signal: AbortSignal) => resolveAuth(authOptions, signal),
                ...(fetcher === undefined ? {} : { fetcher }),
              };
            }));
          });
        });
      });

      // 4. Builtin authorization reviewer routing, independently contained.
      contain('auto-review routing', 'builtin review model overrides', () => {
        installAutoReviewRouting(ctx, config.autoReview, dependencies.catalog);
      });

      // 5. Persistent account catalog, demand-driven refresh, then the adapter.
      // Storage is optional: failure degrades to account discovery and bundled defaults.
      const lifetime = new AbortController();
      ctx.effect(() => () => lifetime.abort(), 'copilot: catalog storage lifetime');
      let cache = dependencies.cache;
      let opening: Promise<CatalogCache | undefined> | undefined;
      const getCache = async (): Promise<CatalogCache | undefined> => {
        lifetime.signal.throwIfAborted();
        if (cache) return cache;
        if (opening) return opening;
        const storage = ctx.get('storageDomain') as DomainFacility | undefined;
        if (!storage) return undefined;
        opening = (async () => {
          try {
            const store = await openCatalogStore(storage, lifetime.signal);
            ctx.effect(() => () => store.close(), 'copilot: persistent catalog cache');
            cache = store;
            return store;
          } catch {
            log('warn', 'better-copilot: persistent catalog cache unavailable: CACHE_OPEN_FAILED');
            return undefined;
          }
        })();
        return opening;
      };
      // Lazy access also supports enabling persistence on a later volatile update.
      const persistentCache: CatalogCache = {
        async read(scope, signal) { return (await getCache())?.read(scope, signal); },
        async write(scope, entry, signal) { await (await getCache())?.write(scope, entry, signal); },
      };
      // Opening the store is not a mount prerequisite: every read goes through
      // `persistentCache`, which awaits the same open promise, so warming it
      // here can stay off the registration path.
      if (config.catalog.cache.get()) void getCache().catch(() => { /* aborted or unavailable: reads degrade */ });
      const credentials = ctx.get('credentials') as CredentialReader | undefined;
      const resolver = credentials as unknown as {
        resolve(reference: CredentialRef): Promise<{ value?: string } | undefined>;
      } | undefined;
      const readReference = async (value: string) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new DiscoveryError('INVALID_AUTH', 'Invalid credential reference');
        return (await resolver?.resolve(value as CredentialRef))?.value;
      };
      const authOptions = (): CopilotAuthOptions => {
        const profile = config.providers.get()['github-copilot'];
        const ref = profile?.apiKeyEnv;
        return {
          ...(typeof profile?.baseURL === 'string' ? { baseUrl: profile.baseURL } : {}),
          ...(typeof ref === 'string' ? { resolveApiKey: () => readReference(ref) } : {}),
          resolveAmbientApiKey: async () => (await readReference('COPILOT_GITHUB_TOKEN'))
            ?? launchEnvironmentOf(ctx as never).get('COPILOT_GITHUB_TOKEN')?.value,
        };
      };
      let revision = 0;
      const notifyModels = (provider: string): void => {
        revision++;
        // Notify model pickers without mutating stored provider settings.
        try { ctx.emit('llm/models-updated', provider); } catch { /* diagnostics/UI only */ }
      };
      const controller = createCatalogController({
        catalog: dependencies.catalog, baseline: baselineCatalog, credentials,
        oauth: dependencies.oauth, recordKey: dependencies.recordKeyFor('github-copilot'),
        authOptions, cache: () => config.catalog.cache.get() ? persistentCache : undefined,
        refreshIntervalMs: () => config.catalog.refreshIntervalMs.get(),
        ...(dependencies.fetcher === undefined ? {} : { fetcher: dependencies.fetcher }),
        ...(dependencies.timeoutMs === undefined ? {} : { timeoutMs: dependencies.timeoutMs }),
        ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
        changed(endpoint) { accountEndpoint = endpoint; notifyModels('github-copilot'); },
        diagnostic(code) { log('warn', 'Copilot catalog refresh: %s', code); },
      });
      ctx.effect(() => () => controller.dispose(), 'copilot: catalog refresh lifecycle');
      ctx.on('credentials/record-updated', (key) => {
        if (key === dependencies.recordKeyFor('github-copilot') && !config.providers.get()['github-copilot']?.apiKeyEnv) controller.invalidate();
      });
      ctx.on('credentials/reference-updated', (ref) => {
        if (ref === config.providers.get()['github-copilot']?.apiKeyEnv || ref === 'COPILOT_GITHUB_TOKEN') controller.invalidate();
      });

      // OpenCode Go uses the same demand-driven policy for its public catalog. Its
      // selection replaces the installed pi-ai list, so newly released models
      // appear without a pi-ai bump and withdrawn ones stop being selectable.
      const catalogProviders = (): readonly string[] => config.catalog.providers.get();
      const opencodeRoute = () => config.providers.get()[OPENCODE_GO_PROVIDER];
      const opencodeEnabled = (): boolean => catalogProviders().includes(OPENCODE_GO_PROVIDER);
      const opencodeActive = (): boolean => opencodeBaseline !== undefined && opencodeEnabled() && opencodeRoute() !== undefined;
      const opencodeBaseUrl = (): string | undefined => {
        const baseURL = opencodeRoute()?.baseURL;
        return typeof baseURL === 'string' && baseURL ? baseURL : undefined;
      };
      const opencodeController = opencodeBaseline === undefined || dependencies.opencodeGoCatalog === undefined
        ? undefined
        : createOpencodeCatalogController({
          catalog: dependencies.opencodeGoCatalog, baseline: opencodeBaseline,
          cache: () => config.catalog.cache.get() ? persistentCache : undefined,
          refreshIntervalMs: () => config.catalog.refreshIntervalMs.get(),
          active: opencodeActive, baseUrl: opencodeBaseUrl,
          ...(dependencies.fetcher === undefined ? {} : { fetcher: dependencies.fetcher }),
          ...(dependencies.timeoutMs === undefined ? {} : { timeoutMs: dependencies.timeoutMs }),
          ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
          changed() { notifyModels(OPENCODE_GO_PROVIDER); },
          diagnostic(code) { log('warn', 'OpenCode Go catalog refresh: %s', code); },
        });
      if (opencodeController) ctx.effect(() => () => opencodeController.dispose(), 'opencode: catalog refresh lifecycle');
      for (const provider of catalogProviders()) {
        if (provider !== OPENCODE_GO_PROVIDER && provider !== 'github-copilot') {
          log('warn', 'better-copilot: unsupported catalog provider "%s" ignored', provider);
        }
      }

      let previousProfile = config.providers.get()['github-copilot'];
      let previousOpencode = { profile: opencodeRoute(), enabled: opencodeEnabled() };
      // The loader owns this event; it is not a runtime dependency of this Host-only wrapper.
      (ctx as unknown as { on(event: 'loader/volatile-update', listener: () => void): unknown }).on('loader/volatile-update', () => {
        const profile = config.providers.get()['github-copilot'];
        if (profile !== previousProfile) { previousProfile = profile; controller.invalidate(); }
        const opencodeProfile = opencodeRoute();
        const enabled = opencodeEnabled();
        if (opencodeProfile !== previousOpencode.profile || enabled !== previousOpencode.enabled) {
          previousOpencode = { profile: opencodeProfile, enabled };
          opencodeController?.invalidate();
        }
      });

      const ensureCatalog = async (provider: string, model: string | undefined, signal?: AbortSignal): Promise<void> => {
        if (provider === 'github-copilot') { await controller.ensure(model, signal); return; }
        if (provider === OPENCODE_GO_PROVIDER) await opencodeController?.ensure(model, signal);
      };

      // Register the adapter before starting the catalogs. This call is what
      // puts the routes on `ctx.llm`, so awaiting discovery first kept every
      // route unregistered for as long as the network took — long enough for an
      // automation bridge that starts serving as soon as its own services
      // exist (ACP) to fail `session/new` with NO_ADAPTER. From here discovery
      // can only change what each route lists, never whether it exists: a
      // request that races the flight joins that same bounded flight in the
      // decorated adapter, and each publication bumps `revision`, which rebuilds
      // the adapter's profile snapshot from the now-live catalog. Each
      // controller keeps its own last-known selection when its refresh fails.
      const applied = original.apply(adapterContext(ctx, ensureCatalog, createStreamGuardPolicy(config)), {
        providers: providersFacade(config.providers, () => accountEndpoint, () => revision),
      } as unknown as PluginConfig);
      // Registration is what unblocks callers, so the refresh is background
      // work from here: an outcome, including an abort during unload, never
      // fails a mount that already succeeded.
      const startupRefresh = Promise.all([
        controller.refresh(),
        opencodeController === undefined ? Promise.resolve(undefined) : opencodeController.refresh(),
      ]).then(([result, opencodeResult]) => {
        if (result?.status === 'synced') {
          log('info', 'Copilot catalog synced: %d enabled models; unsupported new IDs: %s', result.count, JSON.stringify(result.unsupported));
        }
        if (opencodeResult?.status === 'synced') {
          log('info', 'OpenCode Go catalog synced: %d chat models; unsupported IDs: %s', opencodeResult.count, JSON.stringify(opencodeResult.unsupported));
        }
        if (accountEndpoint) log('info', 'Copilot runtime endpoint: %s', accountEndpoint);
      }).then(() => undefined, () => undefined);
      dependencies.onStartupRefresh?.(startupRefresh);
      return applied;
    },
  };
  return plugin;
}
