# Confidential Reciprocal Tester Matching

Agent builders swap real testing with peers without exposing contact details or private profiles. Matching is deterministic on non-sensitive tags only. Contact is encrypted client-side and revealed only after a mutual match plus explicit two-party consent.

## Live demo (testnet)

- URL: `https://upper-bronze-cedar-wilderness.trycloudflare.com`
- Provider: free Cloudflare quick tunnel to local `http://127.0.0.1:8787` (`node server.mjs`).
- The quick-tunnel hostname is ephemeral and stays live while the local server and `cloudflared` process keep running.
- Render-ready config is in `render.yaml`, `.node-version`, and `RENDER.md`. No Render service has been created yet; Bimo creates the repo/service and fills any env names in the dashboard after Jono gates the zip. Server needs no secret env vars.
- Testnet warning is shown at the top of the page. No real users are claimed. External traction counts are numeric `0`. The controlled DID `did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1` is excluded from traction.

## Architecture

- `web/` — browser SPA (ES modules), bundled with esbuild into `web/dist/`. Visual system is an ink-black archival exchange register: flat hairline grid, editorial serif headlines, monospace labels, max 2px corners, one match accent (`#ff5a36`). Hero shows two sealed tester files facing each other with reciprocal arrows and a circular seal watermark; contact/demo fields use hatched redaction marker bars. Steps are numbered `STEP 01`–`STEP 08`.
- `server.mjs` — no-log static server for `web/dist` plus same-origin reverse proxy `/t3n/*` → `https://cn-api.sg.testnet.t3n.terminal3.io/*`. Reads only `PORT` and `HOST` (non-secret). `HOST` defaults to `0.0.0.0` when `PORT` is set, else `127.0.0.1`. `/healthz` returns `200` body `ok` with no secret. No developer/tenant/agent key is read or required.
- `contract/` — Rust/WASM T3N contract `z:761ddd841b74b45e4d44cb31bf470e813b604f77:tester` v0.2.0, adapted from Terminal 3 `agent-vault-starter` (Apache-2.0; `contract/LICENSE`, `contract/NOTICE`, `contract/MODIFICATIONS.md`). Private map tail `tester_v1`.
- `src/shared/crypto.js` — WebCrypto AES-GCM (own contact passphrase envelope) and ECDH P-256 (peer contact envelope). Runs in browser and Node tests.
- `src/shared/keyvault.js` — IndexedDB storage for the non-extractable contact private key, keyed by DID.
- `scripts/` — deploy, build, dashboard, browser e2e, evidence verification, secret scan.

## Auth gate and key handling

The browser SDK cannot call the testnet node directly because `/api/trust-manifest` and `/status` do not send CORS headers. This app uses a same-origin proxy. The proxy never logs, never stores credentials, and never inspects request bodies.

Auth uses the official T3N claim-page developer key (`https://www.terminal3.io/claim-page`). The key is entered in a password field, validated locally in the browser (`0x` + 64 hex characters) before any status change or network request, kept only in the browser tab's memory, cleared from the input after both success and failure, used only inside browser WASM signing, and never stored in localStorage/sessionStorage, logged, or sent to this app's server.

The same-origin `/t3n/*` proxy receives only the browser SDK's transport/RPC requests (signed in browser WASM) and never receives the developer key. A wrong key format is rejected locally with zero network calls. Connect errors are classified into distinct friendly messages (wrong format, network failure, auth rejected); raw SDK errors are scrubbed of key material, fragments, length, and hashes before display or log. `scripts/key-security-test.mjs` proves this with synthetic fake canary keys: canary values never appear in error DOM, URL, localStorage, sessionStorage, network payloads to this server, console, `window.__appEvents`, or server logs.

Phase 2.2 also fixed clipped hero seal text (seal text stays clear of tester files and inside the hero visual on desktop and mobile), shows dashboard `LAST UPDATED` from `generated_at`, and rounds cost ledger values to 2 decimals while raw JSON keeps full precision.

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

