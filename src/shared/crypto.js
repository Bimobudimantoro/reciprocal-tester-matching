// Client-side cryptography for tester profiles and contact reveal.
// Runs in the browser (and in Node tests, where WebCrypto is global).
// The server never sees plaintext contact or private keys.

const te = new TextEncoder();
const td = new TextDecoder();

export function b64u(bytes) {
  let s = "";
  const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(s) {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

function checkFormat(parts, prefix) {
  if (parts[0] !== prefix || !parts.slice(1).every((p) => /^[A-Za-z0-9_-]+$/.test(p))) {
    throw new Error("unsupported envelope format");
  }
}

const PBKDF2_ITERATIONS = 210000;

async function passphraseKey(passphrase, salt, usages) {
  const base = await crypto.subtle.importKey("raw", te.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/** Encrypt the caller's own contact with a user passphrase. */
export async function encryptOwnContact(contact, passphrase) {
  if (!passphrase || passphrase.length < 8) throw new Error("passphrase must be at least 8 characters");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await passphraseKey(passphrase, salt, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(contact));
  return `v1.${b64u(salt)}.${b64u(iv)}.${b64u(ct)}`;
}

export async function decryptOwnContact(envelope, passphrase) {
  const p = String(envelope).split(".");
  checkFormat(p, "v1");
  if (p.length !== 4) throw new Error("not an own-contact envelope");
  const key = await passphraseKey(passphrase, unb64u(p[1]), ["decrypt"]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(p[2]) }, key, unb64u(p[3]));
  return td.decode(pt);
}

export async function generateContactKeyPair(extractable = false) {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, extractable, ["deriveKey", "deriveBits"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  return { publicJwk, privateKey: kp.privateKey, keyPair: kp };
}

export function publicJwkString(publicJwk) {
  return JSON.stringify({ kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y });
}

/** Encrypt contact for a matched recipient using their public P-256 JWK.
 * Envelope: v1.<ephemeral x>.<ephemeral y>.<iv>.<ciphertext>, all base64url. */
export async function encryptContactForRecipient(contact, recipientJwkJson) {
  const jwk = typeof recipientJwkJson === "string" ? JSON.parse(recipientJwkJson) : recipientJwkJson;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) throw new Error("invalid recipient public key");
  const recPub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: recPub }, eph.privateKey, 256);
  const aes = await crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, te.encode(contact));
  const epk = await crypto.subtle.exportKey("jwk", eph.publicKey);
  return `v1.${epk.x}.${epk.y}.${b64u(iv)}.${b64u(ct)}`;
}

export async function decryptSharedContact(envelope, privateKey) {
  const p = String(envelope).split(".");
  checkFormat(p, "v1");
  if (p.length !== 5) throw new Error("not a shared-contact envelope");
  const epk = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: p[1], y: p[2] }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: epk }, privateKey, 256);
  const aes = await crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["decrypt"]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(p[3]) }, aes, unb64u(p[4]));
  return td.decode(pt);
}
