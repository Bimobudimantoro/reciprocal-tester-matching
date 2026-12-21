import {
  T3nClient, setEnvironment, loadWasmComponent, resolveTrustAnchor,
  eth_get_address, metamask_sign, createEthAuthInput, getContractVersion,
} from "@terminal3/t3n-sdk";
import {
  encryptOwnContact, generateContactKeyPair, publicJwkString,
  encryptContactForRecipient, decryptSharedContact,
} from "../../src/shared/crypto.js";
import { saveContactKey, loadContactKey } from "../../src/shared/keyvault.js";

const BASE = location.origin + "/t3n";
const TENANT_DID = "did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77";
const CONTROLLED_DID = "did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1";
const CONTRACT = `z:${TENANT_DID.slice("did:t3n:".length)}:tester`;
const AGENT_DID = "did:t3n:a452b8ca31565c3a286c011b74e4c55ae3f2a1d8";

const state = {
  client: null, did: null, version: null, wasm: null,
  testers: [], matches: [], contactPlaintext: "", revealed: {}, busy: false,
  balanceBase: null,
};
window.__appEvents = [];

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (d) => (d && d.length > 26 ? `${d.slice(0, 16)}…${d.slice(-6)}` : String(d ?? ""));
const credits = (base) => {
  try { return (Number(BigInt(base)) / 1e6).toFixed(6); } catch { return String(base); }
};
const KEY_FORMAT_RE = /^0x[0-9a-fA-F]{64}$/;
const REDACTED = "[redacted]";
const rawErrText = (e) => {
  if (e === null || e === undefined) return "";
  if (typeof e === "string") return e;
  const parts = [];
  if (e?.name) parts.push(e.name);
  if (e?.status) parts.push(`status=${e.status}`);
  if (e?.message) parts.push(e.message);
  if (parts.length) return parts.join(": ");
  try { return JSON.stringify(e); } catch { return String(e); }
};
const scrubKeyLike = (text, key) => {
  let s = String(text ?? "");
  if (key) {
    const k = String(key);
    const body = k.replace(/^0x/i, "");
    for (const frag of [k, body, body.toLowerCase(), body.toUpperCase()]) {
      if (frag && frag.length >= 4) s = s.split(frag).join(REDACTED);
    }
    for (let i = 0; i + 8 <= body.length; i += 8) {
      const frag = body.slice(i, i + 8);
      s = s.split(frag).join(REDACTED);
      s = s.split(frag.toLowerCase()).join(REDACTED);
      s = s.split(frag.toUpperCase()).join(REDACTED);
    }
  }
  s = s.replace(/0x[0-9a-fA-F]+/g, REDACTED);
  s = s.replace(/\b[0-9a-fA-F]{8,}\b/g, REDACTED);
  s = s.replace(/\b[A-Za-z0-9_-]{32,}\b/g, REDACTED);
  s = s.replace(/\b(sha(?:-?256)?|hash|digest)\s*[:=]?\s*[0-9a-fA-F]+\b/gi, `$1 ${REDACTED}`);
  s = s.replace(/\b(length|len|size)\s*[:=]?\s*\d+\b/gi, `$1 ${REDACTED}`);
  s = s.replace(/\b\d+\s*[- ]?(chars?|characters?|bytes?|hex)\b/gi, REDACTED);
  return s;
};
const errText = (e, key = "") => scrubKeyLike(rawErrText(e), key) || "unknown error";
const validateKeyFormat = (raw) => {
  const key = String(raw ?? "").trim();
  if (!key) return { ok: false, reason: "empty" };
  if (!KEY_FORMAT_RE.test(key) || /^0x0{64}$/i.test(key)) return { ok: false, reason: "format" };
  return { ok: true, key };
};
const classifyConnectError = (e) => {
  const status = Number(e?.status || e?.statusCode || 0);
  const raw = rawErrText(e).toLowerCase();
  if (status === 401 || status === 403 || /unauthori[sz]ed|forbidden|auth(?:entication)? (?:failed|rejected|denied|error)|invalid (?:api |developer )?key|invalid signature|signature (?:invalid|verification failed)|\b401\b|\b403\b|jwt|token (?:invalid|expired)/.test(raw)) return "auth";
  if (status >= 500 || /failed to fetch|networkerror|network error|load failed|fetch failed|timed? ?out|timeout|econn|enotfound|eai_again|socket|proxy unavailable|\b502\b|\b503\b|\b504\b|offline|abort/.test(raw)) return "network";
  return "unknown";
};
const CONNECT_ERROR_TEXT = {
  network: "Network unavailable: could not reach T3N testnet through the same-origin proxy. Check your connection and try again. The key field was cleared; nothing was stored or logged.",
  auth: "Authentication rejected by T3N testnet. Check that you pasted a current developer key from the official claim page. The key field was cleared; nothing was stored or logged.",
  unknown: "Connection failed before authentication completed. Check your network and key, then try again. The key field was cleared; nothing was stored or logged.",
};
const logEvent = (fn, ok, data) => {
  window.__appEvents.push({ at: new Date().toISOString(), fn, ok, data });
  if (window.__appEvents.length > 100) window.__appEvents.shift();
};
const setStatus = (id, msg, kind = "info") => {
  const el = $(id);
  if (!el) return;
  el.textContent = msg;
  el.className = msg ? `status ${kind}` : "status";
};
const setAuthInvalid = (on) => {
  const input = $("key-input");
  if (input) input.setAttribute("aria-invalid", on ? "true" : "false");
};
const setAuthLive = (msg) => {
  const live = $("auth-live");
  if (live) live.textContent = msg;
};
const authError = (msg) => {
  setStatus("auth-status", msg, "err");
  setAuthInvalid(true);
  setAuthLive(msg);
};
const setGlobal = (msg, kind = "info") => setStatus("global-status", msg, kind);
const setBusy = (on) => {
  state.busy = on;
  for (const b of document.querySelectorAll("button")) b.disabled = on;
};
const setDossier = (text) => {
  const el = $("dossier-status");
  if (el) el.textContent = text;
};
const signedDeltaText = (before, after, label) => {
  if (before === null || after === null) return `${label}: delta unavailable`;
  const diff = after - before;
  const abs = diff < 0n ? -diff : diff;
  const sign = diff > 0n ? "+" : diff < 0n ? "-" : "";
  return `${label}: ${sign}${credits(abs.toString())} credits (balance ${credits(before.toString())} → ${credits(after.toString())})`;
};
const recordDelta = (scope, before, after, label) => {
  const text = signedDeltaText(before, after, label);
  const el = $(`delta-${scope}`);
  if (el) el.textContent = text;
  const ledger = $("cost-ledger-text");
  if (ledger) ledger.textContent = text;
  logEvent("cost_delta", true, { scope, label, before_base: before === null ? null : String(before), after_base: after === null ? null : String(after) });
};

