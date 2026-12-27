# Security

These host-side plugins run inside DSH with the host user's permissions. Review
each package's source and bundle patch before installation.

- **Catalog:** reads the original provider grant, refreshes only in memory for
  discovery, and updates the shared in-memory model catalog. It does not write
  credential records or change account model policy.
- **Search:** resolves the same scoped Copilot credential per operation through
  public pi-ai APIs. Normal OAuth refresh may persist an existing grant through
  DSH's serialized cross-process lock. Search cannot create/delete records or
  replace API keys; it does not introduce another sign-in flow.
- **Worktrees:** project changes edit only logical metadata. Git worktree setup and
  handoff retain actual-caller permissions and cancellation guards; handoff requires
  idle sessions and stopped external writers. Project removal never deletes source
  directories, sessions or managed checkouts. The Web composer adapter is pinned to
  the supported runtime and fails closed when its private interface changes.
- Both Copilot plugins refuse credential redirects and untrusted direct Copilot origins. Neither
  modifies signed app files or an active profile during automated development.
- Search results and source metadata are external, untrusted content. No generated
  prose URL is accepted as evidence that native search ran.

The search auth bridge checks cancellation before queued mutations, at lock entry,
and after refresh before handing a replacement to storage. DSH's lock wait is not
itself cancellable. Once the mutation callback hands a refreshed grant back to
storage, cancellation cannot guarantee that a subsequent commit is prevented or
rolled back, even if the atomic filesystem write has not started yet.

Search uses a dedicated bounded refresh transport under the public authentication
collection's unchanged lock. The exchange domain comes only from the existing,
host-authorized grant's GitHub/Enterprise metadata; token-response metadata cannot
change it. Newly returned Copilot origins are validated before catalog dispatch
or credential handoff, and exchange/catalog/search redirects are refused. No host
global-fetch mutation or private OAuth module is used. Tests cover malicious
response-derived origins, redirects, late refresh, queued cancellation, concurrent
refresh and logout/account-rotation races. Public helper callbacks and existing
owner-grant metadata are trusted host capabilities, not a plugin sandbox.

Never post OAuth tokens, credential records, raw API responses or profile secrets
in public issues. Report suspected token exposure, endpoint trust failures or
unintended credential writes privately to [the maintainer](https://github.com/1yefuwang1).
Use [GitHub's private vulnerability reporting](https://github.com/1yefuwang1/dsh-copilot-catalog/security/advisories/new)
if enabled; do not open a public issue containing sensitive details.

Better Copilot `0.5.18` targets exact DSH/DSH peers `0.4.0-rc.1`, pi-ai peer
`^1.11.0` (tested baseline `1.11.0`), Cordis `~4.3.0`, Schemastery `~3.21.0` and
Zod `4.6.6`. Worktrees and the root development SDK remain on DSH `0.2.2-rc.1`;
these are separate runtime baselines, not interchangeable host support. Do not
use compatibility exemptions. Better Copilot `0.5.18` requires Node.js
`^24.22.3 || >=26.13.1`; the Worktrees plugin and root development SDK keep the
Node.js `>=24.9.0` floor; there is no lower library floor. Review lockfile changes
and restart the host after upgrading/removing a backend plugin.

Version `0.5.18` is published for exact DSH `0.4.0-rc.1` hosts through the
package-specific staged release workflow; npm availability requires maintainer
2FA approval. `0.5.17` remains the previous published release for exact DSH
`0.3.0-rc.5` hosts, `0.5.16` for exact DSH `0.3.0-rc.4` hosts, `0.5.15` for
exact DSH `0.3.0-rc.3` hosts, `0.5.14` for exact DSH `0.3.0-rc.2` hosts, `0.5.13`
for exact DSH `0.3.0-rc.1` hosts, and `0.5.12` for exact DSH `0.2.2-rc.5` hosts,
through the same workflow. `0.5.18` is a version-baseline and dependency retarget and keeps the
configuration, credential-key and catalog-cache formats, so persisted state
written by `0.5.17` needs no migration. No live GUI testing is claimed; a live account-level
round trip covers the opaque reasoning replay on the `0.5.12` baseline. Existing
configuration, cache domain/format version and credential record keys are
preserved; the plugin derives the `llm-pi-ai/<provider>` keys through
`credentialKey`, and no persisted account-cache migration is required. New
sessions rely on pi-ai `1.11.0`'s native `reasoning_opaque` replay: the plugin's
synthetic carrier is off by default, and its `0.5.12` markers are always stripped
from outbound Copilot requests. Native replay is upstream behavior this plugin
does not disable. OpenCode Go discovery fetches only the public model listing and
never resolves or sends a credential; a custom `baseURL` must be a canonical
HTTPS origin, and persisted OpenCode records are allowlisted metadata scoped by
that exact listing URL.
Native-search entitlement, API options and account policies are not stable public
contracts; synthetic tests do not prove support for a live account/model. Observe
GitHub's applicable account/usage policies; auxiliary searches may consume usage.

`pnpm run check:secrets` audits Git-candidate files for common provider-token formats,
Copilot session tokens, JWTs, private keys, credential-bearing URLs,
hard-coded credential-like literals and
sensitive filenames. `pnpm exec tsx scripts/check-secrets.ts --staged` checks the actual
index. Only specifically reviewed synthetic literals in the known package test
trees are allowed; suspected values are never printed. This is defense in depth,
not a proof that arbitrary secrets are absent. Review source and each tarball.

Release tooling selects one public leaf, verifies its repository identity and
runs the full pnpm verification suite. Staged publication uses short-lived OIDC
and requires maintainer approval with 2FA; no npm token is stored in GitHub.
