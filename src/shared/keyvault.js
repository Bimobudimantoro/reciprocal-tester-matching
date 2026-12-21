// IndexedDB storage for the non-secret contact key pair bound to a DID.
// Only the public JWK is ever sent to T3N; the private CryptoKey stays here.
// The T3N developer key is never stored here or anywhere else.

const DB_NAME = "rtm-contact-keys";
const STORE = "keys";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "did" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, mode) {
  return db.transaction(STORE, mode).objectStore(STORE);
}

export async function saveContactKey(did, entry) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const r = tx(db, "readwrite").put({ did, privateKey: entry.privateKey, publicJwk: entry.publicJwk });
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
  db.close();
}

export async function loadContactKey(did) {
  const db = await openDb();
  const value = await new Promise((resolve, reject) => {
    const r = tx(db, "readonly").get(did);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  db.close();
  return value ?? null;
}