async function refreshBalance() {
  try {
    const b = await state.client.getBalance();
    const base = String(b.available);
    try { state.balanceBase = BigInt(base); } catch { state.balanceBase = null; }
    $("balance").textContent = `${credits(base)} credits (${base} base units)`;
  } catch (e) {
    $("balance").textContent = `balance error: ${errText(e)}`;
  }
}

async function execute(fn, input = {}) {
  return await state.client.executeAndDecode({
    contract_id: CONTRACT,
    contract_version: state.version,
    function_name: fn,
    input,
  });
}

async function connect() {
  if (state.busy) return;
  const check = validateKeyFormat($("key-input").value);
  if (!check.ok) {
    $("key-input").value = "";
    const msg = check.reason === "empty"
      ? "Paste your T3N testnet developer key first. Get it from the official claim page; format is 0x followed by 64 hex characters. Nothing was sent over the network."
      : "Key format looks wrong. Use the official claim page key: 0x followed by 64 hex characters (0-9, a-f). Nothing was sent over the network.";
    authError(msg);
    logEvent("connect", false, { stage: "format", reason: check.reason, network: false });
    return;
  }
  const key = check.key;
  setBusy(true);
  setAuthInvalid(false);
  setAuthLive("");
  setStatus("auth-status", "Connecting to T3N testnet via same-origin proxy…", "info");
  try {
    setEnvironment("testnet");
    if (!state.wasm) state.wasm = await loadWasmComponent();
    const addr = eth_get_address(key);
    const trustAnchor = await resolveTrustAnchor("testnet", { baseUrl: BASE });
    const client = new T3nClient({
      baseUrl: BASE,
      trustAnchor,
      wasmComponent: state.wasm,
      handlers: { EthSign: metamask_sign(addr, undefined, key) },
    });
    await client.handshake();
    const did = await client.authenticate(createEthAuthInput(addr));
    const version = await getContractVersion(BASE, CONTRACT);
    state.client = client;
    state.did = did.value;
    state.version = version;
    $("key-input").value = "";
    $("did").textContent = state.did;
    $("contract").textContent = CONTRACT;
    $("version").textContent = version;
    $("agent-did").textContent = AGENT_DID;
    $("app").classList.remove("hidden");
    setDossier("CONNECTED · READY");
    setAuthInvalid(false);
    setAuthLive("");
    setStatus("auth-status", `Connected as ${state.did}. Developer key cleared from the input; kept only in tab memory for signing.`, "ok");
    logEvent("connect", true, { did: state.did, version });
    await refreshBalance();
    await refreshGrantStatus();
    await refreshMatches();
    await loadDashboard();
  } catch (e) {
    const category = classifyConnectError(e);
    const msg = CONNECT_ERROR_TEXT[category];
    logEvent("connect", false, { stage: "sdk", category, error: errText(e, key) });
    authError(msg);
  } finally {
    $("key-input").value = "";
    setBusy(false);
  }
}

