// Ava/Romyfon V1.25 – gemeinsame Einstellungen. EINE App für beide iPads:
// wer man ist (ava/romy), wird beim ersten Einrichten gewählt („Wer bist du?“)
// und bleibt fest (localStorage + IndexedDB). Kein Wechsel in der App.
export const VERSION = "V1.25";
export const APP_NAME = "Ava/Romyfon";

const P = "avaromyfon"; // eigene Schlüssel (alte Apps nutzen avafon-/romyfon-)
export const STORAGE_CODE = `${P}-family-code`;
export const STORAGE_DEVICE = `${P}-device-id`;
export const STORAGE_IDENTITY = `${P}-identity`;
export const STORAGE_GUIDE_INSTALL = `${P}-guide-install`;
export const STORAGE_GUIDE_PERMS = `${P}-guide-perms`;
export const STORAGE_GUIDE_ACCESS = `${P}-guide-access`;
export const MEDIA_CACHE = `${P}-media-v1.25`;

export const NAMES = { ava: "Ava", romy: "Romy" };

const IDB_NAME = `${P}-persist`;
const IDB_STORE = "kv";

function readIdentityLs() {
  try {
    const v = localStorage.getItem(STORAGE_IDENTITY);
    return v === "ava" || v === "romy" ? v : null;
  } catch {
    return null;
  }
}

function writeIdentityLs(side) {
  try { localStorage.setItem(STORAGE_IDENTITY, side); } catch { /* ignore */ }
}

function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("no idb"));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  try {
    const db = await openIdb();
    try {
      return await new Promise((resolve, reject) => {
        const r = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
        r.onsuccess = () => resolve(r.result ?? null);
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function idbSet(key, val) {
  try {
    const db = await openIdb();
    try {
      await new Promise((resolve, reject) => {
        const r = db.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE).put(val, key);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  } catch {
    /* ignore: localStorage bleibt die erste Quelle */
  }
}

const me = typeof window !== "undefined" ? readIdentityLs() : null;
const other = me ? (me === "ava" ? "romy" : "ava") : null;
export const SIDE = Object.freeze({
  me,
  other,
  app: APP_NAME,
  meName: me ? NAMES[me] : "",
  otherName: other ? NAMES[other] : "",
});

export function setIdentity(side) {
  if (side !== "ava" && side !== "romy") return;
  writeIdentityLs(side);
  idbSet(STORAGE_IDENTITY, side);
}

/** Stellt die Person aus IndexedDB wieder her, falls localStorage leer ist. */
export async function hydrateIdentity() {
  let v = readIdentityLs();
  if (!v) {
    const stored = await idbGet(STORAGE_IDENTITY);
    if (stored === "ava" || stored === "romy") {
      writeIdentityLs(stored);
      return { side: stored, restored: true };
    }
    return { side: null, restored: false };
  }
  idbSet(STORAGE_IDENTITY, v);
  return { side: v, restored: false };
}

export function apiOrigin() {
  if (typeof window !== "undefined" && window.__AVAROMY_API__) return window.__AVAROMY_API__;
  const { protocol, hostname } = location;
  if (hostname === "127.0.0.1" || hostname === "localhost") return `${protocol}//${hostname}:8795`;
  return "https://avaromyfon.muellkuebel.workers.dev";
}

export function normalizeCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function getDeviceId() {
  let id = localStorage.getItem(STORAGE_DEVICE);
  if (!id) {
    id = (crypto.randomUUID && crypto.randomUUID()) || `d-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(STORAGE_DEVICE, id);
  }
  return id;
}
