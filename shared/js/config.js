// Ava/Romyfon V1.10 – gemeinsame Einstellungen. EINE App für beide iPads:
// wer man ist (ava/romy), wird beim Einrichten gewählt („Wer bist du?“) und
// im localStorage gespeichert. Ein Wechsel lädt die Seite neu.
export const VERSION = "V1.21";
export const APP_NAME = "Ava/Romyfon";

const P = "avaromyfon"; // eigene Schlüssel (alte Apps nutzen avafon-/romyfon-)
export const STORAGE_CODE = `${P}-family-code`;
export const STORAGE_DEVICE = `${P}-device-id`;
export const STORAGE_IDENTITY = `${P}-identity`;
export const MEDIA_CACHE = `${P}-media-v1.21`;

export const NAMES = { ava: "Ava", romy: "Romy" };

function readIdentity() {
  try {
    const v = localStorage.getItem(STORAGE_IDENTITY);
    return v === "ava" || v === "romy" ? v : null;
  } catch {
    return null;
  }
}

const me = typeof window !== "undefined" ? readIdentity() : null;
const other = me ? (me === "ava" ? "romy" : "ava") : null;
export const SIDE = Object.freeze({
  me,
  other,
  app: APP_NAME,
  meName: me ? NAMES[me] : "",
  otherName: other ? NAMES[other] : "",
});

export function setIdentity(side) {
  localStorage.setItem(STORAGE_IDENTITY, side);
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
