# Final Report — Confidential Reciprocal Tester Matching

Worker: `devora-01/deepseek/deepseek-v4.1-flash-1214`
Owner/submitter: Bimo. Orchestrator/gate: Jono.
Date: 21 Dec 2026 (testnet). Deadline: 24 Dec 2026 15:59 UTC.

## A. Identity, live URL, contract, state reused

- Live demo URL: `https://upper-bronze-cedar-wilderness.trycloudflare.com` (free Cloudflare quick tunnel to local `http://127.0.0.1:8787`; ephemeral while local server + `cloudflared` run).
- Reused identity facts (no new org, agent, or DID):
  - Tenant DID: `did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77`
  - Org DID: `did:t3n:acc86373c6e14e4c664e91122af9449ba47666ac`
  - Agent DID: `did:t3n:a452b8ca31565c3a286c011b74e4c55ae3f2a1d8`
  - Controlled DID (excluded from traction): `did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1`
- Product contract: `z:761ddd841b74b45e4d44cb31bf470e813b604f77:tester`
  - Deployed contract_id **1345**, version **0.2.0**.
  - Private map tail `tester_v1`; ACL updated to contract 1345.
  - Previous v0.1.0 was contract_id 1343 (`evidence/deploy-contract.json`).
- Locked concept only: confidential reciprocal tester matching for agent builders. No forbidden topics.
- No `fundAgent`, no top-up, no new org/agent.

## B. End-to-end evidence and negatives

Real browser e2e (two Chromium contexts, real T3N testnet via same-origin proxy) is recorded in `evidence/ui-e2e-final.json`. Raw legs are kept in `evidence/ui-e2e.json`, `evidence/ui-e2e-continue.json`, `evidence/ui-e2e-continue2.json`.

Positive proof:
- Both identities connected in browser; controlled DID and tenant DID matched expected DIDs.
- Profiles stored; non-sensitive tags only in matching. Demo/contact are not returned on non-match.
- Non-match check: `match_check` returned no peer profile, demo, or contact (`non_match_no_peer_data`).
- Reciprocal match created (`reciprocal_match`); both sides see match via `my_matches`.
- `match_check` and `my_matches` return peer P-256 public contact key only for matches.
- Mutual consent required: pre-consent reveal returned unavailable; one-sided `share_contact` was rejected with zero charge; after both consented, each side shared encrypted contact and decrypted it client-side in browser.
  - A revealed: `Synthetic Tester B <tenant-b@example.invalid>`
  - B revealed: `Synthetic Tester A <controlled-a@example.invalid>`
- Two-party attestation: one-sided attest not complete; duplicate one-sided attest idempotent; second party completed with `completed_at`; duplicate after completion preserved `completed_at`.
- Agent grant: exactly `match_check`, 7-day window (`valid_from`/`valid_until` difference 604800s), no extra scopes, no allowed hosts. Grant status read back via `getMemberDelegation`.
- Agent denied before grant (HTTP 403), denied for `store` (HTTP 403), denied after revoke (HTTP 403). With grant, `match_check` passed authorization and hit `insufficient_credit` (no top-up done).
- Revoke removed grant; `has_match_check_grant=false`, grants list empty.
- Owner `TenantClient.maps.entryGet("tester_v1", ...)` read profile and both share entries. All returned ciphertext only (`v1.` prefix, no plaintext contact); owner ciphertext equaled recipient `get_share` ciphertext. Owner reads metered.
- 300s cooldown enforced; repeat check returned cooldown error with zero charge.
- Public dashboard external counts are numeric `0`; controlled DID evidence is separate and marked excluded from traction.

Negatives recorded (4 unique agent negatives + browser-level negatives):
1. `agent_match_check_no_grant_initial` — 403 no grant.
2. `agent_store_not_granted` — 403.
3. `agent_match_check_with_grant_no_topup` — 403 `insufficient_credit` (authz passed; no top-up).
4. `agent_match_check_after_revoke` — 403 no grant.
5. `match_check_cooldown_negative` — cooldown rejection, 0 charge.
6. `reveal_before_consent_negative` — `available=false`.
7. `share_b_before_mutual_consent_negative` — rejected, 0 charge.
8. One-sided attestation and duplicate attestation — not complete / idempotent.

## C. Cost table and 25-DID projection

