# Confidential Reciprocal Tester Matching

Agent builders swap real testing with peers without exposing contact details or private profiles. Matching is deterministic on non-sensitive tags only. Contact is encrypted client-side and revealed only after a mutual match plus explicit two-party consent.

## Live demo (testnet)

- URL: `https://upper-bronze-cedar-wilderness.trycloudflare.com`
- Provider: free Cloudflare quick tunnel to local `http://127.0.0.1:8787` (`node server.mjs`).
- The quick-tunnel hostname is ephemeral and stays live while the local server and `cloudflared` process keep running.
- Render-ready config is in `render.yaml`, `.node-version`, and `RENDER.md`. No Render service has been created yet; Bimo creates the repo/service after Jono gates the zip. Server needs no secret env vars. Both `render.yaml` and `.node-version` pin Node `24.24.0`; `autoDeploy` is `true`; build is `npm ci && npm run build:web`, start is `node server.mjs`, health check is `/healthz`.
- Testnet warning is shown at the top of the page. No real users are claimed. External traction counts are numeric `0` until real evidence events are recorded. The controlled DID `did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1` is excluded from traction.

## Architecture

- `web/` — browser SPA (ES modules), bundled with esbuild into `web/dist/`. Visual system is an ink-black archival exchange register: flat hairline grid, editorial serif headlines, monospace labels, max 2px corners, one match accent (`#ff5a36`). Hero shows two sealed tester files facing each other with reciprocal arrows and a circular seal watermark; contact/demo fields use hatched redaction marker bars. Steps are numbered `STEP 01`–`STEP 08`.
- `server.mjs` — no-log static server for `web/dist` plus same-origin reverse proxy `/t3n/*` → `https://cn-api.sg.testnet.t3n.terminal3.io/*`. Reads only `PORT` and `HOST` (non-secret). `HOST` defaults to `0.0.0.0` when `PORT` is set, else `127.0.0.1`. `/healthz` returns `200` body `ok` with no secret. No developer/tenant/agent key is read or required. Proxy allowlist is exactly the SDK transport methods/paths observed in real browser sessions: `GET /api/trust-manifest`, `GET /status` (empty or `attestation=1`), `GET /api/contracts/current` (only `name=z:761ddd841b74b45e4d44cb31bf470e813b604f77:tester` or `name=tee:authorisations/contracts`), and `POST /api/rpc` (JSON content-type only). Other methods/paths/queries are rejected before any upstream call. Body limit is `256 KiB`, JSON content-type required for POST, GET bodies rejected. Per-IP rate limit is `120` requests/minute total and `60` POSTs/minute; exceeding either returns `429` with a 5-minute ban. Visitor `cookie` and `authorization` headers are never forwarded; upstream `set-cookie` is never relayed to the browser. Request headers are allowlisted to `content-type` and `session-id`; response headers to `content-type`, `content-length`, `session-id` (plus server security headers). Upstream `GCLB` load-balancer affinity cookie is kept server-side in a bounded in-memory no-log map keyed by `session-id`, because the T3N edge ties the SDK session to that cookie; without relaying it to the browser, SDK sessions still work. Proxy timeout is 30 seconds (`504 proxy timeout`).
- `contract/` — Rust/WASM T3N contract `z:761ddd841b74b45e4d44cb31bf470e813b604f77:tester` v0.2.0, adapted from Terminal 3 `agent-vault-starter` (Apache-2.0; `contract/LICENSE`, `contract/NOTICE`, `contract/MODIFICATIONS.md`). Private map tail `tester_v1`.
- `src/shared/crypto.js` — WebCrypto AES-GCM (own contact passphrase envelope) and ECDH P-256 (peer contact envelope). Runs in browser and Node tests.
- `src/shared/keyvault.js` — IndexedDB storage for the non-extractable contact private key, keyed by DID.
- `scripts/` — deploy, build, dashboard, browser e2e, evidence verification, secret scan.

## Auth gate and key handling

The browser SDK cannot call the testnet node directly because `/api/trust-manifest` and `/status` do not send CORS headers. This app uses a same-origin proxy. The proxy never logs, never stores credentials, and never inspects request bodies.

