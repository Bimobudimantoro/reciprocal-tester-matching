// Key-format validation, error classification, and universal error scrubbing.
export const KEY_FORMAT_RE = /^0x[0-9a-fA-F]{64}$/;
export const REDACTED = "[redacted]";
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const rawErrText = (e) => {
  if (e === null || e === undefined) return "";
  if (typeof e === "string") return e;
  const parts = [];
  if (e?.name) parts.push(e.name);
  if (e?.status) parts.push(`status=${e.status}`);
  if (e?.message) parts.push(e.message);
  if (parts.length) return parts.join(": ");
  try { return JSON.stringify(e); } catch { return String(e); }
};

export const scrubKeyLike = (text, key = "") => {
  let s = String(text ?? "");
  if (key) {
    const body = String(key).replace(/^0x/i, "");
    for (const frag of [String(key), body, body.toLowerCase(), body.toUpperCase()]) {
      if (frag && frag.length >= 4) s = s.split(frag).join(REDACTED);
    }
  }
  s = s.replace(/0x[0-9a-fA-F]{4,}/g, REDACTED);
  s = s.replace(/\b[0-9a-fA-F]{8,}\b/g, REDACTED);
  s = s.replace(/\b[A-Za-z0-9_-]{32,}\b/g, REDACTED);
  s = s.replace(/\b(prefix|suffix)\s*[:=]?\s*[0-9a-zA-Z]{2,}/gi, `$1 ${REDACTED}`);
  s = s.replace(/\b(sha(?:-?256)?|hash|digest)\s*[:=]?\s*\S+/gi, `$1 ${REDACTED}`);
  s = s.replace(/\b(length|len|size)\s*[:=]?\s*\d+\b/gi, `$1 ${REDACTED}`);
  s = s.replace(/\b\d+\s*[- ]?(chars?|characters?|bytes?|hex)\b/gi, REDACTED);
  return s;
};

export const errText = (e, key = "") => scrubKeyLike(rawErrText(e), key) || "unknown error";

export const validateKeyFormat = (raw) => {
  const key = String(raw ?? "").trim();
  if (!key) return { ok: false, reason: "empty" };
  if (!KEY_FORMAT_RE.test(key) || /^0x0{64}$/i.test(key)) return { ok: false, reason: "format" };
  return { ok: true, key };
};

export const classifyConnectError = (e) => {
  const status = Number(e?.status || e?.statusCode || 0);
  const raw = rawErrText(e).toLowerCase();
  if (status === 401 || status === 403 || /unauthori[sz]ed|forbidden|auth(?:entication)? (?:failed|rejected|denied|error)|invalid (?:api |developer )?key|invalid signature|signature (?:invalid|verification failed)|\b401\b|\b403\b|jwt|token (?:invalid|expired)/.test(raw)) return "auth";
  if (status >= 500 || /failed to fetch|networkerror|network error|load failed|fetch failed|timed? ?out|timeout|econn|enotfound|eai_again|socket|proxy unavailable|\b502\b|\b503\b|\b504\b|\b429\b|rate limit|offline|abort/.test(raw)) return "network";
  return "unknown";
};