All values in testnet credits (1 credit = 1,000,000 base units), measured from balance snapshots in `evidence/cost-projection.json`, `evidence/deploy-v0.2.json`, `evidence/ui-e2e-final.json`, and `evidence/cost-notes.json`.

| Operation | Measured credits | Notes |
|---|---:|---|
| Deploy v0.2.0 contract register | 1,350.116491 | one-time |
| Deploy v0.2.0 map ACL update | 70.097960 | one-time |
| Deploy v0.1.0 register + map create | 1,550.279668 | historical; v0.1 total 1,550.279668 |
| Store profile | avg 212.315043; range 180.160332–230.495723 | n=5 |
| `match_check` non-match | 250.205354 | n=1 |
| `match_check` reciprocal match | 340.292960 | n=1 |
| `list_testers` | 0 | n=2 |
| `my_matches` | 0 | n=8 |
| `consent` | avg 230.286332; range 190.208708–270.363957 | n=2 |
| `share_contact` success | avg 303.676485 | n=3 |
| `share_contact` before mutual consent | 0 | rejected |
| `get_share` unavailable before consent | 230.415130 | n=1 |
| `get_share` reveal available | avg 220.357473 | n=2 |
| `attest` | avg 200.216534 | n=4 incl. duplicates |
| `cooldown` rejected | 0 | n=1 |
| Agent grant (7-day, `match_check` only) | 331.222755 | n=1 |
| Agent revoke | 90.287146 | n=1 |
| Owner `entryGet` read | avg 30.090365 | 3 reads total 90.271094 |
| Node session auth before owner reads | 80.151571 | n=1 |
| Browser auth probe (low assumption) | 30.084200 | from `cost-notes.json` |
| Browser e2e total (both identities, 3 legs) | 7,082.244663 | all measured browser steps |
| Owner-read leg total (auth + 3 reads) | 170.422665 | final leg |
| All measured deploys (v0.1 + v0.2) | 2,970.494119 | one-time total |

25-DID pilot projection (explicit assumptions in `evidence/cost-projection.json`):
- Model: 25 tester DIDs; each does 1 session auth, 1 store, 2 paid `match_check` calls (1 non-match + 1 match), 1 free cooldown rejection; 10 disjoint successful pairs; each pair both sides consent, share, reveal, attest. Owner reads excluded.
- Per tester: 800.742846–901.145608 credits.
- Per successful pair: 1,828.911430–1,989.235588 credits.
- 25 testers + 10 pairs, no agent grants: **38,307.685450–42,420.996080 credits**.
- Optional 25 grant+revoke cycles: +10,537.747525 credits.
- With 25 grant+revoke cycles: **48,845.432975–52,958.743605 credits**.
- Add one-time measured deploy cost separately: 2,970.494119 credits.

Unknowns / caveats:
- Costs vary per call; ranges use measured min/max/avg. Auth cost measured once (30.0842 browser probe, 80.151571 node session).
- Testnet credits are not money.
- Agent delegated call could not execute contract because agent had `insufficient_credit`; no top-up allowed. So agent execution cost is not measured. Grant/revoke and authz denial/credit block are measured.
- Contract state cannot trustlessly enumerate external vs controlled DIDs or global active grant count; dashboard labels these operator-observed and keeps controlled evidence separate.
- T3N testnet `fuel_per_minute` rate limit can return HTTP 429 on bursts.

## D. Files, tests, build, secret scan, git, no-push

