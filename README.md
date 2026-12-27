# DSH plugins

A **pnpm monorepo with two independently installable DeepSeek Harness plugins**.
All maintained code—including Host implementations, the Web Client, tests and
repository tooling—uses strict TypeScript. Published Host modules are ESM with
declarations; the worktree Web Client is compiled to a persistent browser factory. The worktree plugin is packaged as
`@1yefuwang1/dsh-worktrees@0.2.28`; npm availability follows maintainer approval
of the staged release.

| Package | Purpose | DSH behavior |
| --- | --- | --- |
| [dsh-better-copilot](<packages/better-copilot/README.md>) | One Copilot and OpenCode Go plugin: model discovery, live OpenCode Go catalogs, wire identity, native web search, Gemini guard, opaque reasoning-state replay, builtin review overrides and a bounded stream-progress retry guard | Replaces the standard pi-ai adapter (one row, one config: `providers`, `catalog`, `search`, `toolSchema`, `messages`, `reasoningOpaque`, `autoReview`, `streamGuard`), registers `github-copilot-search`, refreshes the configured `opencode-go` route from its public listing, normalizes wire compatibility, selects the builtin reviewer model/effort and bounds an attempt that emits only empty control events |
| [@1yefuwang1/dsh-worktrees](<packages/worktrees/README.md>) | Multi-folder projects with Local/worktree threads | Adds metadata-only project grouping, main-folder defaults/reminders, native first-Send worktree setup and branch naming, configurable inactivity cleanup, explicit branch-choice Local recovery with staged input and exact-ID reuse, and guarded handoff; no core or LLM adapter changes |