Auth uses the official T3N claim-page developer key (`https://www.terminal3.io/claim-page`). The key is entered in a password field, validated locally in the browser (`0x` + 64 hex characters) before any status change or network request, kept only in the browser tab's memory, cleared from the input after both success and failure, used only inside browser WASM signing, and never stored in localStorage/sessionStorage, logged, or sent to this app's server.

The same-origin `/t3n/*` proxy receives only the browser SDK's transport/RPC requests (signed in browser WASM) and never receives the developer key. A wrong key format is rejected locally with zero network calls. Connect errors are classified into distinct friendly messages (wrong format, network failure, auth rejected); raw SDK errors are scrubbed of key material, fragments, length, and hashes before display or log. `scripts/key-security-test.mjs` proves this with synthetic fake canary keys: canary values never appear in error DOM, URL, localStorage, sessionStorage, network payloads to this server, console, `window.__appEvents`, or server logs.

Phase 2.2 also fixed clipped hero seal text (seal text stays clear of tester files and inside the hero visual on desktop and mobile), shows dashboard `LAST UPDATED` from `generated_at`, and rounds cost ledger values to 2 decimals while raw JSON keeps full precision.

Phase 2.3 adds: exact proxy allowlist, strict body limit, per-IP rate limit, strict header allowlists, server-side session affinity, no upstream `set-cookie` relay; evidence-driven external traction counts; Node `24.24.0` + `autoDeploy: true` Render config; real 360/390/1440/1920 viewport audit including open raw JSON; glitch suite; and a full XSS/error-scrub/fake-canary audit. The key field is now also cleared at the moment Connect starts, before any network call.

## Dashboard external-number updates (no fabrication)

External counts are derived only from `evidence/traction-events.json` (`schema: "traction-events.v1"`). Each event names an `action_id`, a `type` (`registered_tester`, `verified_match`, `completed_attestation`, `agent_grant_active`, `agent_grant_revoked`), `actor_did`, optional `counterparty_did`, and an `evidence_ref` file path that must exist. Events whose actor or counterparty is in `excluded_dids` (`controlled` and `tenant` DIDs) never count as external; controlled events are counted separately in `internal_controlled` and stay excluded.

Who runs it: Bimo or the assigned worker/operator, after verifying the cited evidence file from a real completed action. No background job runs this automatically.

How to update:

1. Run the real action and save/confirm its evidence file under `evidence/` (for example a match or attestation transcript).
2. Add one event to `evidence/traction-events.json` with a new `action_id`, the correct DIDs, and `evidence_ref` pointing at that evidence file. Do not add synthetic or test events to the committed ledger.
3. Run `npm run dashboard:update` (recomputes counts from the ledger into `web/public/dashboard.json` and `web/dist/dashboard.json`). `npm run dashboard` rebuilds the full dashboard from the e2e evidence and ledger. Commit mode refuses a ledger with `test_only: true` and fails if any `evidence_ref` is missing.
4. Run `node scripts/dashboard-update-test.mjs` and `node --env-file=.env --env-file=.env.spike scripts/verify-evidence.mjs`, then `node scripts/build-web.mjs`.

Proof: `evidence/dashboard-update-test.json` runs the updater in `/tmp` only (never on committed dashboard). With one external test event, `external_verified_matches` goes `0 → 1` while controlled stays `1` and excluded. Adding one controlled-DID test event keeps external at `1` and raises controlled `1 → 2` while still `excluded_from_traction: true`. Committed dashboard stays all-zero and contains no test events.

Official references checked:

- `https://docs.terminal3.io/developers/adk/get-started/prerequisites/request-test-tokens` — claim page signs in with work email and issues the developer key plus test credits.
- `https://docs.terminal3.io/developers/adk/reference` — SDK/API surface.
- `https://docs.terminal3.io/developers/adk/get-started/member-delegation.md` — scoped agent grants and revocation.
- SDK types in `node_modules/@terminal3/t3n-sdk/dist/index.d.ts`: `AuthMethod`, `EmailOtpCredentials`, `createEmailOtpAuthInput`, OIDC/workload auth input types, `authenticate`, `otpRequest`, `otpVerify`, `loadWasmComponent`, `resolveTrustAnchor`, `updateMemberDelegation`, `removeMemberDelegationGrants`, `discoverCheckDelegation`.