Key files:
- `contract/` — v0.2.0 Rust/WASM contract with `LICENSE`, `NOTICE`, `MODIFICATIONS.md` (adapted from Terminal 3 agent-vault-starter, Apache-2.0); no nested git repo.
- `web/` — SPA (`index.html`, `style.css`, `src/main.js`, `public/dashboard.json`), bundled to gitignored `web/dist/`. Redesigned in Phase 2.1 as an ink-black archival exchange register (flat hairline grid, editorial serif headlines, monospace metadata, max 2px corners, single match accent `#ff5a36`). Hero has two sealed tester files facing each other, reciprocal arrows, circular seal watermark, and hatched redaction marker bars. Flow steps are `STEP 01`–`STEP 08`. Status stamps appear only for real states: `SEALED`, `MATCHED`, `CONSENT PENDING`, `REVEALED`, `ATTESTED`, `REVOKED`. Presentation-only additions show measured cost estimates beside paid actions, actual credit deltas after calls, and distinct state panels for empty/loading/error/cooldown/non-match/match/consent pending/revealed/attested/revoked. Phase 2.2 adds local key-format validation before any status or network call, friendly distinct format/network/auth errors, live region + `aria-invalid`, key field clearing on success/failure, error scrubbing of key material/fragments/length/hash, official claim-page link, hero seal text containment, dashboard `LAST UPDATED`, and 2-decimal cost cards with full precision in raw JSON. Contract logic, auth, encryption, match, consent, attestation, revoke, dashboard data/logic and costs are unchanged.
- `server.mjs` — no-log static server + same-origin `/t3n/*` reverse proxy; no body inspection/storage. Reads only `PORT` and `HOST`; `HOST` defaults to `0.0.0.0` when `PORT` is set, else `127.0.0.1`. `/healthz` returns `200` `ok` with no secret.
- `render.yaml`, `.node-version`, `RENDER.md` — Render Free Web Service blueprint (Node `22.7.5`, build `npm ci && npm run build:web`, start `node server.mjs`, health check `/healthz`) plus exact setup and env audit. No secret env var is required or listed; Bimo creates the service and fills any env names in Render dashboard.
- `src/shared/crypto.js`, `src/shared/keyvault.js` — client-side WebCrypto envelopes and IndexedDB non-extractable key storage.
- `scripts/` — deploy v0.1/v0.2, build-web, browser e2e, dashboard generator, evidence verifier, secret scan, UI checks, `ui-audit.mjs` (desktop/mobile screenshots + overflow/console/focus/touch audit), `render-check.mjs` (Render config + bind/health/restart audit), `key-security-test.mjs` (Phase 2.2 synthetic-canary key-security audit).
- `evidence/` — deploy, e2e final + raw legs, cost projection, dashboard UI check, live UI check, live deployment, verify results, `ui-audit.json`, `screenshots/` (8 PNGs), `render-readiness.json`, `key-security-test.json`.
- `README.md`, `REPORT.md`.

Tests and builds run:
- `cargo test --quiet` in `contract/`: 4 logic tests passed (reciprocal match, non-match, cooldown/validation, consent/share/attest rules).
- `cargo build --release --target wasm32-wasip2`: built `reciprocal_tester.wasm` (~248K).
- `node --check` on all JS/MJS source and scripts: passed.
- `npm run typecheck` (`tsc --noEmit ... scripts/*.ts spike/*.ts`): passed (exit 0).
- `node scripts/build-web.mjs`: built `web/dist` with `main.js`, `session-*.js`, `chunk-*.js`, `session.core.wasm`, `index.html`, `style.css`, `dashboard.json`.
- `node --env-file=.env --env-file=.env.spike scripts/verify-evidence.mjs`: **44/44 checks passed**, including e2e assertions, owner ciphertext-only, negatives, deploy snapshots, dashboard zeros/controlled separation, cost projection, local UI, live UI, Phase 2.2 key-security/canary checks, secret scan.
- `evidence/dashboard-ui-check.json`: local browser check passed (testnet warning, no secret in localStorage/sessionStorage, same-origin only requests, external zeros `["0","0","0","0"]`, controlled separate, dashboard `LAST UPDATED` visible, costs rounded to 2 decimals in card, raw JSON retains full precision).
- `evidence/live-ui-check.json`: same check through public `trycloudflare.com` URL passed.
- `evidence/ui-audit.json`: desktop (1440×900) + mobile (390×844) screenshots for landing, profile form, dashboard ledger, match state saved in `evidence/screenshots/`. Checks passed: 8 screenshots, zero console/page errors, zero horizontal overflow at all 8 captures, minimum button height 44px, visible keyboard focus outline, hero has 2 tester files + reciprocal arrow SVG + circular seal fully inside visual + seal text clear of tester files and inside visual on desktop and mobile + 4 hatched redaction bars, required dossier labels present, landing shows no status stamps, only real allowed status stamps shown (`ATTESTED` on completed controlled match), key input cleared after connect.
- `evidence/key-security-test.json`: **46/46 checks passed** using synthetic fake canary keys only (no real key, no credits, canary values not stored in evidence). Wrong format rejected locally with zero network calls and friendly error; format/network/auth errors are distinct friendly messages; field cleared after success/failure; typing clears old error and `aria-invalid`; live region announces; simulated SDK error containing full key, prefix, suffix, length, and SHA-256 hash was scrubbed (`[redacted]`) before log/display; canary absent from DOM, URL, localStorage, sessionStorage, network payloads to our server, console, page errors, `window.__appEvents`, and server stdout/stderr (0 bytes). Server env audit still only `HOST`/`PORT`; proxy received signed SDK RPC payloads with no key material.
- `evidence/render-readiness.json`: 22/22 checks passed. Server env names are only `HOST` and `PORT`; no secret env read. Hosted simulation (`PORT` set, no `HOST`) bound `0.0.0.0:18799`; local simulation bound `127.0.0.1:8787`. `/healthz` `200` body `ok` with no secret; `/.env` `404`. Static dashboard before and after server restart identical: external counts all `0`, controlled DID `did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1` separate and excluded, contract `1345` `v0.2.0`. `render.yaml` has free plan, Node runtime, build/start/health commands, pinned Node `22.7.5`, no secret env keys.
- Live endpoint checks: `/` 200, `/healthz` 200, `/dashboard.json` 200, `/t3n/status` 200, `/.env` 404, `/.env.spike` 404, `/contract/src/lib.rs` 404.
- Secret scan: final run scanned all text files including new evidence/scripts/docs, 0 leaks of `T3N_API_KEY`, `T3N_API_KEY_SPIKE`, `AGENT_API_KEY`; `.env` and `.env.spike` mode `600`, untracked, gitignored; no private-key PEM found. No secret values are printed in reports, logs, screenshots, repo, or zip.
- Git: local commits only. **No push, no public repo, no Render service created, no DoraHacks submission, no posting, no user contact.**
- Render-ready zip snapshot (Phase 2.1): `reciprocal-tester-matching-render-ready.zip` created from `HEAD` with `git archive`; excludes `.env`, `.env.spike`, `node_modules`, and all secrets (only tracked files included).
- Phase 2.2 zip snapshot: `reciprocal-tester-matching-phase22-key-security.zip` created from `HEAD` with `git archive`; same exclusions. New zip is the retest-gate artifact for Jono; recruitment stays held until retest passes.
- Live tunnel processes left running: `node server.mjs` (PID 115601) and `cloudflared` (PID 109882).

