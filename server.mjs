// No-log static server + same-origin T3N testnet reverse proxy.
// - Serves web/dist only.
// - /t3n/* is forwarded to the public T3N testnet node.
// - Never logs requests, headers, bodies, keys, or errors.
// - Never stores or inspects credentials; signing happens in browser WASM.
import http from "node:http";
import https from "node:https";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Runtime environment (non-secret only):
//   PORT — optional; defaults to 8787. Render sets it automatically.
//   HOST — optional; defaults to 0.0.0.0 when PORT is set (hosted), else 127.0.0.1.
// No secret env is required or read by this server. User developer keys stay in
// the browser and are never sent to this server; the dashboard is static JSON.
const PORT_SET = typeof process.env.PORT === "string" && process.env.PORT.length > 0;
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || (PORT_SET ? "0.0.0.0" : "127.0.0.1");
const ROOT = path.resolve("web/dist");
const UPSTREAM = "cn-api.sg.testnet.t3n.terminal3.io";
const MAX_BODY = 256 * 1024;
const PROXY_TIMEOUT_MS = 30_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 120;
const RATE_MAX_POST = 60;
const RATE_BAN_MS = 5 * 60_000;

// Exact SDK transport methods/paths observed in real browser sessions.
const PROXY_ALLOW = new Set(["GET /api/trust-manifest", "GET /status", "GET /api/contracts/current", "POST /api/rpc"]);
const PROXY_METHODS = { "/api/trust-manifest": "GET", "/status": "GET", "/api/contracts/current": "GET", "/api/rpc": "POST" };
const ALLOWED_CONTRACT_NAMES = new Set(["z:761ddd841b74b45e4d44cb31bf470e813b604f77:tester", "tee:authorisations/contracts"]);

function proxyTarget(method, rawUrl) {
  const raw = rawUrl.slice("/t3n".length) || "/";
  if (!raw.startsWith("/") || raw.includes("#") || raw.includes("..")) return { status: 400 };
  const qIdx = raw.indexOf("?");
  const path = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const query = qIdx >= 0 ? raw.slice(qIdx + 1) : "";
  try {
    if (path.includes("%") || new URL(path, "https://proxy.invalid").pathname !== path) return { status: 400 };
  } catch {
    return { status: 400 };
  }
  if (!Object.prototype.hasOwnProperty.call(PROXY_METHODS, path)) return { status: 405 };
  if (PROXY_METHODS[path] !== method) return { status: 405 };
  return { path, query };
}

function queryAllowed(path, query) {
  if (path === "/status") return query === "" || query === "attestation=1";
  if (path === "/api/contracts/current") {
    const sp = new URLSearchParams(query);
    const keys = [...sp.keys()];
    return keys.length === 1 && keys[0] === "name" && ALLOWED_CONTRACT_NAMES.has(sp.get("name")) && !query.includes("&");
  }
  return query === "";
}

// Hop-by-hop + all cookie/authorization headers stripped both directions.
const STRIP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length",
  "accept-encoding", "origin", "referer", "cookie", "set-cookie", "set-cookie2",
  "authorization",
]);

const rateMap = new Map();
function rateCheck(ip, method) {
  const now = Date.now();
  if (rateMap.size > 5000) {
    for (const [k, v] of rateMap) {
      if (v.resetAt <= now && v.banUntil <= now) rateMap.delete(k);
    }
  }
  const e = rateMap.get(ip);
  if (e && e.banUntil > now) return false;
  if (!e || e.resetAt <= now) {
    rateMap.set(ip, { resetAt: now + RATE_WINDOW_MS, total: 1, post: method === "POST" ? 1 : 0, banUntil: 0 });
    return true;
  }
  e.total++;
  if (method === "POST") e.post++;
  if (e.total > RATE_MAX_REQUESTS || e.post > RATE_MAX_POST) {
    e.banUntil = now + RATE_BAN_MS;
    return false;
  }
  return true;
}