function disconnect() {
  state.client = null;
  state.did = null;
  state.version = null;
  state.wasm = null;
  state.testers = [];
  state.matches = [];
  state.revealed = {};
  state.contactPlaintext = "";
  location.reload();
}

const selected = (id) => [...$(id).selectedOptions].map((o) => o.value);

async function storeProfile() {
  if (state.busy) return;
  const demo_url = $("demo-url").value.trim();
  const contact = $("contact").value.trim();
  const passphrase = $("passphrase").value;
  const feedback_tags = selected("feedback-tags");
  const skill_tags = selected("skill-tags");
  const languages = selected("languages");
  const availability = selected("availability");
  if (!demo_url.startsWith("https://")) { setStatus("profile-status", "Demo URL must start with https://", "err"); return; }
  if (!feedback_tags.length || !skill_tags.length || !languages.length || !availability.length) {
    setStatus("profile-status", "Select at least one value in each multi-select.", "err"); return;
  }
  if (!contact) { setStatus("profile-status", "Enter your contact in this tab only.", "err"); return; }
  if (passphrase.length < 8) { setStatus("profile-status", "Passphrase must be at least 8 characters.", "err"); return; }
  setBusy(true);
  const before = state.balanceBase;
  setStatus("profile-status", "Encrypting contact in browser and storing profile…", "info");
  try {
    let entry = await loadContactKey(state.did);
    if (!entry) {
      const kp = await generateContactKeyPair(false);
      entry = { privateKey: kp.privateKey, publicJwk: kp.publicJwk };
      await saveContactKey(state.did, entry);
    }
    const ciphertext = await encryptOwnContact(contact, passphrase);
    const profile = {
      schema: "tester.v1", demo_url, category: $("category").value,
      feedback_tags, skill_tags, languages, timezone_bucket: $("timezone").value, availability,
      contact_ciphertext: ciphertext,
      contact_public_key: publicJwkString(entry.publicJwk),
    };
    const res = await execute("store", profile);
    state.contactPlaintext = contact;
    $("my-contact").value = contact;
    logEvent("store", true, { result: res, ciphertext_prefix: ciphertext.slice(0, 12), ciphertext_length: ciphertext.length });
    setStatus("profile-status", `Profile stored on T3N testnet. Contact ciphertext: ${ciphertext.slice(0, 12)}… (${ciphertext.length} chars). Private key stayed in browser IndexedDB.`, "ok");
    const stamp = $("profile-stamp");
    if (stamp) { stamp.textContent = "SEALED"; stamp.classList.remove("hidden"); }
    setDossier("PROFILE SEALED");
    await refreshBalance();
    recordDelta("store", before, state.balanceBase, "store profile");
    await refreshMatches();
  } catch (e) {
    logEvent("store", false, { error: errText(e) });
    setStatus("profile-status", `Store failed: ${errText(e)}`, "err");
  } finally { setBusy(false); }
}

async function loadTesters() {
  if (state.busy) return;
  setBusy(true);
  setGlobal("Loading tester directory…", "info");
  try {
    const res = await execute("list_testers", {});
    state.testers = res.testers || [];
    logEvent("list_testers", true, { count: state.testers.length, testers: state.testers });
    renderTesters();
    setGlobal(`Loaded ${state.testers.length} tester DID(s).`, "ok");
  } catch (e) {
    logEvent("list_testers", false, { error: errText(e) });
    setGlobal(`Directory failed: ${errText(e)}`, "err");
  } finally { setBusy(false); }
}

