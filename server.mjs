// No-log static server + same-origin T3N testnet reverse proxy.
// - Serves web/dist only.
// - /t3n/* is forwarded to the public T3N testnet node.
// - Never logs requests, headers, bodies, keys, or errors.
// - Never stores or inspects credentials; signing happens in browser WASM.
import http from "node:http";
import https from "node:https";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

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
const MAX_BODY = 4 * 1024 * 1024;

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

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length", "accept-encoding", "origin", "referer"]);

function securityHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'");
}

function proxy(req, res) {
  const upPath = req.url.slice("/t3n".length) || "/";
  const chunks = [];
  let size = 0;
  let aborted = false;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY) { aborted = true; req.destroy(); return; }
    chunks.push(c);
  });
  req.on("error", () => { if (!res.headersSent) { securityHeaders(res); res.writeHead(400); res.end(); } });
  req.on("end", () => {
    if (aborted) return;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!HOP.has(k.toLowerCase()) && typeof v === "string") headers[k] = v;
    }
    headers.host = UPSTREAM;
    headers["accept-encoding"] = "identity";
    const body = chunks.length ? Buffer.concat(chunks) : null;
    if (body) headers["content-length"] = String(body.length);
    const up = https.request({ host: UPSTREAM, port: 443, method: req.method, path: upPath, headers, timeout: 90000 }, (ur) => {
      const outHeaders = {};
      for (const [k, v] of Object.entries(ur.headers)) {
        if (HOP.has(k.toLowerCase()) && k.toLowerCase() !== "content-length") continue;
        if (typeof v === "string" || Array.isArray(v)) outHeaders[k] = v;
      }
      securityHeaders(res);
      res.writeHead(ur.statusCode || 502, outHeaders);
      ur.pipe(res);
      ur.on("error", () => res.destroy());
    });
    up.on("timeout", () => up.destroy());
    up.on("error", () => {
      if (!res.headersSent) { securityHeaders(res); res.writeHead(502, { "Content-Type": "text/plain" }); }
      res.end("proxy unavailable");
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
    if (req.method === "OPTIONS") { securityHeaders(res); res.writeHead(204); res.end(); return; }
    proxy(req, res);
    return;
  }
  serveStatic(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch {} });
});
server.on("clientError", (_err, socket) => { try { socket.destroy(); } catch {} });
server.listen(PORT, HOST);