const isProxyPeer = (ip) => {
  if (!ip) return false;
  if (ip === "::1" || ip === "127.0.0.1" || ip.startsWith("127.")) return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip)) return true;
  return false;
};
const clientIp = (req) => {
  let remote = req.socket?.remoteAddress || "";
  if (remote.startsWith("::ffff:")) remote = remote.slice(7);
  if (isProxyPeer(remote)) {
    // Behind a trusted edge (Render/cloudflared), the right-most valid
    // X-Forwarded-For entry is the address appended by that edge. Taking the
    // right-most value stops a visitor from choosing an arbitrary rate-limit key.
    const xff = String(req.headers?.["x-forwarded-for"] || "");
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const ip = parts[i].replace(/^::ffff:/, "");
      if (/^[0-9a-fA-F:.]{3,45}$/.test(ip) && (ip.includes(".") || ip.includes(":"))) return ip;
    }
  }
  return remote || "unknown";
};

const REQUEST_ALLOW = new Set(["content-type", "session-id"]);
const RESPONSE_ALLOW = new Set(["content-type", "content-length", "session-id"]);

export function filterRequestHeaders(reqHeaders) {
  const headers = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    const lk = k.toLowerCase();
    if (STRIP.has(lk) || !REQUEST_ALLOW.has(lk) || typeof v !== "string") continue;
    headers[k] = v;
  }
  return headers;
}