Email-OTP and OIDC helpers exist in the SDK types, but this demo does not claim them as working onboarding paths: no inbox or new-identity test credits were available, and the claim-page developer-key path is the one proven end-to-end in the browser. This limitation is stated in the UI and report.

## Product flow

1. Connect with a testnet developer key (browser-only memory).
2. Store tester profile: demo URL, category, feedback tags, skill tags, languages, timezone bucket, availability, contact encrypted with a local passphrase, P-256 public contact key.
3. Agent grant: exactly one function `match_check`, 7-day window, no extra scopes/hosts, revocable. No new org or agent is created.
4. Directory and `match_check`: deterministic reciprocal match using non-sensitive tags only. Non-match returns no profile, demo, or contact. Repeat check has a 300-second cooldown.
5. Matches: both parties must explicitly consent. Before mutual consent, `share_contact` is rejected and `get_share` is unavailable. After mutual consent, each party encrypts contact for the peer's public key; the recipient decrypts locally with their IndexedDB private key.
6. Attestation: idempotent per party; completion requires both parties and keeps the first `completed_at`.
7. Revoke: removes the agent grant for this contract only.
8. Public dashboard: external counts are numeric `0`; controlled-DID evidence is separate and excluded from traction.

## Contract v0.2.0

Changes from v0.1.0:

- `match_check` and `my_matches` include the peer's `contact_public_key` (P-256 JWK) so the client can encrypt contact only after mutual consent.
- Match-check cooldown is 300 seconds.
- Stored schema remains `tester.v1`; encrypted contact ciphertext is never returned by `match_check` or `my_matches`.

Contract functions: `store`, `match_check`, `list_testers`, `my_matches`, `consent`, `share_contact`, `get_share`, `attest`, `forget`. All are self-only except `match_check` (self or delegated with a valid grant).

## Build, serve, test

```bash
# Contract tests + wasm build (cargo must be on PATH)
export PATH="$HOME/.cargo/bin:$PATH"
(cd contract && cargo test && cargo build --release --target wasm32-wasip2)

# Browser bundle
node scripts/build-web.mjs

# Local server (no logs; binds 127.0.0.1 when no PORT, 0.0.0.0 when PORT is set)
node server.mjs

# Render readiness audit (config + bind/health/restart checks, no credits)
node --env-file=.env --env-file=.env.spike scripts/render-check.mjs

# UI presentation audit (360/390/1440/1920 screenshots, raw JSON open, overflow, console, focus, touch targets)
node --env-file=.env.spike scripts/ui-audit.mjs

# Phase 2.3 audits (local, no paid calls; glitch uses real connect + stubbed paid actions)
node scripts/proxy-audit.mjs
node scripts/dashboard-update-test.mjs
node scripts/xss-audit.mjs
node --env-file=.env.spike scripts/glitch-audit.mjs

# Key-security + fake-canary audit (local only, synthetic keys, no credits)
node scripts/key-security-test.mjs

# Local acceptance checks over evidence + secret scan (no credits spent)
node --env-file=.env --env-file=.env.spike scripts/verify-evidence.mjs

# Rebuild dashboard from evidence
node scripts/make-dashboard.mjs && node scripts/build-web.mjs

# Update only external/controlled traction counts from evidence/traction-events.json
npm run dashboard:update
```

Browser e2e requires Playwright (the local harness used `/tmp/opencode/browser-test/node_modules/playwright/index.mjs`) and `.env` / `.env.spike` secrets. Never commit those files. Run scripts with `node --env-file=.env --env-file=.env.spike ...`; they do not print key values.

## Evidence files