function renderTesters() {
  const root = $("tester-list");
  if (!state.testers.length) {
    root.innerHTML = '<div class="state-empty" data-state="empty"><strong>NO TESTER FILES REGISTERED</strong>Seal a profile at step 02 to open the exchange directory.</div>';
    return;
  }
  root.innerHTML = state.testers.map((did) => {
    const self = did === state.did;
    return `<div class="tester-row" data-testid="tester-row" data-did="${esc(did)}">
      <div><code>${esc(did)}</code>${self ? ' <span class="tag">YOU</span>' : ""}</div>
      ${self ? "" : `<div class="tester-actions"><span class="cost-est">Est. match_check: ~250 non-match / ~340 match credits; cooldown rejection 0</span><button class="primary btn-check" data-did="${esc(did)}" data-testid="btn-check-${esc(short(did))}">Check reciprocal match</button></div>`}
    </div>`;
  }).join("");
  for (const b of root.querySelectorAll(".btn-check")) {
    b.addEventListener("click", () => checkMatch(b.dataset.did));
  }
}

function renderCheckResult(kind, data) {
  const root = $("check-result");
  if (!root) return;
  const escAttr = (v) => esc(v);
  if (kind === "loading") {
    root.innerHTML = `<div class="state-panel state-loading" data-state="loading"><span class="state-title">MATCH_CHECK / RUNNING</span><p>Checking reciprocal tags on T3N testnet. No peer profile is returned for a non-match.</p></div>`;
    return;
  }
  if (kind === "cooldown") {
    const msg = String(data?.error || "cooldown active");
    const wait = msg.match(/wait\s+(\d+)\s+seconds?/i);
    root.innerHTML = `<div class="state-panel state-cooldown" data-state="cooldown"><span class="state-title">COOLDOWN / REJECTED · 0 CREDITS</span><p>Repeat check for this candidate is cooling down${wait ? ` — wait ${esc(wait[1])} seconds` : ""}.</p><p class="state-meta">${esc(msg)}</p></div>`;
    return;
  }
  if (kind === "nonmatch") {
    root.innerHTML = `<div class="state-panel state-nonmatch" data-state="non-match"><span class="state-title">NON-MATCH / NO PEER DATA RELEASED</span><p>No reciprocal tag overlap. The contract returns no peer profile, demo URL, or contact.</p>
      <div class="redact-grid">
        <span class="meta-label">PEER PROFILE</span><span class="redact redact-lg w-62" role="img" aria-label="redacted peer profile"></span>
        <span class="meta-label">DEMO URL</span><span class="redact redact-lg w-86" role="img" aria-label="redacted demo URL"></span>
        <span class="meta-label">CONTACT</span><span class="redact redact-lg w-92" role="img" aria-label="redacted contact"></span>
      </div>
      <p class="state-meta">matched=false · peer_* fields: 0 · cooldown applies before retry</p></div>`;
    return;
  }
  if (kind === "match") {
    const res = data?.result || {};
    root.innerHTML = `<div class="state-panel state-match" data-state="match"><span class="state-title">RECIPROCAL MATCH / CONTACT STILL SEALED</span><p>Both tester files point at each other. Contact opens only after explicit consent from both parties and a peer share.</p>
      <p class="state-meta">match_id: ${esc(res.match_id || "")}<br>peer_did: ${esc(res.peer_did || "")}<br>peer public key available: ${res.peer_contact_public_key ? "yes" : "no"} · contact: <span class="redact w-52" role="img" aria-label="redacted contact"></span></p></div>`;
    return;
  }
  root.innerHTML = `<div class="state-panel state-error" data-state="error"><span class="state-title">MATCH_CHECK / ERROR</span><p>${esc(data?.error || "unknown error")}</p></div>`;
}