# UI presentation audit (desktop + mobile screenshots, overflow, console, focus, touch targets)
node --env-file=.env.spike scripts/ui-audit.mjs

# Key-security + fake-canary audit (local only, synthetic keys, no credits)
node scripts/key-security-test.mjs

# Local acceptance checks over evidence + secret scan (no credits spent)
node --env-file=.env --env-file=.env.spike scripts/verify-evidence.mjs

# Rebuild dashboard from evidence
node scripts/make-dashboard.mjs && node scripts/build-web.mjs
```

Browser e2e requires Playwright (the local harness used `/tmp/opencode/browser-test/node_modules/playwright/index.mjs`) and `.env` / `.env.spike` secrets. Never commit those files. Run scripts with `node --env-file=.env --env-file=.env.spike ...`; they do not print key values.

## Evidence files

- `evidence/deploy-contract.json` — v0.1.0 register + map create.
- `evidence/deploy-v0.2.json` — v0.2.0 register + map ACL update, balance snapshots.
- `evidence/ui-e2e-final.json` — merged real-browser e2e with assertions, negatives, owner reads, balances.
- `evidence/ui-e2e.json`, `evidence/ui-e2e-continue.json`, `evidence/ui-e2e-continue2.json` — raw e2e legs. Two early legs ended with harness timeouts caused by `fuel_per_minute` rate limiting and an error-event label mismatch; the final leg completed cleanly. Raw files are kept for transparency.
- `evidence/ui-e2e-continue2.json` — final clean leg with reveal both directions, two-party completion, owner `entryGet` ciphertext-only reads.
- `evidence/dashboard-ui-check.json` — local browser check of landing, dashboard, storage and same-origin requests.
- `evidence/ui-audit.json` + `evidence/screenshots/*.png` — desktop (1440×900) and mobile (390×844) screenshots for landing, profile form, dashboard ledger, and match state; zero horizontal overflow, zero console errors, min button height 44px, visible focus, real-only status stamps.
- `evidence/render-readiness.json` — Render config checks, server env audit (only `PORT`, `HOST`), hosted bind `0.0.0.0` when `PORT` set, local bind `127.0.0.1`, `/healthz` 200 no-secret, `/.env` 404, honest static dashboard unchanged after restart.
- `evidence/key-security-test.json` — Phase 2.2 key-security and fake-canary checks: local format gate with zero network, friendly format/network/auth errors, live region + `aria-invalid`, field cleared on success/failure, typing clears old errors, SDK error scrubber (key, prefix, suffix, length, hash redacted), canary absent from DOM/URL/storage/network/console/events/server logs. Synthetic keys only; no canary values stored in evidence.
- `evidence/live-ui-check.json` — same check through the public quick-tunnel URL.
- `evidence/live-deployment.json` — live URL and endpoint checks.
- `evidence/cost-projection.json` — measured cost summary and 25-DID projection.
- `evidence/verify-evidence.json` — local acceptance results and secret scan.
- `evidence/cost-notes.json` — supplementary measured probes (browser auth probe, absent-key owner read probe).

## Known limitations

- External traction is `0`; controlled/tenant evidence is excluded from traction.
- Quick tunnel is ephemeral, not a permanent deployment. Restarting `cloudflared` changes the URL. Durable path is Render (`RENDER.md`), pending Bimo creating the repo/service.
- Render Free filesystem is ephemeral; the server writes nothing and claims no persistence. Dashboard JSON is static from the repo; T3N testnet state and browser IndexedDB keys are not stored on Render.
- T3N testnet enforces `fuel_per_minute`; bursts of calls can return HTTP 429. Pace calls or retry later.
- The existing agent has no top-up and none was added. With the grant active, the agent `match_check` attempt reached authorization and failed with `insufficient_credit`; store remained denied (403). No `fundAgent` or top-up was executed.
- Owner `entryGet` reads are metered (~30 credits each) and return ciphertext only; plaintext contact never appears on-chain.
- Contract state cannot trustlessly enumerate external-vs-controlled users or global active grants; the dashboard labels these as operator-observed and keeps controlled evidence separate.