- `evidence/deploy-contract.json` — v0.1.0 register + map create.
- `evidence/deploy-v0.2.json` — v0.2.0 register + map ACL update, balance snapshots.
- `evidence/ui-e2e-final.json` — merged real-browser e2e with assertions, negatives, owner reads, balances.
- `evidence/ui-e2e.json`, `evidence/ui-e2e-continue.json`, `evidence/ui-e2e-continue2.json` — raw e2e legs. Two early legs ended with harness timeouts caused by `fuel_per_minute` rate limiting and an error-event label mismatch; the final leg completed cleanly. Raw files are kept for transparency.
- `evidence/ui-e2e-continue2.json` — final clean leg with reveal both directions, two-party completion, owner `entryGet` ciphertext-only reads.
- `evidence/dashboard-ui-check.json` — local browser check of landing, dashboard, storage and same-origin requests.
- `evidence/traction-events.json` — committed traction ledger; every counted event cites an evidence file and excludes the controlled and tenant DIDs. Currently only controlled/tenant e2e events exist, so external counts stay `0`.
- `evidence/dashboard-update-test.json` — Phase 2.3 updater proof in `/tmp` (external `0 → 1` after one test event; controlled event keeps external at `1` and controlled `1 → 2` excluded; no test events in committed dashboard).
- `evidence/proxy-audit.json` — Phase 2.3 proxy allowlist, header stripping (no visitor cookie/authorization, no upstream set-cookie), server-side affinity, 256 KiB body limit, per-IP rate limits, no stdout/stderr logs.
- `evidence/ui-audit.json` + `evidence/screenshots/*.png` — 20 screenshots at 360×800, 390×844, 1440×900, 1920×1080 for landing/hero, profile form, dashboard ledger, raw JSON open, and match state; zero horizontal overflow, zero console errors, min button height 44px, visible focus, real-only status stamps, hero seal checks at all four widths.
- `evidence/render-readiness.json` — Render config checks (Node `24.24.0` in both files, `autoDeploy: true`, build/start/health commands), server env audit (only `PORT`, `HOST`), hosted bind `0.0.0.0` when `PORT` set, local bind `127.0.0.1`, `/healthz` 200 no-secret, `/.env` 404, honest static dashboard unchanged after restart. 24/24 checks.
- `evidence/glitch-audit.json` — Phase 2.3 glitch suite: refresh mid-connecting, double-click all paid buttons (one invocation each), browser back/forward, second tab, slow network, upstream timeout, dashboard load failure, format-valid unregistered key.
- `evidence/xss-audit.json` — Phase 2.3 XSS + error scrub + canary audit: static sink/interpolation audit (13 innerHTML sinks, 62 interpolations, no unescaped HTML interpolation, no eval/document.write/outerHTML/insertAdjacentHTML), dynamic hostile-payload tests for dashboard, tester directory, match check states, matches list, error paths, and fake-canary absence from DOM/URL/storage/requests/console/page errors/server logs. Canary values never stored in evidence.
- `evidence/key-security-test.json` — Phase 2.2 key-security and fake-canary checks: local format gate with zero network, friendly format/network/auth errors, live region + `aria-invalid`, field cleared on success/failure, typing clears old errors, SDK error scrubber (key, prefix, suffix, length, hash redacted), canary absent from DOM/URL/storage/network/console/events/server logs. Synthetic keys only; no canary values stored in evidence.
- `evidence/live-ui-check.json` — same check through the public quick-tunnel URL.
- `evidence/live-deployment.json` — live URL and endpoint checks.
- `evidence/cost-projection.json` — measured cost summary and 25-DID projection.
- `evidence/verify-evidence.json` — local acceptance results and secret scan.
- `evidence/cost-notes.json` — supplementary measured probes (browser auth probe, absent-key owner read probe).

## Known limitations

- External traction is currently `0`, derived from `evidence/traction-events.json`; controlled/tenant evidence is excluded from traction. Only real evidence-backed events can change it (see "Dashboard external-number updates").
- Quick tunnel is ephemeral, not a permanent deployment. Restarting `cloudflared` changes the URL. Durable path is Render (`RENDER.md`), pending Bimo creating the repo/service.
- Render Free filesystem is ephemeral; the server writes nothing and claims no persistence. Dashboard JSON is static from the repo; T3N testnet state and browser IndexedDB keys are not stored on Render.
- T3N testnet enforces `fuel_per_minute`; bursts of calls can return HTTP 429. Pace calls or retry later.
- The existing agent has no top-up and none was added. With the grant active, the agent `match_check` attempt reached authorization and failed with `insufficient_credit`; store remained denied (403). No `fundAgent` or top-up was executed.
- Owner `entryGet` reads are metered (~30 credits each) and return ciphertext only; plaintext contact never appears on-chain.
- Contract state cannot trustlessly enumerate external-vs-controlled users or global active grants; the dashboard labels these as operator-observed and keeps controlled evidence separate.