async function checkMatch(candidateDid) {
  if (state.busy) return;
  setBusy(true);
  const before = state.balanceBase;
  renderCheckResult("loading");
  try {
    const res = await execute("match_check", { candidate_did: candidateDid });
    logEvent("match_check", true, { candidate_did: candidateDid, result: res });
    renderCheckResult(res.matched ? "match" : "nonmatch", { result: res });
    if (res.matched) {
      setDossier("MATCHED");
      setGlobal(`Reciprocal match with ${res.peer_did}. Match ID: ${res.match_id}`, "ok");
    } else {
      setGlobal("No reciprocal match. Response contains no profile, demo URL, or contact.", "info");
    }
    await refreshBalance();
    recordDelta("match", before, state.balanceBase, res.matched ? "match_check (match)" : "match_check (non-match)");
    await refreshMatches();
  } catch (e) {
    logEvent("match_check", false, { candidate_did: candidateDid, error: errText(e) });
    const msg = errText(e);
    renderCheckResult(/cooldown/i.test(msg) ? "cooldown" : "error", { error: msg });
    setGlobal(`match_check rejected: ${msg}`, "err");
    recordDelta("match", before, state.balanceBase, "match_check (rejected)");
  } finally { setBusy(false); }
}

async function refreshMatches() {
  if (!state.client) return;
  if (!state.matches.length) {
    $("matches-list").innerHTML = '<div class="state-panel state-loading" data-state="loading"><span class="state-title">MATCHES / LOADING</span><p>Reading sealed tester matches from T3N testnet.</p></div>';
  }
  try {
    const res = await execute("my_matches", {});
    state.matches = res.matches || [];
    logEvent("my_matches", true, { count: state.matches.length, matches: state.matches });
    renderMatches();
  } catch (e) {
    logEvent("my_matches", false, { error: errText(e) });
    $("matches-list").innerHTML = `<div class="state-panel state-error" data-state="error"><span class="state-title">MATCHES / ERROR</span><p>my_matches failed: ${esc(errText(e))}</p></div>`;
  }
}

function renderMatches() {
  const root = $("matches-list");
  if (!state.matches.length) {
    root.innerHTML = '<div class="state-empty" data-state="empty"><strong>NO MATCHES YET</strong>Seal a profile, load the directory at step 04, and run a reciprocal match check. A non-match releases no peer data.</div>';
    return;
  }
  root.innerHTML = state.matches.map((m) => {
    const sid = m.match_id.replace(/[^a-zA-Z0-9]/g, "_");
    const hasPub = typeof m.peer_contact_public_key === "string" && m.peer_contact_public_key.length > 0;
    const revealedText = state.revealed[m.match_id] || "";
    const revealedOk = revealedText.startsWith("Revealed peer contact:");
    let stamp = "MATCHED";
    if (m.completed) stamp = "ATTESTED";
    else if (revealedOk) stamp = "REVEALED";
    else if (!m.both_consented) stamp = "CONSENT PENDING";
    const flag = (label, on) => `<div class="match-flag" data-on="${on ? "true" : "false"}"><span class="meta-label">${label}</span><strong>${on ? "YES" : "NO"}</strong></div>`;
    return `<div class="match" data-testid="match-card" data-match-id="${esc(m.match_id)}" data-sid="${sid}" data-state="${esc(stamp.toLowerCase().replace(/\s+/g, "-"))}">
      <span class="stamp" data-testid="match-stamp-${sid}">${esc(stamp)}</span>
      <div class="match-head">
        <strong>Reciprocal match</strong>
        <code>${esc(m.match_id)}</code>
      </div>
      <div class="match-meta">
        <div><span class="meta-label">PEER DID</span><code>${esc(m.peer_did)}</code></div>
        <div><span class="meta-label">PEER CONTACT PUBLIC KEY</span><strong>${hasPub ? "AVAILABLE" : "MISSING"}</strong></div>
        <div><span class="meta-label">COMPLETED AT</span><strong>${m.completed_at ? esc(new Date(Number(m.completed_at) * 1000).toISOString()) : "NOT COMPLETED"}</strong></div>
        <div><span class="meta-label">SHARE READY</span><strong>${m.share_ready ? "YES" : "NO"}</strong></div>
      </div>
      <div class="match-flags">
        ${flag("YOU CONSENTED", m.you_consented)}
        ${flag("PEER CONSENTED", m.peer_consented)}
        ${flag("BOTH CONSENTED", m.both_consented)}
        ${flag("YOU ATTESTED", m.you_attested)}
        ${flag("PEER ATTESTED", m.peer_attested)}
        ${flag("COMPLETED", m.completed)}
      </div>
      <div class="match-actions">
        <div class="action-group">
          <span class="action-step">STEP 05 · CONSENT &amp; ENCRYPTED SHARE</span>
          <button data-action="consent" data-match-id="${esc(m.match_id)}" data-testid="btn-consent-${sid}">Consent to reveal <span class="btn-cost">Est. ~190–270 credits</span></button>
          <button data-action="share" data-match-id="${esc(m.match_id)}" data-testid="btn-share-${sid}">Share my contact (encrypted) <span class="btn-cost">Est. ~304 credits</span></button>
        </div>
        <div class="action-group">
          <span class="action-step">STEP 06 · LOCAL REVEAL</span>
          <button data-action="reveal" data-match-id="${esc(m.match_id)}" data-testid="btn-reveal-${sid}">Reveal peer contact <span class="btn-cost">Est. ~220–230 credits</span></button>
        </div>
        <div class="action-group">
          <span class="action-step">STEP 07 · TWO-PARTY ATTESTATION</span>
          <button data-action="attest" data-match-id="${esc(m.match_id)}" data-testid="btn-attest-${sid}">Attest testing completed <span class="btn-cost">Est. ~200 credits</span></button>
        </div>
      </div>
      <div class="revealed" id="revealed-${sid}" data-testid="revealed-${sid}">${esc(revealedText)}</div>
    </div>`;
  }).join("");
  for (const b of root.querySelectorAll("button[data-action]")) {
    b.addEventListener("click", () => matchAction(b.dataset.action, b.dataset.matchId));
  }
}