// Upstream load-balancer affinity: the T3N edge issues a GCLB cookie tied to the
// backend that holds the SDK session. We never forward upstream set-cookie to
// the browser and never forward visitor cookies. The proxy keeps a bounded,
// in-memory, no-log map session-id -> upstream affinity cookie and sends that
// cookie back upstream only for the matching SDK session.
const affinity = new Map();
const AFFINITY_MAX = 2000;
const AFFINITY_TTL_MS = 30 * 60_000;
function extractAffinityCookie(setCookie) {
  if (!setCookie) return "";
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr.map((c) => String(c).split(";")[0].trim()).filter((c) => /^GCLB="/.test(c)).join("; ");
}
function rememberAffinity(sid, setCookie) {
  const cookie = extractAffinityCookie(setCookie);
  if (!sid || !cookie) return;
  if (affinity.size >= AFFINITY_MAX) {
    const now = Date.now();
    for (const [k, v] of affinity) if (v.expiresAt <= now) affinity.delete(k);
    if (affinity.size >= AFFINITY_MAX) affinity.delete(affinity.keys().next().value);
  }
  affinity.set(sid, { cookie, expiresAt: Date.now() + AFFINITY_TTL_MS });
}
function affinityCookie(sid) {
  if (!sid) return "";
  const e = affinity.get(sid);
  if (!e) return "";
  if (e.expiresAt <= Date.now()) { affinity.delete(sid); return ""; }
  return e.cookie;
}

export function filterResponseHeaders(upHeaders) {
  const outHeaders = {};
  for (const [k, v] of Object.entries(upHeaders)) {
    const lk = k.toLowerCase();
    if ((STRIP.has(lk) && lk !== "content-length") || !RESPONSE_ALLOW.has(lk)) continue;
    if (typeof v === "string" || Array.isArray(v)) outHeaders[k] = v;
  }
  return outHeaders;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

function securityHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'");
}

function deny(res, status, text) {
  if (res.headersSent) { try { res.end(); } catch {} return; }
  securityHeaders(res);
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
}

function proxy(req, res) {
  const ip = clientIp(req);
  if (!rateCheck(ip, req.method)) {
    securityHeaders(res);
    res.setHeader("Retry-After", String(Math.ceil(RATE_BAN_MS / 1000)));
    res.writeHead(429, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("rate limited");
    return;
  }
  const parsed = proxyTarget(req.method, req.url);
  if (parsed.status) return deny(res, parsed.status, parsed.status === 405 ? "proxy method/path not allowed" : "bad proxy path/query");
  if (!queryAllowed(parsed.path, parsed.query)) {
    return deny(res, 400, "bad proxy path/query");
  }
  if (!PROXY_ALLOW.has(`${req.method} ${parsed.path}`)) {
    return deny(res, 405, "proxy method/path not allowed");
  }
  if (req.method === "POST" && !/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) {
    return deny(res, 415, "json content-type required");
  }

  const chunks = [];
  let size = 0;
  let tooLarge = false;
  let failed = false;
  req.on("data", (c) => {
    if (tooLarge || failed) return;
    size += c.length;
    if (size > MAX_BODY) {
      tooLarge = true;
      chunks.length = 0;
      try { req.resume(); } catch {}
      return;
    }
    chunks.push(c);
  });
  req.on("error", () => {
    failed = true;
    deny(res, 400, "bad request");
  });
  req.on("end", () => {
    if (failed) return;
    if (tooLarge) return deny(res, 413, "payload too large");
    if (req.method === "GET" && size > 0) return deny(res, 400, "GET body not allowed");

    const headers = filterRequestHeaders(req.headers);
    headers.host = UPSTREAM;
    headers["accept-encoding"] = "identity";
    const sidIn = typeof req.headers["session-id"] === "string" ? req.headers["session-id"] : "";
    const affinityHdr = affinityCookie(sidIn);
    if (affinityHdr) headers.cookie = affinityHdr;
    const body = chunks.length ? Buffer.concat(chunks) : null;
    if (body) headers["content-length"] = String(body.length);

    let done = false;
    const upPath = parsed.query ? `${parsed.path}?${parsed.query}` : parsed.path;
    const up = https.request({ host: UPSTREAM, port: 443, method: req.method, path: upPath, headers, timeout: PROXY_TIMEOUT_MS }, (ur) => {
      const sidOut = String(ur.headers["session-id"] || sidIn || "");
      rememberAffinity(sidOut, ur.headers["set-cookie"]);
      const outHeaders = filterResponseHeaders(ur.headers);
      securityHeaders(res);
      res.writeHead(ur.statusCode || 502, outHeaders);
      ur.pipe(res);
      ur.on("error", () => {
        done = true;
        try { res.destroy(); } catch {}
      });
    });
    const fail = () => {
      if (done) return;
      done = true;
      if (!res.headersSent) deny(res, 504, "proxy timeout");
      else { try { res.destroy(); } catch {} }
    };
    up.on("timeout", () => { up.destroy(); fail(); });
    up.on("error", () => {
      if (done) return;
      done = true;
      if (!res.headersSent) deny(res, 502, "proxy unavailable");
      else { try { res.destroy(); } catch {} }
    });
    if (body) up.write(body);
    up.end();
  });
}

async function serveStatic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); res.end(); return; }
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, "http://local").pathname); } catch { res.writeHead(400); res.end(); return; }
  if (rel === "/") rel = "/index.html";
  if (rel === "/healthz") { securityHeaders(res); res.writeHead(200, { "Content-Type": "text/plain" }); res.end("ok"); return; }
  if (rel.split("/").some((p) => p.startsWith("."))) { res.writeHead(404); res.end(); return; }
  const file = path.resolve(ROOT, "." + rel);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error("not file");
    const data = await readFile(file);
    securityHeaders(res);
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Content-Length": String(data.length) });
    if (req.method === "HEAD") res.end(); else res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/t3n" || req.url.startsWith("/t3n/") || req.url.startsWith("/t3n?")) {
    proxy(req, res);
    return;
  }
  serveStatic(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch {} });
});
server.on("clientError", (_err, socket) => { try { socket.destroy(); } catch {} });
export { server, PROXY_ALLOW, MAX_BODY, PROXY_TIMEOUT_MS, RATE_MAX_REQUESTS, RATE_MAX_POST, extractAffinityCookie, rememberAffinity, affinityCookie };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST);
}
