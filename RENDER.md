# Render deployment notes (Phase 2.1 + Phase 2.2 key security)

## Exact Render setup

Create one **Web Service** from the repository zip / repo after Jono gates it. Use Render Dashboard (New > Web Service) or the Blueprint file `render.yaml`.

| Setting | Value |
|---|---|
| Type | Web Service |
| Plan | Free |
| Runtime | Node |
| Node version | `22.7.5` (also in `.node-version`) |
| Build command | `npm ci && npm run build:web` |
| Start command | `node server.mjs` |
| Health check path | `/healthz` |
| Region | any; pick closest to Bimo/Jono |

Environment variables (names only; no secrets are required):

| Name | Value | Secret? | Why |
|---|---|---|---|
| `NODE_VERSION` | `22.7.5` | No | Pins Node. |
| `HOST` | `0.0.0.0` | No | Optional explicit bind. `server.mjs` already defaults to `0.0.0.0` when `PORT` exists. |
| `PORT` | set automatically by Render | No | Render injects the listen port; do not hardcode it. |

## Server env audit

`server.mjs` reads only `PORT` and `HOST`. Both are non-secret. No developer key, tenant key, agent key, or API key is needed by the server.

- **User developer key:** entered in the browser, validated locally (`0x` + 64 hex chars) before any network call, kept only in that tab's memory, used only in browser WASM signing, and cleared from the input after success or failure. It is never sent to `server.mjs`, never logged, never stored, and not an env var. Raw SDK errors are scrubbed of key fragments, length, and hashes before display or log; `scripts/key-security-test.mjs` proves canary keys never reach the proxy, storage, DOM, console, or server logs.
- **Dashboard:** `web/dist/dashboard.json` is a static file copied from `web/public/dashboard.json` at build time. It is generated from committed evidence. It does **not** call T3N, does not need a tenant key, and does not need to be regenerated on Render. Restarting the service serves the same static ledger: external counts `0`, controlled DID separate and excluded, measured costs and contract `tester` 1345 `v0.2.0`.
- **`/t3n/status` and `/t3n/*`:** same-origin reverse proxy to the public T3N testnet node (`https://cn-api.sg.testnet.t3n.terminal3.io`). It receives only the browser SDK's transport/RPC requests (signing happens in browser WASM) and never receives the developer key; it does not inspect or store credentials and needs no tenant key.
- **Tenant key on Render:** not needed and not recommended. If a future version wanted server-side tenant `entryGet` reads, it would need `T3N_API_KEY` and would let the server read ciphertext map entries and spend tenant credits. That is unnecessary for this demo because dashboard/evidence is static and the browser already reads only what the signed-in user is allowed to read. Keeping the tenant key off Render removes that risk entirely.

## Restart / ephemeral state honesty

Render Free has an **ephemeral filesystem**. No persistence is claimed or implemented on the server.

- The server writes nothing to disk at runtime. Restarting the service cannot lose server-side user data because there is none.
- `web/dist` is rebuilt from the repository during Render's build step. `dashboard.json` is static and comes from the repo, so after restart external counts remain honestly `0` and controlled evidence remains separate and excluded.
- Real product state lives on T3N testnet (profiles, matches, consent, ciphertext shares, attestations, grants) and in each browser's IndexedDB (non-extractable contact private key). Neither is stored on Render's disk.
- Render Free services may spin down when idle and cold-start on the next request. The first request can be slower; `/healthz` returns `200` with body `ok` and no secret.
- A new Render hostname is a new browser origin: a returning browser will not have its old IndexedDB key under the new origin. Users would re-seal their profile / key in that browser; the on-chain testnet state remains intact.

## Manual endpoint checks after deploy

```bash
curl -i https://<service>.onrender.com/healthz          # 200, body: ok
curl -s https://<service>.onrender.com/dashboard.json   # external 0, controlled separate
curl -s -o /dev/null -w '%{http_code}\n' https://<service>.onrender.com/.env        # 404
curl -s -o /dev/null -w '%{http_code}\n' https://<service>.onrender.com/.env.spike  # 404
```

Do not put secret values in the repo, zip, logs, screenshots, or reports. Bimo creates the repo and Render service; no push or service creation was done by the worker.