async function matchAction(action, matchId) {
  if (state.busy) return;
  const m = state.matches.find((x) => x.match_id === matchId);
  if (!m) return;
  setBusy(true);
  const before = state.balanceBase;
  const actionLabel = { consent: "consent", share: "share_contact", reveal: "get_share", attest: "attest" }[action] || action;
  try {
    if (action === "consent") {
      const res = await execute("consent", { match_id: matchId });
      logEvent("consent", true, { match_id: matchId, result: res });
      setGlobal(`Consent recorded. both_consented=${res.both_consented}`, "ok");
      setDossier(res.both_consented ? "MUTUAL CONSENT" : "CONSENT PENDING");
    } else if (action === "share") {
      const contact = (state.contactPlaintext || $("my-contact").value).trim();
      if (!contact) throw new Error("No contact in tab memory; re-enter it in step 2 or the share field.");
      if (!m.peer_contact_public_key) throw new Error("peer_contact_public_key missing; contract version must be 0.2.0.");
      const ciphertext = await encryptContactForRecipient(contact, m.peer_contact_public_key);
      const res = await execute("share_contact", { match_id: matchId, recipient_did: m.peer_did, ciphertext });
      logEvent("share_contact", true, { match_id: matchId, result: res, ciphertext_prefix: ciphertext.slice(0, 12), ciphertext_length: ciphertext.length });
      setGlobal(`Encrypted contact envelope stored for peer. Prefix ${ciphertext.slice(0, 12)}… (${ciphertext.length} chars).`, "ok");
    } else if (action === "reveal") {
      const res = await execute("get_share", { match_id: matchId });
      logEvent("get_share", true, { match_id: matchId, result: res });
      const sid = matchId.replace(/[^a-zA-Z0-9]/g, "_");
      const out = $(`revealed-${sid}`);
      if (!res.available) {
        const msg = "Not available yet: both parties must consent and peer must share first.";
        state.revealed[matchId] = msg;
        if (out) out.textContent = msg;
        setGlobal("Reveal unavailable: both parties must consent and peer must share first.", "info");
      } else {
        const entry = await loadContactKey(state.did);
        if (!entry?.privateKey) throw new Error("local contact private key missing in this browser profile");
        const plain = await decryptSharedContact(res.ciphertext, entry.privateKey);
        const msg = `Revealed peer contact: ${plain}`;
        state.revealed[matchId] = msg;
        if (out) out.textContent = msg;
        setDossier("REVEALED");
        setGlobal("Peer contact decrypted locally in browser.", "ok");
      }
    } else if (action === "attest") {
      const res = await execute("attest", { match_id: matchId });
      logEvent("attest", true, { match_id: matchId, result: res });
      setGlobal(`Attestation recorded. completed=${res.completed}, attestations=${res.attestations}, completed_at=${res.completed_at}`, "ok");
      if (res.completed) setDossier("ATTESTED");
    }
    await refreshBalance();
    recordDelta(action, before, state.balanceBase, actionLabel);
    await refreshMatches();
  } catch (e) {
    logEvent(actionLabel, false, { match_id: matchId, error: errText(e) });
    setGlobal(`${action} failed: ${errText(e)}`, "err");
    recordDelta(action, before, state.balanceBase, `${actionLabel} (rejected)`);
  } finally { setBusy(false); }
}