The repository root is **private development tooling**, not a DSH plugin. Install
or link a leaf package, not the root Git URL. `dsh-better-copilot` consolidates the
earlier `dsh-copilot-catalog`, `dsh-copilot-search` and `dsh-copilot-tool-schema`
packages; those npm versions remain published but are no longer built here. See the
[package README](<packages/better-copilot/README.md#migration-from-the-three-predecessor-packages>)
for the exact migration table.

## Compatibility

| Scope | Runtime baseline |
| --- | --- |
| Better Copilot `0.5.18` | Exact DSH and DSH peers `0.4.0-rc.1`; `@earendil-works/pi-ai` peer `^1.11.0`, tested baseline `1.11.0`; Cordis `~4.3.0`; Schemastery `~3.21.0`; Zod `4.6.6`; Node.js `^24.22.3 \|\| >=26.13.1` |
| Better Copilot `0.5.17` (historical, previous release) | Exact DSH and DSH peers `0.3.0-rc.5`; `@earendil-works/pi-ai` peer `^1.9.0`, tested baseline `1.9.0`; Cordis `~4.2.0`; Schemastery `~3.20.0`; Zod `4.6.6`; Node.js `^24.22.3 \|\| >=26.13.1` |
| Better Copilot `0.5.16` (historical) | Exact DSH and DSH peers `0.3.0-rc.4`; `@earendil-works/pi-ai` peer `^1.9.0`, tested baseline `1.9.0`; Cordis `~4.2.0`; Schemastery `~3.20.0`; Zod `4.6.6`; Node.js `^24.22.3 \|\| >=26.13.1` |
| Better Copilot `0.5.15` (historical) | Exact DSH and DSH peers `0.3.0-rc.3`; `@earendil-works/pi-ai` peer `^1.9.0`, tested baseline `1.9.0`; Cordis `~4.2.0`; Schemastery `~3.20.0`; Zod `4.6.6`; Node.js `^24.22.3 \|\| >=26.13.1` |
| Better Copilot `0.5.14` (historical) | Exact DSH and DSH peers `0.3.0-rc.2`; `@earendil-works/pi-ai` peer `^1.9.0`, tested baseline `1.9.0`; Cordis `~4.2.0`; Schemastery `~3.20.0`; Zod `4.6.6`; Node.js `^24.22.3 \|\| >=26.13.1` |
| Better Copilot `0.5.13` (historical) | Exact DSH and DSH peers `0.3.0-rc.1`; `@earendil-works/pi-ai` peer `^1.9.0`, tested baseline `1.9.0`; Cordis `~4.2.0`; Schemastery `~3.20.0`; Zod `4.6.6`; Node.js `^24.22.3 \|\| >=26.13.1` |
| Better Copilot `0.5.12` (historical) | Exact DSH and DSH peers `0.2.2-rc.5`; `@earendil-works/pi-ai` peer `^1.3.0`, tested baseline `1.3.0`; Zod `4.6.6`; Node.js `>=24.9.0` |
| Worktrees and root development SDK | DSH and DSH peers `0.2.2-rc.1`; Node.js `>=24.9.0`; unchanged by the Better Copilot migration |

These are separate runtime baselines, not a claim that the packages support the
same host. Use each leaf's declared host version; do not use compatibility
exemptions to load a mismatched plugin. Better Copilot's leaf checks run against
its `0.4.0-rc.1` peers even though shared root development SDK pins remain
`0.2.2-rc.1`.

- Better Copilot `0.5.18` requires Node.js `^24.22.3 || >=26.13.1`; the root
  development SDK and Worktrees keep the Node.js `>=24.9.0` floor.
- Development package manager: **pnpm `11.7.0`**, pinned in the root manifest.

The Copilot plugin resolves the same public pi-ai runtime the DSH adapter uses,
including nested pnpm layouts. The worktree plugin uses local Git and needs no
Copilot account or pi-ai runtime. None vendors DSH/pi-ai or modifies signed
applications. These are experimental third-party integrations, not affiliated
with GitHub, DeepSeek or the pi-ai maintainers.

## Install in DSH

Use DSH's Plugins page or CLI for the intended profile:

```sh
# Install the registry release (npm availability follows maintainer 2FA approval):
dsh plugin --profile <profile> add dsh-better-copilot
```

`0.5.18` targets exact DSH `0.4.0-rc.1` and is published through the
package-specific staged release workflow; npm availability requires maintainer
2FA approval. `0.5.17` remains the release for exact DSH `0.3.0-rc.5` hosts and
is the older published npm version; `0.5.16` remains for exact DSH `0.3.0-rc.4`,
`0.5.15` for exact DSH `0.3.0-rc.3`, `0.5.14` for exact DSH `0.3.0-rc.2`,
`0.5.13` for exact DSH `0.3.0-rc.1` and `0.5.12` for exact DSH `0.2.2-rc.5`.
Until the registry version is approved,
install the packed tarball or link the workspace leaf (see [Develop](#develop)). `dsh-better-copilot` is
one plugin with one configuration object, and its `providers` map uses the pi-ai
adapter's own schema. Search reuses `llm-pi-ai/github-copilot`. Sign in through
DSH's normal Copilot flow. Worktrees is
independent; for its unpublished version, follow the [local leaf/tarball instructions](<packages/worktrees/README.md#install-from-this-repository>)
instead of assuming a registry release exists.

**Review each bundle before enabling it:**

- `dsh-better-copilot` replaces `llm-pi-ai`. Copy additional provider configuration
  into the replacement; do not enable two adapters for the same route.
- It also installs a refcounted Copilot `fetch` header interceptor while mounted.
  Set `DSH_COPILOT_WIRE_IDENTITY=basic` to avoid local VS Code IDs or `0` to disable
  it; the [package README](<packages/better-copilot/README.md>) documents the
  residual-fingerprint and account-policy limits.
- It explicitly selects `github-copilot-search`, keeping the shipped HTTP fetch
  provider. Preserve custom fetch selection in a higher-priority override.
- It uses DSH's ordinary `web_search` tool independently of the conversation model.
  DSH `0.4.0-rc.1` provides a native search-provider picker and provider directory;
  use that native UI rather than expecting a plugin-specific chooser. The bundle patch
  still pins `github-copilot-search` explicitly because the base profile otherwise
  prefers a route-specific DeepSeek provider while none is configured.
- pi-ai `1.10.0` and `1.11.0` remove 96 chat model entries (39 + 57),
  including 6 `github-copilot` ids (`claude-fable-5`, `gemini-3.8-flash`,
  `gemini-4-argon`, `kimi-k3`, `grok-4.6`, `mai-code-1.1-flash`) and
  `opencode-go` `muse-ember-1.1-free`/`muse-spark-1.2-contributor`/
  `muse-spark-1.3-contributor`; they lower some limits and capacities and drop
  reasoning levels on several models, including `opencode-go` `step-5` losing
  `off` and `minimal`. Replacement in Models settings, `modelOverrides` or
  `models` lists is manual; there is no shim. The earlier `1.9.0` jump removed
  about 330 other ids.
- A missing web service, a throwing guard registration, a throwing search
  registration and a throwing identity installer each degrade only that capability;
  the adapter still mounts. The guard is a wire-body transform, so a throwing
  guard preserves any temperature fix instead of failing the call.
- Copilot keeps its last successful account model list in DSH's optional
  `dsh_better_copilot_catalog` storage domain, without credentials. Matching cache
  metadata survives restart/network failure for up to 7 days; model use refreshes
  after 15 minutes and missing models trigger one bounded, deduplicated refresh.
  The active adapter registry updates without resetting already-prepared calls.
  `catalog.cache` and `catalog.refreshIntervalMs` configure this behavior.
- The configured `opencode-go` route keeps its chat catalog in sync with
  OpenCode's public `/models` listing under the same policy: the persisted
  selection precedes the live request, the live list replaces the installed one,
  and failure keeps the last successful selection. New ids such as
  `kimi-k3.1-pro` become selectable without a pi-ai upgrade; known ids keep their
  installed descriptor. `catalog.providers` selects non-Copilot routes (default
  `['opencode-go']`); the public listing is fetched without a credential.
- Builtin Auto review uses `autoReview.model` and `autoReview.reasoningEffort`
  overrides. Without a model override, Copilot reviews use `gpt-6.1-terra`, while
  DeepSeek Flash stays on Flash; omitted effort uses the review model's adapter
  default. This does not enable Auto review or alter its authorization policy.
- Loader patches replace a row's `config` wholesale: restate `providers` and all
  non-default `catalog`, `search`, `toolSchema`, `messages`, `reasoningOpaque` and `streamGuard` settings
  together.
- Restart the DSH host after host-plugin installation/removal. Search-provider
  selection applies to the next operation. Better Copilot retains its existing
  read-only subagent badge; this migration adds no custom UI or metadata feature.
- Worktrees defaults to the current local branch without a remote fetch, or lets
  you select a freshly fetched remote branch on first native Send. Its themed
  branch picker searches loaded lists without network requests. It creates a
  random checkout and applies a
  fast-model branch name with visible progress, then sends the normal prompt.
  Mode selection performs no setup; the checkout directory stays fixed. Cross-root Git mutations
  require the actual caller's existing Full access. Handoff is guarded but not
  globally atomic; external writers must stop.
  Archive itself retains files/history; enabled inactivity cleanup can later reclaim
  a checkout regardless of archive status. Cleanup defaults to 10 days without user
  messages, discards unsaved files, retains Git branches/history, and defers every
  loaded runtime or known active/protected checkout. Reopening asks for a Local
  branch and shows a persistent warning. Recovery stages the real target under the
  factory's existing initialization claim; held jobs/terminals and fresh Local owners
  are checked at managed process-spawn boundaries. Validated/flushed history and a
  ready journal commit the exact continuation independently of later live publication.
  **Continue/Open Local** are explicit actions: recovery metadata never navigates
  automatically or overrides a newer native selection. Unsupported repositories fail explicitly.

Package READMEs describe settings, account precedence and non-destructive recovery.
Development checks do not enable plugins in an active profile or use real credentials.

## Develop

From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --config.ignore-scripts=true run build
pnpm --config.ignore-scripts=true run verify
```

Install with dependency lifecycle scripts off; builds are explicit. Carry the
explicit `--config.ignore-scripts=true` on run/pack commands when manifests changed:
pnpm 11 can install automatically before a run, and an environment-only flag may
not suppress leaf prepare scripts. Explicitly requested build/test scripts still run.
Commit the pnpm lockfile only. Do not add npm lockfiles or install from a leaf directory.

Target one package:

```sh
pnpm --filter dsh-better-copilot run test
pnpm --filter dsh-better-copilot run test:integration
pnpm --filter @1yefuwang1/dsh-worktrees run test
pnpm --filter @1yefuwang1/dsh-worktrees run test:integration
```

Local linking, **only if you choose to alter a DSH profile**:

```sh
dsh plugin --profile <profile> add -w packages/better-copilot
dsh plugin --profile <profile> add -w packages/worktrees
```

Build a standalone installable tarball:

```sh
pnpm --filter dsh-better-copilot run build
pnpm --dir packages/better-copilot pack --pack-destination ../../artifacts --config.ignore-scripts=true
```

## Verification

`pnpm run verify` checks:

1. Git-candidate credentials; suspected values are never printed.
2. Strict types for implementations, Web Client, tests and tooling; portable source and standalone manifests.
3. Monorepo/release targeting and path isolation.
4. All packages' synthetic unit/protocol tests.
5. Real DSH/pi-ai peer integration with mocked requests and temporary local-Git fixtures.
6. Consumers of each package's public root/subpath declarations.
7. Exact pnpm publication allowlists and every exported file target.

There are **no live Copilot requests or sign-in flows** in the suite. Search tests
validate construction/parsing, not live model/account acceptance. Worktree checks
include Client protocols and real React interaction fixtures, production Local
owner/resource guards, temporary Git repositories, and the pinned AgentLoop/native
Session controller with goals/presets/policies and JSONL persistence. They exercise
staged create/resume, queued input, native permissions, publication-failure retries
and shutdown without reclaiming any user checkout. These fixtures are not a live GUI
probe: installed slot registration, interaction and light/dark appearance require
separate browser verification.

## Native-search prerequisites

Search requests `tools: [{type: 'web_search'}]` through Copilot `/responses`.
Select an account-enabled model with native-search support: endpoint advertisement
alone is insufficient. Check the model-native search setting and organization policy.

The configurable default auxiliary model is `gpt-6.1-sol`, not an allowlist or an
entitlement guarantee. Optional source/access/tool-choice fields can be disabled
when unsupported. Rejections fail explicitly, without generated-link scraping,
another-vendor fallback or duplicate paid inference retry. Each query consumes
auxiliary Copilot usage; a returned-source cap does not cap backend searches/costs.

## Layout

```text
packages/
  better-copilot/   dsh-better-copilot: Copilot discovery, identity, search and guard
  worktrees/        @1yefuwang1/dsh-worktrees: Host, Client, Git, tests and docs
scripts/            validation, credential audit and release targeting
pnpm-workspace.yaml the two plugin workspaces
pnpm-lock.yaml      reproducible root and leaf dependency graph
```

Packages have independent versions, manifests, exports, output and publication
allowlists. None depends on a private workspace package or needs another plugin
installed. Shared development tooling stays at the private root.

## Releases

A release selects **one package**, never the root or multiple packages at once:

- `dsh-better-copilot-vX.Y.Z`
- `@1yefuwang1/dsh-worktrees-vX.Y.Z`

The tag must match its leaf version and repository identity. `dsh-better-copilot` is
`0.5.18`, prepared for exact DSH `0.4.0-rc.1`, Cordis `~4.3.0`, Schemastery
`~3.21.0`, pi-ai peer `^1.11.0` (tested baseline `1.11.0`), Zod `4.6.6` and Node.js
`^24.22.3 || >=26.13.1`. `0.5.18` is published for exact DSH `0.4.0-rc.1` hosts
through the package-specific staged release workflow; npm availability requires
maintainer 2FA approval. `0.5.17` is the previous release for exact DSH
`0.3.0-rc.5` hosts and is the older published npm version; `0.5.16` remains
for exact DSH `0.3.0-rc.4`; `0.5.15` for `0.3.0-rc.3`; `0.5.14` for
`0.3.0-rc.2`; `0.5.13` for `0.3.0-rc.1`; and `0.5.12` remains the published
release for exact DSH `0.2.2-rc.5` hosts through the same workflow.

`0.5.18` is a version-baseline and dependency retarget of `0.5.17`: it moves to
Cordis `~4.3.0`, Schemastery `~3.21.0` and pi-ai `1.11.0`, and adds no plugin
behaviour, API, configuration, credential-key or catalog-cache-format change.
Existing configuration and persisted state written by `0.5.17` are preserved,
with no migration. The plugin uses none of the changed Cordis 4.3 listener,
association-key or timer surfaces. pi-ai `1.10.0` and `1.11.0` remove 96 chat
model entries (39 + 57), including six Copilot ids; they lower some limits and
capacities and drop reasoning levels on several models, including
`opencode-go` `step-5` losing `off` and `minimal`. Replace removed ids
manually, with no shim. DSH `0.4.0-rc.1` also adds native
`auxiliary-model-auto-review`; set `autoReview.enabled: false` to defer to it.

`0.5.17` was a version-baseline retarget of `0.5.16`: it kept the Cordis
`~4.2.0`, Schemastery `~3.20.0` and pi-ai `1.9.0` stack, and added no plugin
behaviour, API, configuration, credential-key or catalog-cache-format change.
The upstream `0.3.0-rc.5` changes — the pwsh tool accepting an omitted
`description` at execution time while the model schema still requires it, and
keeping a foreground shell command moved to a background job generic instead of
reporting it as done — were not Better Copilot surfaces and needed no plugin
migration.

`0.5.16` was a version-baseline retarget of `0.5.15`: it kept the Cordis
`~4.2.0`, Schemastery `~3.20.0` and pi-ai `1.9.0` stack, and added no plugin
behaviour, API, configuration, credential-key or catalog-cache-format change.
Existing configuration and persisted state written by `0.5.15` were preserved,
with no migration. The upstream `0.3.0-rc.4` change — the Bash tool accepted an
omitted `description` at execution time while the model schema still required
it — was not a Better Copilot surface and needed no plugin migration.

`0.5.15` targets exact DSH `0.3.0-rc.3` while keeping the `0.5.14` stack: Cordis
`~4.2.0`, Schemastery `~3.20.0` and pi-ai `1.9.0`, with no configuration,
credential-key or catalog-cache-format change. Existing configuration and
persisted state written by `0.5.14` are preserved, with no migration. Its
behavior change is in OpenCode Go discovery: known model ids now take the
listing's latest display name (such as "DeepSeek V4.1 Flash 1214" for
`deepseek-v4.1-flash`) while retaining the installed descriptor's wire
compatibility. `0.5.14` was a version-baseline retarget of `0.5.13`. The
upstream `0.3.0-rc.3` changes — Chat preset tools and working-directory context,
Computer Use defaults and skill precedence, and user-question flows — are not
Better Copilot surfaces and need no plugin migration.

`0.5.13` derives the `llm-pi-ai/<provider>` credential record keys through
`credentialKey`, because `@deepseek-ai/dsh-llm-pi-ai` no longer exports
`recordKeyFor`; stored records and the cache format are unchanged. It retires
the plugin's synthetic `reasoning_opaque` capture by default
(`reasoningOpaque.capture: false`) because pi-ai `1.9.0` captures and replays
the value natively. `reasoningOpaque.enabled`
remains the master switch for the plugin's own carrier, and `capture: true`
re-enables it. The replay stage always strips this plugin's
`dsh-copilot/opaque/v1` markers from eligible Copilot requests, even when the
carrier is disabled, so `0.5.12` sessions never send the invented entry to
Copilot; marker-free bodies stay byte-identical. Native replay is upstream pi-ai
behavior this plugin does not disable. Existing configuration needs no migration
beyond the optional `reasoningOpaque.capture`, and the pi-ai model-catalog
removals are a manual migration with no shim.

History: `0.5.12` registers the `github-copilot` and `opencode-go` routes as
part of the mount and runs the startup catalog refresh afterwards. The mount
previously awaited discovery before registering anything, so every route was
unregistered for the refresh's duration and an ACP client's immediate
`session/new` could fail with `no adapter registered for provider
"opencode-go"`. `0.5.11` withdraws the
text-only recovery that `0.5.10` added: in a live
reproduction the retry stalled exactly like the original attempt and only
doubled the time each stall cost, because the provider is not dropping a tool
call — `gemini-4-neon` buffers the whole tool call with no chunks while
generating it, and past ~200k tokens Copilot drops the turn upstream (the
official Copilot Chat extension reports the same). `0.5.11` also raises the
opaque reasoning value bound to 32,768 characters, since real values reach 7,996
already at 1,233 output tokens and the old 8,192 limit silently dropped the
larger ones. The preferred stream-guard setting is now the adapter's own
five-minute idle bound: a large buffered tool call is legitimately silent for
more than two minutes, so a shorter timeout kills work that would have finished.

History: `0.5.9` captures the provider-issued `reasoning_opaque` value that
Copilot's Gemini routes stream and restores it on the same assistant message in
later requests. In that release the adapter could not carry it — pi-ai read
`reasoning`, `reasoning_content` and `reasoning_text` only — so the wire layer
carried it through pi-ai's own `reasoning_details` replay channel: capture
appends a `reasoning.encrypted` entry to the response delta, the harness
persists it in its replay envelope, and the single-parse stage moves it back to
the top-level `reasoning_opaque` field. Both halves are fail-open and
byte-identical when the field is absent, the response is not a Copilot event
stream, or the plugin's own carrier is disabled. A live account-level round trip
through the then-pinned pi-ai baseline confirmed the capture and that Copilot
accepts the restored field; no live GUI testing is claimed. Synthetic unit and
integration tests cover the stream rewrite, the replay stage, the installed
response hook and the full pi-ai round trip. It retains persistent
account-scoped Copilot catalogs, live registry refresh, native Responses search,
wire identity, Gemini schema guarding, temperature normalization, builtin Auto
review overrides and the read-only subagent route badge. Existing configuration,
cache domain/version and credential keys are unchanged; persisted caches need no
migration. It consolidates catalog
`0.2.9`, search `0.1.5` and tool schema `0.1.3`; those three npm versions remain
published but are no longer built here. Published versions cannot be republished.
Worktrees is
`@1yefuwang1/dsh-worktrees@0.2.28`, which hides the starting-branch picker while a
thread is Local: a Local send runs in the current checkout and never chooses,
switches or creates a branch, so Local mode shows that checkout's current branch
read-only while New worktree keeps the picker. It retains `release`: a managed
worktree can give a taken branch back to its own branch, or detach at the same
commit, so the original Local checkout can switch to that branch again; the
recovery chooser can take the same branch over only after an explicit `takeover`
confirmation. It also retains DSH
`0.2.2-rc.1` compatibility, exact-session discovery/non-creating Open, and
thread-switch-safe first Send with source-keyed recovery and prepared-target
revalidation, factory staging, held-target resource checks, Local runtime
admission/spawn guards, navigation fixes, ready Local recovery commits, guarded
handoff, multi-folder projects and cleanup semantics. This release uses staged npm publishing; npm availability
requires maintainer review/2FA approval. The unrelated unscoped worktrees npm name
is not an alias for this plugin.

The [release workflow](.github/workflows/publish.yml) installs/verifies with pnpm,
then uses native `pnpm stage publish` to stage **only the selected leaf** through
npm Trusted Publisher/OIDC. The exact package/version/repository release gate
protects the immutable tag checkout; detached-tag staging skips the ordinary
publish-branch checks. A maintainer reviews and approves each staged version with
2FA; the workflow does not directly publish and stores no registry token.

Before a package's first release, configure its Trusted Publisher for this
repository, `publish.yml` and the `npm` environment. Forks must update each leaf's
repository URL/directory and the root URL before publishing.
See [contributing](CONTRIBUTING.md), [security](SECURITY.md) and
[package changelogs](CHANGELOG.md).

## License

[MIT](LICENSE). Dependencies retain their own licenses and are not redistributed
in any plugin tarball.