## E. Verdict, top risk, next step

**Verdict: LOLOS DENGAN KOREKSI.**

Passed core product and security gates: confidential reciprocal matching, mutual-consent contact reveal, two-party attestation, owner ciphertext-only reads, scoped 7-day `match_check` grant, revoke denial, honest zero external dashboard, controlled DID separated, no secrets leaked, no push, no top-up. Phase 2.2 key-security retest passed locally: local key-format gate with zero network, friendly distinct errors, error scrubber, key field clearing, live region + `aria-invalid`, official claim-page link, canary non-leak proof, hero seal text fix, dashboard last-updated, rounded cost cards with precise raw JSON.

Corrections / open items:
1. External traction is honestly `0`; only controlled + tenant internal evidence exists. Visibility demo is live, but no external user traction yet. Do not claim external users.
2. Public URL is an ephemeral Cloudflare quick tunnel, not a permanent deploy. If tunnel stops, URL changes. Render-ready config/zip is prepared (`render.yaml`, `.node-version`, `RENDER.md`); Bimo must create the repo and Render Free Web Service after Jono gates the zip. Render Free disk is ephemeral; server writes nothing and claims no persistence, and dashboard JSON stays static/honest after restart.
3. Agent delegated contract execution blocked by `insufficient_credit`; no top-up allowed. Grant authz and revoke proven, but agent paid execution cost not measured.
4. Onboarding uses the official claim-page developer key client-side (proven in browser). Email-OTP/OIDC SDK types exist but were not proven as onboarding with test credits; UI/report states this limitation.
5. Dashboard external-vs-controlled separation and grant counts are operator-observed, not trustlessly enforceable from contract state.

Top risk: ephemeral tunnel URL plus zero external traction. If Jono/Bimo need a durable link, run the local server and tunnel on a stable host or redeploy; if external traction is required before deadline, a new approved onboarding step is needed (no user contact made).

Next step: Jono gates the Phase 2.2 zip (`reciprocal-tester-matching-phase22-key-security.zip`) and retests key security. Recruitment remains held until Jono's retest passes. Then Bimo creates the repo/Render Free Web Service using `RENDER.md` (no secret env values needed; server needs only non-secret `PORT`/`HOST`, and `render.yaml` pins Node `22.7.5`). Keep the quick tunnel alive meanwhile. For any agent top-up or external outreach, get new approval via Jono first.