async function refreshGrantStatus() {
  if (!state.client) return;
  try {
    const doc = await state.client.getMemberDelegation();
    const grants = (doc.grants ?? []).filter((g) => g.contract_id === CONTRACT && g.grantee === AGENT_DID);
    const summary = grants.map((g) => ({ grantee: g.grantee, contract_id: g.contract_id, function: g.function, scopes: g.scopes, allowed_hosts: g.allowed_hosts, window: g.window }));
    $("grant-status").textContent = JSON.stringify({ contract: CONTRACT, agent: AGENT_DID, grants: summary, has_match_check_grant: summary.some((g) => g.function === "match_check") }, null, 2);
    logEvent("getMemberDelegation", true, { grants: summary });
    return summary;
  } catch (e) {
    $("grant-status").textContent = JSON.stringify({ error: errText(e) }, null, 2);
    logEvent("getMemberDelegation", false, { error: errText(e) });
    return null;
  }
}

async function grantAgent() {
  if (state.busy) return;
  setBusy(true);
  const before = state.balanceBase;
  try {
    const now = Math.floor(Date.now() / 1000);
    const window = { valid_from_secs: now, valid_until_secs: now + 7 * 86400 };
    const grant = { grantee: AGENT_DID, contract_id: CONTRACT, function: "match_check", scopes: [], allowed_hosts: [], window };
    const res = await state.client.updateMemberDelegation(grant);
    logEvent("grant", true, { grant, result: res });
    setGlobal(`Agent grant written: exactly match_check, expires ${new Date(window.valid_until_secs * 1000).toISOString()}.`, "ok");
    const stamp = $("revoke-stamp");
    if (stamp) stamp.classList.add("hidden");
    setDossier("GRANT ACTIVE");
    await refreshGrantStatus();
    await refreshBalance();
    recordDelta("grant", before, state.balanceBase, "grant match_check 7d");
  } catch (e) {
    logEvent("grant", false, { error: errText(e) });
    setGlobal(`Grant failed: ${errText(e)}`, "err");
    recordDelta("grant", before, state.balanceBase, "grant (rejected)");
  } finally { setBusy(false); }
}

async function revokeAgent() {
  if (state.busy) return;
  setBusy(true);
  const before = state.balanceBase;
  try {
    await state.client.removeMemberDelegationGrants([{ grantee: AGENT_DID, contract_id: CONTRACT }]);
    logEvent("revoke", true, { grantee: AGENT_DID, contract_id: CONTRACT });
    setGlobal("Agent grant revoked for this contract. Other contracts' grants are untouched.", "ok");
    const stamp = $("revoke-stamp");
    if (stamp) { stamp.textContent = "REVOKED"; stamp.classList.remove("hidden"); }
    setDossier("REVOKED");
    await refreshGrantStatus();
    await refreshBalance();
    recordDelta("revoke", before, state.balanceBase, "revoke grant");
  } catch (e) {
    logEvent("revoke", false, { error: errText(e) });
    setGlobal(`Revoke failed: ${errText(e)}`, "err");
    recordDelta("revoke", before, state.balanceBase, "revoke (rejected)");
  } finally { setBusy(false); }
}

async function loadDashboard() {
  try {
    const r = await fetch("/dashboard.json", { cache: "no-store" });
    if (!r.ok) throw new Error(`dashboard.json status ${r.status}`);
    const d = await r.json();
    const t = d.traction || {};
    const c = d.internal_controlled || {};
    const boxes = [
      ["External verified matches", t.external_verified_matches ?? 0],
      ["External completed attestations", t.external_completed_attestations ?? 0],
      ["External active agent grants", t.external_active_agent_grants ?? 0],
      ["External registered testers", t.external_registered_testers ?? 0],
    ];
    const ms = d.cost_credits?.measured_summary || {};
    const num = (v) => (typeof v === "number" ? (Math.round(v * 100) / 100).toFixed(2) : "n/a");
    const updatedIso = d.generated_at && !Number.isNaN(new Date(d.generated_at).getTime())
      ? new Date(d.generated_at).toISOString()
      : "unknown";
    const costRows = [
      ["Store profile (avg)", ms.store_profile?.avg_credits],
      ["match_check non-match", ms.match_check_nonmatch?.credits],
      ["match_check reciprocal match", ms.match_check_reciprocal_match?.credits],
      ["Consent (avg)", ms.consent?.avg_credits],
      ["Share contact (avg)", ms.share_contact_success?.avg_credits],
      ["Reveal available (avg)", ms.get_share_available_reveal?.avg_credits],
      ["Attest (avg)", ms.attest?.avg_credits],
      ["Grant match_check 7d", ms.agent_grant_7d?.credits],
      ["Revoke grant", ms.agent_revoke?.credits],
      ["Owner entryGet (avg)", ms.owner_entryGet_each?.avg_credits],
      ["Deploy v0.2 total", ms.deploy_v0_2_total?.credits],
    ];
    $("dashboard").innerHTML = `
      <div class="ledger-head">
        <div>
          <span class="meta-label">EXTERNAL TRACTION / HONEST ZERO</span>
          <p class="note ledger-intro">External counts are measured/observed zeros: no external users have been onboarded, contacted, or claimed as traction. Internal controlled DID evidence is separate below and excluded from traction.</p>
        </div>
        <div class="ledger-stamps">
          <span class="ledger-contract">CONTRACT ID ${esc(d.contract_id ?? "1345")} · VERSION ${esc(d.contract_version ?? "0.2.0")} · MAP ${esc(d.map ?? "tester_v1")}</span>
          <span class="ledger-updated" data-testid="dashboard-updated"><span class="meta-label">LAST UPDATED</span><strong>${esc(updatedIso)}</strong></span>
        </div>
      </div>
      <div class="ledger-grid">${boxes.map(([lbl, value]) => `<div class="ledger-cell"><div class="ledger-num" data-testid="dash-num">${esc(value)}</div><div class="ledger-label">${esc(lbl)}</div></div>`).join("")}</div>
      <div class="ledger-two-col">
        <div class="ledger-panel">
          <span class="meta-label">MEASURED COST LEDGER / TESTNET CREDITS</span>
          <table class="cost-table">
            <tbody>${costRows.map(([lbl, value]) => `<tr><td>${esc(lbl)}</td><td>${esc(num(value))}</td></tr>`).join("")}</tbody>
          </table>
          <p class="micro">Measured testnet credits; 1 credit = 1,000,000 base units. Costs rounded to 2 decimals in this ledger; full precision is preserved in Raw aggregate JSON below. Costs vary per call. Testnet credits are not money.</p>
        </div>
        <div class="controlled-ledger" data-testid="controlled-separate">
          <span class="meta-label">CONTROLLED SEPARATION / EXCLUDED FROM TRACTION</span>
          <strong>Controlled DID (excluded from traction)</strong>
          <div><code>${esc(c.did || CONTROLLED_DID)}</code></div>
          <div>verified matches: <strong>${esc(c.verified_matches ?? 0)}</strong> · completed two-party attestations: <strong>${esc(c.completed_attestations ?? 0)}</strong> · excluded: <strong>${esc(String(c.excluded_from_traction ?? true))}</strong></div>
          <div>role: <strong>${esc(c.role || "controlled DID used only for testnet e2e")}</strong></div>
          <p class="micro">${esc(c.note || "Controlled evidence is separate from traction and never counted as external traction.")}</p>
        </div>
      </div>
      <details><summary>Raw aggregate JSON</summary><pre class="mono">${esc(JSON.stringify(d, null, 2))}</pre></details>`;
    logEvent("dashboard", true, { generated_at: d.generated_at });
  } catch (e) {
    $("dashboard").innerHTML = `<div class="state-panel state-error" data-state="error"><span class="state-title">DASHBOARD / UNAVAILABLE</span><p>Dashboard unavailable: ${esc(errText(e))}</p></div>`;
  }
}

$("btn-connect").addEventListener("click", connect);
$("key-input").addEventListener("keydown", (e) => { if (e.key === "Enter") connect(); });
$("key-input").addEventListener("input", () => {
  const status = $("auth-status");
  if (status && status.classList.contains("err")) {
    status.textContent = "";
    status.className = "status";
  }
  setAuthInvalid(false);
  setAuthLive("");
});
$("btn-disconnect").addEventListener("click", disconnect);
$("btn-store").addEventListener("click", storeProfile);
$("btn-list").addEventListener("click", loadTesters);
$("btn-matches").addEventListener("click", refreshMatches);
$("btn-grant").addEventListener("click", grantAgent);
$("btn-revoke").addEventListener("click", revokeAgent);
$("btn-grant-status").addEventListener("click", refreshGrantStatus);
loadDashboard();
