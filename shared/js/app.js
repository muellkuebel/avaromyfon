// Ava/Romyfon V1.27 – eine App für beide iPads. Wer man ist (ava/romy),
// wird beim Einrichten gewählt („Wer bist du?“) und gespeichert (config.js).
//
// Bedienung (Kleinkind, ~2 Jahre): Übersicht mit Telefon, Malen und Zuordnen.
// Im Telefon: Foto antippen = anrufen. Klingelt es (auch in den anderen Apps),
// ist der ganze Bildschirm „Annehmen“. Zurück: Knopf oben links.
// Einstellungen: in der Übersicht den Namen 3 Sekunden gedrückt halten.
//
// Übernommen aus Hannafon V1.12: Signalisierung mit ping/pong + Warteschlange,
// erneute Zustellung eines klingelnden Anrufs (Push → App öffnet), geteilter
// entsperrter AudioContext + Keep-Alive, „Tippen zum Annehmen“, Kamera-Prime
// beim ersten Tippen, Bildschirm-Wachhalten, randloses Layout (100dvh,
// viewport-fit=cover, --ios-gap, Neu-Layout beim Drehen).
import { SIDE, VERSION, APP_NAME, NAMES, STORAGE_CODE, STORAGE_GUIDE_INSTALL, STORAGE_GUIDE_PERMS, STORAGE_GUIDE_ACCESS, normalizeCode, getDeviceId, setIdentity, hydrateIdentity } from "./config.js";
import {
  auth,
  loadConfig,
  mediaUrl,
  clearMediaCache,
  postSubscribe,
  postUnsubscribe,
  postPushTest,
  urlBase64ToUint8Array,
} from "./api.js";
import { Signaling } from "./signaling.js";
import {
  getLocalStream,
  createPeer,
  addIce,
  flushIce,
  stopStream,
  closePeer,
  applySendCaps,
  primeMediaPermission,
  refreshMediaPermissionState,
} from "./webrtc.js";
import {
  bindAudioUnlock,
  unlockAudio,
  startRingtone,
  stopRingtone,
  isRingAudible,
  setKeepAliveAllowed,
  setCallActive,
  audioDebug,
  audioContextState,
  startRemoteAudioFallback,
  stopRemoteAudioFallback,
} from "./audio.js";

const $ = (id) => document.getElementById(id);
const ui = {
  app: $("app"),
  screens: {
    loading: $("screen-loading"),
    code: $("screen-code"),
    home: $("screen-home"),
    incoming: $("screen-incoming"),
    call: $("screen-call"),
    pick: $("screen-pick"),
    hub: $("screen-hub"),
    "guide-install": $("screen-guide-install"),
    "guide-perms": $("screen-guide-perms"),
    "guide-access": $("screen-guide-access"),
  },
  hubHello: $("hub-hello"),
  tilePhone: $("tile-phone"),
  tilePhoneImg: $("tile-phone-img"),
  tilePhoneLabel: $("tile-phone-label"),
  tilePhoneBadge: $("tile-phone-badge"),
  tileMalen: $("tile-malen"),
  tileZuordnen: $("tile-zuordnen"),
  btnHome: $("btn-home"),
  shellBar: $("shell-bar"),
  shellBarTitle: $("shell-bar-title"),
  stageApps: $("stage-apps"),
  frames: { malen: $("frame-malen"), zuordnen: $("frame-zuordnen") },
  pickImgs: { ava: $("pick-img-ava"), romy: $("pick-img-romy") },
  pickCards: [$("pick-ava"), $("pick-romy")],
  btnPickCancel: $("btn-pick-cancel"),
  btnIdentity: $("btn-identity"),
  sheetMeta: $("sheet-meta"),
  stOtherLabel: $("st-other-label"),
  otherSleepText: $("other-sleep-text"),
  nightTitle: $("night-title"),
  codeForm: $("code-form"),
  codeInput: $("code-input"),
  codeError: $("code-error"),
  codeInstallHint: $("code-install-hint"),
  photoBtn: $("photo-btn"),
  homeStatus: $("home-status"),
  photos: [$("photo-home"), $("photo-incoming"), $("photo-call")],
  incomingTitle: $("incoming-title"),
  ringHint: $("ring-hint"),
  btnDecline: $("btn-decline"),
  remoteVideo: $("remote-video"),
  localVideo: $("local-video"),
  callStatus: $("call-status"),
  btnHangup: $("btn-hangup"),
  hotspot: $("hub-settings-hotspot"),
  settingsProgress: $("settings-progress"),
  sheet: $("settings-sheet"),
  stConn: $("st-conn"),
  stOther: $("st-other"),
  stPush: $("st-push"),
  installHint: $("install-hint"),
  btnNotify: $("btn-notify"),
  btnPushTest: $("btn-push-test"),
  btnReset: $("btn-reset"),
  btnSettingsClose: $("btn-settings-close"),
  toast: $("toast"),
  btnSleep: $("btn-sleep"),
  night: $("night"),
  otherSleep: $("other-sleep"),
  dockHome: $("dock-home"),
  dockIncoming: $("dock-incoming"),
  dockCall: $("dock-call"),
  pulse: $("pulse"),
  localVideoEl: $("local-video"),
};

const OTHER_NAME = SIDE.otherName;
const OUTGOING_RING_MS = 60000; // danach legt der Anrufer von selbst auf
const EXPECT_INCOMING_MS = 8000;

const state = {
  screen: "loading",
  code: null,
  config: null,
  photoUrls: {}, // { landscape, portrait }
  photoMeta: {}, // { landscape: {w,h,focus}, portrait: {...} }
  orient: null,
  signaling: new Signaling(),
  pc: null,
  localStream: null,
  remoteStream: null,
  inCall: false, // Anruf läuft (ausgehend oder angenommen)
  outgoing: false,
  connected: false,
  callId: null,
  peerDevice: null,
  pending: null, // eingehend: { offer, fromDevice, callId, ice: [] }
  pendingIce: [],
  expectIncoming: null,
  otherOnline: null,
  outgoingTimer: null,
  failTimer: null,
  lastTap: 0,
  sleep: { ava: false, romy: false }, // V1.01 Schlummermodus (vom Worker)
  part: "hub", // V1.20: hub | home | malen | zuordnen (unter einem Anruf-Overlay)
  malenRailsOpen: false,
};

const ME_NAME = SIDE.meName;

// V1.10: Texte für die gewählte Person einsetzen (eine App für beide iPads).
function applyIdentityTexts() {
  if (!SIDE.me) return;
  for (const img of ui.photos) img.alt = OTHER_NAME;
  ui.photoBtn.setAttribute("aria-label", `${OTHER_NAME} anrufen`);
  ui.otherSleepText.textContent = `${OTHER_NAME} schläft`;
  ui.nightTitle.textContent = `Gute Nacht, ${ME_NAME}`;
  ui.incomingTitle.textContent = `${OTHER_NAME} ruft an`;
  ui.screens.incoming.setAttribute("aria-label", `${OTHER_NAME} ruft an. Tippen zum Annehmen.`);
  ui.sheetMeta.textContent = `${APP_NAME} ${VERSION} · ${ME_NAME}s iPad · ruft ${OTHER_NAME} an`;
  ui.stOtherLabel.textContent = `${OTHER_NAME}s iPad`;
  if (ui.hubHello) ui.hubHello.textContent = ME_NAME ? `Hallo ${ME_NAME}` : "Hallo";
  if (ui.tilePhoneLabel) ui.tilePhoneLabel.textContent = OTHER_NAME ? `${OTHER_NAME} anrufen` : "Telefon";
  if (ui.tilePhone) ui.tilePhone.setAttribute("aria-label", OTHER_NAME ? `${OTHER_NAME} anrufen` : "Telefon");
}
applyIdentityTexts();

// ---------------------------------------------------------------------------
// Bildschirme

function show(el, on) {
  if (!el) return;
  el.hidden = !on;
}

const PARTS = new Set(["hub", "home", "malen", "zuordnen"]);
const OVERLAYS = new Set(["incoming", "call"]);

function openFrame(name) {
  const frame = ui.frames[name];
  if (!frame) return;
  if (!frame.dataset.loaded) {
    frame.src = name === "malen" ? "./apps/malen/index.html" : "./apps/zuordnen/index.html";
    frame.dataset.loaded = "1";
  }
  for (const [k, el] of Object.entries(ui.frames)) el.classList.toggle("is-open", k === name);
  if (name === "malen") observeMalenRails();
}

function showScreen(name) {
  if (PARTS.has(name) || name === "loading" || name === "code" || name === "pick" || name === "guide-install" || name === "guide-perms" || name === "guide-access") state.part = name;
  state.screen = name;
  ui.app.dataset.screen = name;
  ui.app.dataset.part = state.part || "";
  ui.app.classList.toggle("is-in-app", ["home", "malen", "zuordnen"].includes(state.part));
  // Iframes bleiben über #stage-apps unter dem Overlay sichtbar.
  // Telefon-Home wird vom Overlay ersetzt (eigenes Foto), sonst findet
  // der Text-Test die verdeckte Sektion zuerst.
  for (const [k, el] of Object.entries(ui.screens)) {
    if (k === "incoming" || k === "call") show(el, k === name);
    else if (OVERLAYS.has(name)) show(el, false);
    else show(el, k === state.part);
  }
  if (state.part === "malen" || state.part === "zuordnen") openFrame(state.part);
  else {
    for (const el of Object.values(ui.frames)) el.classList.remove("is-open");
  }
  const titles = { home: OTHER_NAME ? `${OTHER_NAME} anrufen` : "Telefon", malen: "Malen", zuordnen: "Zuordnen" };
  if (ui.shellBarTitle) ui.shellBarTitle.textContent = titles[state.part] || "";
  show(ui.shellBar, ["home", "malen", "zuordnen"].includes(state.part));
  setCallActive(name === "call");
  if (name === "home" || name === "incoming" || name === "call" || name === "hub") requestLayout();
  syncHomeBtn();
}

function ownSleeping() {
  return !!(SIDE.me && state.sleep[SIDE.me]);
}

function syncHomeBtn() {
  const hide = ownSleeping() || (state.part === "malen" && state.malenRailsOpen);
  ui.app.classList.toggle("is-home-hidden", hide);
  if (ui.btnHome) {
    ui.btnHome.setAttribute("aria-hidden", hide ? "true" : "false");
    ui.btnHome.tabIndex = hide ? -1 : 0;
  }
}

function observeMalenRails() {
  const frame = ui.frames.malen;
  if (!frame || frame.dataset.railHook === "1") return;
  const attach = () => {
    try {
      const app = frame.contentDocument?.getElementById("app");
      if (!app) return;
      const sync = () => {
        state.malenRailsOpen = app.classList.contains("colors-open") || app.classList.contains("templates-open");
        syncHomeBtn();
      };
      sync();
      new MutationObserver(sync).observe(app, { attributes: true, attributeFilter: ["class"] });
      frame.dataset.railHook = "1";
    } catch {
      /* iframe noch nicht bereit */
    }
  };
  frame.addEventListener("load", attach);
  attach();
}

let toastTimer = null;
function toast(text, ms = 2600) {
  ui.toast.textContent = text;
  show(ui.toast, true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show(ui.toast, false), ms);
}

function goHub() {
  if (!state.config) {
    showCodeOrGuides();
    return;
  }
  showScreen("hub");
}

// Nach einem Anruf zurück in den Teil, der offen war (Malen bleibt im iframe).
function goHome() {
  if (!state.config) {
    showCodeOrGuides();
    return;
  }
  const part = PARTS.has(state.part) ? state.part : "hub";
  showScreen(part);
  if (part === "home") updateHomeStatus();
}

function updateHomeStatus() {
  // Nur ein dezenter Hinweis für Erwachsene, wenn die Verbindung fehlt.
  const offline = state.config && !state.signaling.isOpen() && state.signaling.wanted;
  ui.homeStatus.textContent = offline ? "Keine Verbindung …" : "";
  show(ui.homeStatus, !!offline && state.screen === "home");
}

// ---------------------------------------------------------------------------
// Foto: ganzer Bildschirm, Gesicht mittig (Quer- und Hochformat-Zuschnitt)

function viewSize() {
  const r = ui.app.getBoundingClientRect();
  return { w: r.width || window.innerWidth, h: r.height || window.innerHeight };
}

export function coverPlacement(viewW, viewH, imgW, imgH, focus, target = { x: 0.5, y: 0.45 }) {
  const s = Math.max(viewW / imgW, viewH / imgH);
  const dw = imgW * s;
  const dh = imgH * s;
  let left = viewW * target.x - focus.x * dw;
  let top = viewH * target.y - focus.y * dh;
  left = Math.min(0, Math.max(viewW - dw, left));
  top = Math.min(0, Math.max(viewH - dh, top));
  return { left, top, width: dw, height: dh };
}

function placePhotos() {
  if (!state.photoUrls.landscape) return;
  const { w, h } = viewSize();
  if (!w || !h) return;
  const orient = w >= h ? "landscape" : "portrait";
  const meta = state.photoMeta[orient];
  const url = state.photoUrls[orient];
  state.orient = orient;
  const p = coverPlacement(w, h, meta.w, meta.h, meta.focus);
  for (const img of ui.photos) {
    if (img.getAttribute("src") !== url) img.src = url;
    img.dataset.orient = orient;
    img.style.setProperty("--focus-x", `${meta.focus.x * 100}%`);
    img.style.setProperty("--focus-y", `${meta.focus.y * 100}%`);
    img.style.left = `${p.left}px`;
    img.style.top = `${p.top}px`;
    img.style.width = `${p.width}px`;
    img.style.height = `${p.height}px`;
    img.classList.add("is-placed");
  }
  // V1.03: Gesicht in Bildschirmkoordinaten (#app) – Texte bleiben draußen.
  const fb = meta.faceBox;
  state.faceRect = {
    l: p.left + fb.x0 * p.width,
    t: p.top + fb.y0 * p.height,
    r: p.left + fb.x1 * p.width,
    b: p.top + fb.y1 * p.height,
  };
  if (ui.pulse) {
    ui.pulse.style.left = `${p.left + meta.focus.x * p.width}px`;
    ui.pulse.style.top = `${p.top + meta.focus.y * p.height}px`;
  }
  layoutDocks();
  updateHubTile();
}

function updateHubTile() {
  const img = ui.tilePhoneImg;
  if (!img || !state.photoUrls.landscape) return;
  const orient = state.orient || (viewSize().w >= viewSize().h ? "landscape" : "portrait");
  const url = state.photoUrls[orient] || state.photoUrls.landscape;
  if (img.getAttribute("src") !== url) img.src = url;
  const otherAsleep = !!(SIDE.other && state.sleep[SIDE.other]);
  if (ui.tilePhone) {
    ui.tilePhone.classList.toggle("is-other-sleeping", otherAsleep);
    const label = otherAsleep
      ? (OTHER_NAME ? `${OTHER_NAME} schläft` : "schläft")
      : (OTHER_NAME ? `${OTHER_NAME} anrufen` : "Telefon");
    if (ui.tilePhoneLabel) ui.tilePhoneLabel.textContent = label;
    ui.tilePhone.setAttribute("aria-label", label);
  }
  placeTileBadge();
}

function coverFaceRect(artW, artH, imgW, imgH, fx, fy, fb) {
  const s = Math.max(artW / imgW, artH / imgH);
  const dw = imgW * s, dh = imgH * s;
  const left = fx * (artW - dw);
  const top = fy * (artH - dh);
  return {
    l: left + fb.x0 * dw,
    t: top + fb.y0 * dh,
    r: left + fb.x1 * dw,
    b: top + fb.y1 * dh,
  };
}

function rectsOverlap(a, b, gap = 0) {
  return a.l < b.r + gap && a.r > b.l - gap && a.t < b.b + gap && a.b > b.t - gap;
}

// V1.25: Hörer bleibt oben rechts. object-position schiebt das Gesicht aus der Ecke.
function tileFocusForBadge(artW, artH, imgW, imgH, focus, fb, badgeRect, gap = 8) {
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const faceAt = (x, y) => coverFaceRect(artW, artH, imgW, imgH, x, y, fb);
  const visibleScore = (f) => {
    const visW = Math.min(f.r, artW) - Math.max(f.l, 0);
    const visH = Math.min(f.b, artH) - Math.max(f.t, 0);
    const faceW = Math.max(1, f.r - f.l), faceH = Math.max(1, f.b - f.t);
    return (Math.max(0, visW) / faceW) * (Math.max(0, visH) / faceH);
  };
  let fx = clamp01(focus.x ?? 0.5), fy = clamp01(focus.y ?? 0.45);
  if (!rectsOverlap(faceAt(fx, fy), badgeRect, gap)) return { x: fx, y: fy };
  const steps = 24;
  let best = null;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const x = i / steps, y = j / steps;
      const f = faceAt(x, y);
      const vis = visibleScore(f);
      if (vis < 0.68) continue;
      const clear = !rectsOverlap(f, badgeRect, gap);
      const dist = (x - fx) ** 2 + (y - fy) ** 2;
      const overlap = Math.max(0, Math.min(f.r, badgeRect.r + gap) - Math.max(f.l, badgeRect.l - gap))
        * Math.max(0, Math.min(f.b, badgeRect.b + gap) - Math.max(f.t, badgeRect.t - gap));
      const score = (clear ? 0 : 1e6) + (clear ? dist : overlap) - vis;
      if (!best || score < best.score) best = { x, y, score, clear, vis };
    }
  }
  return best ? { x: best.x, y: best.y } : { x: fx, y: fy };
}

function tileFaceInArt(artW, artH) {
  const orient = state.orient || (viewSize().w >= viewSize().h ? "landscape" : "portrait");
  const meta = state.photoMeta[orient];
  const fb = meta?.faceBox;
  if (!fb || !meta.w || !meta.h || !artW || !artH) return null;
  const focus = state.tileFocus || meta.focus || { x: 0.5, y: 0.45 };
  return coverFaceRect(artW, artH, meta.w, meta.h, focus.x ?? 0.5, focus.y ?? 0.45, fb);
}

function placeTileBadge() {
  const badge = ui.tilePhoneBadge;
  const img = ui.tilePhoneImg;
  const art = img?.closest(".tile-art") || badge?.parentElement;
  if (!badge || !art) return;
  const artW = art.clientWidth, artH = art.clientHeight;
  if (!artW || !artH) return;
  // Immer oben rechts (CSS), nie verschieben.
  badge.style.left = "";
  badge.style.top = "";
  badge.style.right = "";
  badge.style.bottom = "";
  const orient = state.orient || (viewSize().w >= viewSize().h ? "landscape" : "portrait");
  const meta = state.photoMeta[orient];
  const focus = meta?.focus || { x: 0.5, y: 0.45 };
  if (meta?.faceBox && meta.w && meta.h) {
    const br = badge.getBoundingClientRect();
    const ar = art.getBoundingClientRect();
    const badgeRect = { l: br.left - ar.left, t: br.top - ar.top, r: br.right - ar.left, b: br.bottom - ar.top };
    state.tileFocus = tileFocusForBadge(artW, artH, meta.w, meta.h, focus, meta.faceBox, badgeRect, 8);
  } else {
    state.tileFocus = { x: focus.x, y: focus.y };
  }
  if (img && state.tileFocus) img.style.objectPosition = `${state.tileFocus.x * 100}% ${state.tileFocus.y * 100}%`;
}

// ---------------------------------------------------------------------------
// V1.03 Text-Dock: alle Texte (… wird angerufen, Verbinden …, … ruft an,
// Tippen zum Annehmen, … schläft, Hinweise) liegen garantiert neben dem
// Gesicht: unten (neben/über den Knöpfen) oder oben, notfalls kleiner.

const DOCK_SCALES = [1, 0.86, 0.74, 0.62, 0.52];
let insetProbe = null;
function insets() {
  if (!insetProbe) {
    insetProbe = document.createElement("div");
    insetProbe.setAttribute("aria-hidden", "true");
    insetProbe.style.cssText =
      "position:absolute;left:0;top:0;width:0;visibility:hidden;pointer-events:none;" +
      "height:var(--bar-h,0px);padding-bottom:calc(var(--safe-b,0px) + var(--ios-gap,0px))";
    ui.app.appendChild(insetProbe);
  }
  const cs = getComputedStyle(insetProbe);
  return { top: parseFloat(cs.height) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
}

function relRect(el) {
  const r = el.getBoundingClientRect();
  const a = ui.app.getBoundingClientRect();
  return { l: r.left - a.left, t: r.top - a.top, r: r.right - a.left, b: r.bottom - a.top };
}

function shownRect(el) {
  if (!el || el.hidden || el.closest("[hidden]")) return null;
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return null;
  const r = relRect(el);
  return r.r - r.l > 0 && r.b - r.t > 0 ? r : null;
}

function hits(a, b, m = 0) {
  return a.l < b.r + m && a.r > b.l - m && a.t < b.b + m && a.b > b.t - m;
}

function overlapArea(a, b) {
  const w = Math.min(a.r, b.r) - Math.max(a.l, b.l);
  const h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  return w > 0 && h > 0 ? w * h : 0;
}

function faceVisibleOn(screen) {
  if (!state.faceRect) return false;
  if (screen === "home") return !state.sleep[SIDE.me];
  if (screen === "incoming") return true;
  if (screen === "call") return !ui.screens.call.classList.contains("is-connected");
  return false;
}

function obstaclesOn(screen) {
  const els = {
    home: [ui.btnSleep],
    incoming: [ui.btnDecline],
    call: [ui.btnHangup, ui.localVideoEl],
  }[screen] || [];
  const out = els.map(shownRect).filter(Boolean);
  out.push({ l: 0, t: 0, r: 96, b: 96 + insets().top }); // versteckte Einstellungs-Ecke
  return out;
}

function dockCandidates(screen, w, h, obstacles, forToast) {
  const ins = insets();
  const bottomGap = 36 + ins.bottom;
  const topGap = 22 + ins.top;
  const lower = obstacles.filter((o) => o.b > h * 0.6);
  const upper = obstacles.filter((o) => o.t < h * 0.4);
  const cx = w / 2;
  const sideHalf = (list) => {
    // Halbe Breite, die mittig zwischen seitlichen Knöpfen frei bleibt.
    let half = cx - 24;
    for (const o of list) {
      if (o.l > cx) half = Math.min(half, o.l - cx - 18);
      else if (o.r < cx) half = Math.min(half, cx - o.r - 18);
      else return 0; // Knopf in der Mitte
    }
    return half;
  };
  const halfLow = sideHalf(lower);
  const halfTop = sideHalf(upper);
  const lowTop = lower.length ? Math.min(...lower.map((o) => o.t)) : h;
  const c = [];
  const bottomSide = halfLow > 140 ? [{ bottom: bottomGap, max: 2 * halfLow }] : [];
  const above = [{ bottom: h - lowTop + 16, max: w - 48 }];
  const top = halfTop > 140 ? [{ top: topGap, max: 2 * halfTop }] : [];
  const landscape = w > h;
  const withRow = (list) => (screen === "incoming" && landscape && !forToast ? [...list.map((x) => ({ ...x, row: true })), ...list] : list);
  if (forToast) c.push(...top, ...above, ...bottomSide);
  else c.push(...withRow(bottomSide), ...above, ...withRow(top));
  return c;
}

function placeOne(el, screen, extraAvoid, forToast) {
  if (!el) return null;
  el.classList.remove("is-placed");
  const anyText = (el.textContent || "").trim() && !el.hidden && [...el.children].some((ch) => !ch.hidden) ||
    (forToast && !el.hidden && el.textContent.trim());
  if (!anyText) {
    el.classList.add("is-placed");
    return null;
  }
  const { w, h } = viewSize();
  const face = faceVisibleOn(screen) ? state.faceRect : null;
  const obstacles = obstaclesOn(screen);
  const avoid = [...obstacles, ...extraAvoid];
  const cands = dockCandidates(screen, w, h, obstacles, forToast);
  const apply = (cand, scale) => {
    el.style.setProperty("--dock-scale", String(scale));
    el.style.maxWidth = `${Math.max(120, cand.max)}px`;
    el.style.top = cand.top != null ? `${cand.top}px` : "auto";
    el.style.bottom = cand.bottom != null ? `${cand.bottom}px` : "auto";
    el.style.left = "50%";
    el.style.transform = "translateX(-50%)";
    el.classList.toggle("is-row", !!cand.row);
    // Messen (unsichtbar, aber mit Layout)
    el.style.visibility = "hidden";
    el.classList.add("is-placed");
    const r = relRect(el);
    el.classList.remove("is-placed");
    el.style.visibility = "";
    return r;
  };
  let best = null;
  for (const scale of DOCK_SCALES) {
    for (const cand of cands) {
      const r = apply(cand, scale);
      const inside = r.l >= -0.5 && r.r <= w + 0.5 && r.t >= -0.5 && r.b <= h + 0.5;
      const faceHit = face ? overlapArea(r, { l: face.l - 10, t: face.t - 10, r: face.r + 10, b: face.b + 10 }) : 0;
      const objHit = avoid.some((o) => hits(r, o, 6));
      if (inside && !faceHit && !objHit) {
        el.classList.add("is-placed");
        el.dataset.dock = `${cand.top != null ? "top" : "bottom"}${cand.row ? "-row" : ""}@${scale}`;
        return r;
      }
      const score = faceHit * 10 + (objHit ? 5000 : 0) + (inside ? 0 : 1e6);
      if (!best || score < best.score) best = { cand, scale, score };
    }
  }
  const r = apply(best.cand, best.scale);
  el.classList.add("is-placed");
  el.dataset.dock = "fallback";
  return r;
}

let docking = false;
function layoutDocks() {
  if (docking) return;
  docking = true;
  try {
    const screen = state.screen;
    const dock = { home: ui.dockHome, incoming: ui.dockIncoming, call: ui.dockCall }[screen];
    for (const d of [ui.dockHome, ui.dockIncoming, ui.dockCall]) if (d && d !== dock) d.classList.add("is-placed");
    const r = placeOne(dock, screen, [], false);
    placeOne(ui.toast, screen, r ? [r] : [], true);
  } finally {
    docking = false;
  }
}

const dockObserver = new MutationObserver(() => layoutDocks());
for (const el of [ui.dockHome, ui.dockIncoming, ui.dockCall, ui.toast]) {
  if (el) dockObserver.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
}
for (const el of Object.values(ui.screens)) {
  dockObserver.observe(el, { attributes: true, attributeFilter: ["class", "hidden"] });
}

let layoutTimer = null;
let layoutTimerLate = null;
function requestLayout() {
  updateViewportFix();
  placePhotos();
  clearTimeout(layoutTimer);
  clearTimeout(layoutTimerLate);
  layoutTimer = setTimeout(() => { updateViewportFix(); placePhotos(); }, 50);
  // iOS meldet nach dem Drehen oft erst nach der Animation die echten Maße.
  layoutTimerLate = setTimeout(() => { updateViewportFix(); placePhotos(); }, 300);
}

window.addEventListener("resize", requestLayout);
window.addEventListener("orientationchange", () => { requestLayout(); setTimeout(requestLayout, 350); });
window.addEventListener("pageshow", requestLayout);
window.visualViewport?.addEventListener("resize", requestLayout);

// ---- iOS-Home-Bildschirm-Viewport (aus Hannafon V1.05/V1.07) ----------------
function isStandalone() {
  const t = window.__AVAROMY_VIEWPORT_TEST__;
  if (t && typeof t.standalone === "boolean") return t.standalone;
  return window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.navigator.standalone === true;
}

function computeIosBottomGap({ standalone, screenW, screenH, innerW, innerH, safeTop }) {
  if (!standalone) return 0;
  if (!(screenW > 0 && screenH > 0 && innerW > 0 && innerH > 0)) return 0;
  const long = Math.max(screenW, screenH);
  const short = Math.min(screenW, screenH);
  const landscape = innerW > innerH;
  const fullW = landscape ? long : short;
  const fullH = landscape ? short : long;
  if (Math.abs(innerW - fullW) > 2) return 0;
  const gap = Math.round(fullH - innerH);
  if (gap < 8 || gap > 80) return 0;
  if (!(safeTop >= 8) || Math.abs(gap - safeTop) > 3) return 0;
  return gap;
}

let safeProbe = null;
function readSafeTop() {
  if (!safeProbe) {
    safeProbe = document.createElement("div");
    safeProbe.setAttribute("aria-hidden", "true");
    safeProbe.style.cssText =
      "position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top,0px)";
    document.body.appendChild(safeProbe);
  }
  return safeProbe.getBoundingClientRect().height || 0;
}

function updateViewportFix() {
  const t = window.__AVAROMY_VIEWPORT_TEST__ || {};
  const standalone = Boolean(t.standalone ?? isStandalone());
  const gap = computeIosBottomGap({
    standalone,
    screenW: t.screenW ?? window.screen?.width,
    screenH: t.screenH ?? window.screen?.height,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    safeTop: t.safeTop ?? readSafeTop(),
  });
  const root = document.documentElement;
  root.classList.toggle("is-standalone", standalone);
  root.style.setProperty("--ios-gap", `${gap}px`);
  root.dataset.orient = window.innerWidth >= window.innerHeight ? "landscape" : "portrait";
}


// ---------------------------------------------------------------------------
// V1.25: Eltern-Anleitungen (A Installation nur im Browser, B Kamera/Mikrofon, C Geführter Zugriff, dann Code)

const GUIDE_UI = {
  install: { screen: "guide-install", flag: STORAGE_GUIDE_INSTALL, prev: "btn-guide-install-prev", next: "btn-guide-install-next", nextDone: "Weiter zu Kamera und Mikrofon" },
  perms: { screen: "guide-perms", flag: STORAGE_GUIDE_PERMS, prev: "btn-guide-perms-prev", next: "btn-guide-perms-next", nextDone: "Weiter zu Geführter Zugriff" },
  access: { screen: "guide-access", flag: STORAGE_GUIDE_ACCESS, prev: "btn-guide-access-prev", next: "btn-guide-access-next", nextDone: "Fertig – weiter zum Familien-Code" },
};

function guideFlag(key) {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
function setGuideFlag(key) {
  try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
}
function isSafariBrowser() {
  const ua = navigator.userAgent || "";
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android/i.test(ua);
}
function isIpadLike() {
  const ua = navigator.userAgent || "";
  return /iPad/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
}

function showCodeOrGuides() {
  if (!isStandalone() && !guideFlag(STORAGE_GUIDE_INSTALL)) {
    showGuide("install");
    return;
  }
  if (!guideFlag(STORAGE_GUIDE_PERMS)) {
    showGuide("perms");
    return;
  }
  if (!guideFlag(STORAGE_GUIDE_ACCESS)) {
    showGuide("access");
    return;
  }
  showScreen("code");
}

function showGuide(kind) {
  const ui = GUIDE_UI[kind];
  if (!ui) return;
  showScreen(ui.screen);
  setGuideStep(kind, 1);
  if (kind === "install") {
    const hint = $("guide-safari-hint");
    show(hint, isIpadLike() && !isSafariBrowser());
  }
}

function guideSteps(kind) {
  return [...document.querySelectorAll(`.guide-step[data-guide="${kind}"]`)];
}

function setGuideStep(kind, n) {
  const steps = guideSteps(kind);
  if (!steps.length) return;
  const max = steps.length;
  const cur = Math.min(max, Math.max(1, n));
  state.guideStep = state.guideStep || {};
  state.guideStep[kind] = cur;
  for (const el of steps) el.classList.toggle("is-on", Number(el.dataset.step) === cur);
  const g = GUIDE_UI[kind];
  const prev = $(g.prev);
  const next = $(g.next);
  show(prev, cur > 1);
  if (next) next.textContent = cur >= max ? g.nextDone : "Weiter";
}

function advanceGuide(kind, delta) {
  const steps = guideSteps(kind);
  const cur = state.guideStep?.[kind] || 1;
  const next = cur + delta;
  if (next < 1) return;
  if (next > steps.length) {
    finishGuide(kind);
    return;
  }
  setGuideStep(kind, next);
}

function finishGuide(kind) {
  const g = GUIDE_UI[kind];
  if (g) setGuideFlag(g.flag);
  if (kind === "install") {
    if (!guideFlag(STORAGE_GUIDE_PERMS)) showGuide("perms");
    else if (!guideFlag(STORAGE_GUIDE_ACCESS)) showGuide("access");
    else showScreen("code");
    return;
  }
  if (kind === "perms") {
    if (!guideFlag(STORAGE_GUIDE_ACCESS)) showGuide("access");
    else showScreen("code");
    return;
  }
  showScreen("code");
}

function bindGuides() {
  $("btn-guide-install-next")?.addEventListener("click", () => advanceGuide("install", 1));
  $("btn-guide-install-prev")?.addEventListener("click", () => advanceGuide("install", -1));
  $("btn-guide-install-skip")?.addEventListener("click", () => finishGuide("install"));
  $("btn-guide-perms-next")?.addEventListener("click", () => advanceGuide("perms", 1));
  $("btn-guide-perms-prev")?.addEventListener("click", () => advanceGuide("perms", -1));
  $("btn-guide-access-next")?.addEventListener("click", () => advanceGuide("access", 1));
  $("btn-guide-access-prev")?.addEventListener("click", () => advanceGuide("access", -1));
}

// ---------------------------------------------------------------------------
// Code + Konfiguration

async function loadPhotos() {
  const side = state.config.sides?.[SIDE.other];
  if (!side?.photos) throw new Error("Foto fehlt");
  const webpOk = document.createElement("canvas").toDataURL("image/webp").startsWith("data:image/webp");
  for (const orient of ["landscape", "portrait"]) {
    const v = side.photos[orient];
    const focus = v.focus || { x: 0.5, y: 0.45 };
    const faceBox = v.faceBox || { x0: Math.max(0, focus.x - 0.16), y0: Math.max(0, focus.y - 0.22), x1: Math.min(1, focus.x + 0.16), y1: Math.min(1, focus.y + 0.22) };
    state.photoMeta[orient] = { w: v.w, h: v.h, focus, faceBox };
    state.photoUrls[orient] = await mediaUrl(state.code, webpOk ? v.webp : v.jpg);
  }
  placePhotos();
  await Promise.all(ui.photos.map((img) => img.decode?.().catch(() => {})));
  updateHubTile();
}

function consumeInviteCode() {
  const url = new URL(location.href);
  const raw = url.searchParams.get("code") || "";
  if (raw) {
    url.searchParams.delete("code");
    history.replaceState({}, "", url.pathname + url.search + url.hash);
  }
  return raw;
}

function incomingFromUrl() {
  const url = new URL(location.href);
  const inc = url.searchParams.get("incoming");
  if (inc) {
    url.searchParams.delete("incoming");
    history.replaceState({}, "", url.pathname + url.search + url.hash);
  }
  return inc === SIDE.other;
}

async function afterAuth(cfg, code) {
  state.config = cfg;
  state.code = normalizeCode(code);
  localStorage.setItem(STORAGE_CODE, state.code);
  if (!SIDE.me) {
    // V1.10: erst wählen, wer man ist (danach Neuladen mit dieser Person).
    await showPicker();
    return;
  }
  applySleep(cfg.sleep);
  await loadPhotos();
  // Kinder-iPads: wie Hannas iPad – Keep-Alive immer erlaubt, Bildschirm wach.
  setKeepAliveAllowed(true);
  syncWakeLock();
  connectSignaling();
  const incoming = incomingFromUrl();
  goHub();
  if (incoming) expectIncoming();
  refreshPushUi().catch(() => {});
}

async function tryStoredCode() {
  updateViewportFix();
  const stored = localStorage.getItem(STORAGE_CODE) || "";
  const invite = consumeInviteCode();
  const code = invite || stored;
  show(ui.codeInstallHint, !isStandalone());
  if (!code) {
    showCodeOrGuides();
    return;
  }
  try {
    const cfg = stored && !invite ? await loadConfig(code) : await auth(code);
    await afterAuth(cfg, code);
  } catch (err) {
    if (err?.status === 401 || invite || /Code/.test(err?.message || "")) {
      localStorage.removeItem(STORAGE_CODE);
      showCodeOrGuides();
      if (invite) {
        ui.codeError.textContent = "Der Code im Link stimmt nicht.";
        show(ui.codeError, true);
      }
      return;
    }
    // Kein Netz: Code behalten, später erneut versuchen.
    showScreen("loading");
    setTimeout(tryStoredCode, 5000);
  }
}

ui.codeForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  show(ui.codeError, false);
  const raw = ui.codeInput.value;
  try {
    const cfg = await auth(raw);
    ui.codeInput.value = "";
    ui.codeInput.blur();
    primeMediaPermission("setup");
    await afterAuth(cfg, raw);
  } catch (err) {
    ui.codeError.textContent = err.message || "Der Code stimmt nicht.";
    show(ui.codeError, true);
  }
});

// ---------------------------------------------------------------------------
// V1.10: „Wer bist du?“ – Auswahl Ava/Romy (Fotos erst nach gültigem Code)

async function showPicker() {
  const webpOk = document.createElement("canvas").toDataURL("image/webp").startsWith("data:image/webp");
  for (const side of ["ava", "romy"]) {
    const v = state.config?.sides?.[side]?.photos?.portrait;
    const img = ui.pickImgs[side];
    if (!v || !img) continue;
    try {
      img.src = await mediaUrl(state.code, webpOk ? v.webp : v.jpg);
      const f = v.focus || { x: 0.5, y: 0.42 };
      img.style.objectPosition = `${f.x * 100}% ${f.y * 100}%`;
    } catch {
      /* ignore: Name bleibt sichtbar */
    }
  }
  for (const c of ui.pickCards) c.classList.toggle("is-current", c.dataset.pick === SIDE.me);
  if (ui.btnPickCancel) show(ui.btnPickCancel, false);
  showScreen("pick");
  await Promise.all(Object.values(ui.pickImgs).map((img) => img.decode?.().catch(() => {})));
}

function choose(side) {
  if (side !== "ava" && side !== "romy") return;
  // V1.22: die Wahl ist endgültig. Ist sie schon gesetzt, nicht nochmal ändern.
  if (SIDE.me) {
    if (state.config) goHub();
    return;
  }
  setIdentity(side);
  try { state.signaling.close(); } catch { /* ignore */ }
  location.reload();
}

for (const card of ui.pickCards) {
  card.addEventListener("click", (ev) => {
    ev.stopPropagation();
    choose(card.dataset.pick);
  });
}
if (ui.btnPickCancel) ui.btnPickCancel.addEventListener("click", () => { if (SIDE.me) goHub(); });
// V1.20 Übersicht
ui.tilePhone.addEventListener("click", () => { unlockAudio(true); showScreen("home"); });
ui.tileMalen.addEventListener("click", () => { unlockAudio(true); showScreen("malen"); });
ui.tileZuordnen.addEventListener("click", () => { unlockAudio(true); showScreen("zuordnen"); });
ui.btnHome.addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (state.inCall || state.pending || state.screen === "incoming" || state.screen === "call") return;
  unlockAudio(true);
  goHub();
});
window.addEventListener("message", (ev) => {
  if (ev.data?.type === "avaromy-gesture") unlockAudio(true);
  if (ev.data?.type === "avaromy-malen-rails") {
    state.malenRailsOpen = !!ev.data.open;
    syncHomeBtn();
  }
});

// ---------------------------------------------------------------------------
// Signalisierung

function connectSignaling() {
  const s = state.signaling;
  s.on("call", onRemoteCall);
  s.on("answer", onRemoteAnswer);
  s.on("ice", onRemoteIce);
  s.on("hangup", onRemoteHangup);
  s.on("declined", onRemoteDeclined);
  s.on("taken", onTakenElsewhere);
  s.on("callee-offline", onCalleeOffline);
  s.on("callee-ringing", onCalleeRinging);
  s.on("sleep-state", (d) => applySleep(d.sleep));
  s.on("callee-sleeping", (d) => {
    applySleep(d.sleep);
    if (state.outgoing && !state.connected) {
      hangup(true);
      toast(`${OTHER_NAME} schläft`);
    }
  });
  s.on("presence", (d) => {
    state.otherOnline = !!d.otherOnline;
    updateHomeStatus();
    if (!ui.sheet.hidden) paintSettings();
  });
  s.connect(state.code, SIDE.me, getDeviceId());
}

setInterval(updateHomeStatus, 3000);

function expectIncoming() {
  if (state.pending || state.inCall) return;
  state.expectIncoming = { until: Date.now() + EXPECT_INCOMING_MS };
  state.signaling.reconnect();
  clearTimeout(state.expectTimer);
  state.expectTimer = setTimeout(() => {
    if (!state.expectIncoming) return;
    state.expectIncoming = null;
    if (!state.pending && !state.inCall) toast("Anruf vorbei");
  }, EXPECT_INCOMING_MS);
}

function expecting() {
  return !!(state.expectIncoming && Date.now() < state.expectIncoming.until);
}

function endExpect() {
  state.expectIncoming = null;
  clearTimeout(state.expectTimer);
}

// ---------------------------------------------------------------------------
// Anrufen (Foto antippen)

function onPhotoTap() {
  if (anySleeping()) return; // Schlummermodus: kein Anruf
  const now = Date.now();
  if (now - state.lastTap < 900) return; // Kleinkind tippt mehrfach
  state.lastTap = now;
  // Kamera/Mikro direkt im Tipp anfragen (iOS), Ton entsperren.
  primeMediaPermission("tap");
  unlockAudio(true);
  primeRemoteVideo();
  ui.photoBtn.classList.add("is-pressed");
  setTimeout(() => ui.photoBtn.classList.remove("is-pressed"), 160);
  startCall();
}

ui.photoBtn.addEventListener("click", onPhotoTap);

// ---------------------------------------------------------------------------
// V1.26: Wiedergabe des Gegenübers auf neuerem iPadOS.
// Safari/iPadOS 27 startet ein <video> mit entferntem WebRTC-Stream nicht mehr
// von selbst, wenn der Tipp schon vorbei ist (WebKit-Bug 328988): play() wird
// abgelehnt, das Bild bleibt schwarz und es ist nichts zu hören. Deshalb:
//  - alle entfernten Spuren in EINEM Stream sammeln,
//  - das <video> beim Tippen (Anrufen/Annehmen) vorbereiten,
//  - klappt die Wiedergabe mit Ton nicht, das Video stumm abspielen (Bild
//    sichtbar) und den Ton über den entsperrten AudioContext ausgeben,
//  - Wiedergabe mit Ton erneut versuchen bei „connected“, wenn eine Spur
//    „unmute“ meldet, und bei jedem Tippen während des Anrufs; klappt sie,
//    den AudioContext-Ersatz wieder trennen (kein doppelter Ton).
let remotePlaySeq = 0;

function primeRemoteVideo() {
  const v = ui.remoteVideo;
  if (!v) return;
  try {
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    if (!v.srcObject) {
      // Ohne Quelle: play() im Tipp „segnet“ das Element, soweit iOS das zulässt.
      const p = v.play();
      if (p && p.then) p.then(() => { if (!v.srcObject) v.pause(); }).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

async function tryPlayRemote() {
  const v = ui.remoteVideo;
  if (!v || !v.srcObject || !state.inCall) return false;
  const seq = ++remotePlaySeq;
  try {
    v.muted = false;
    const p = v.play();
    if (p && p.then) await p;
    if (seq !== remotePlaySeq) return !v.paused && !v.muted;
    if (!v.paused) {
      stopRemoteAudioFallback();
      return true;
    }
  } catch {
    /* blocked: fall back below */
  }
  if (seq !== remotePlaySeq || !state.inCall || ui.remoteVideo.srcObject !== v.srcObject) return false;
  // Stumm darf das Video fast immer starten → wenigstens das Bild zeigen.
  try {
    v.muted = true;
    const p = v.play();
    if (p && p.then) await p;
  } catch {
    /* ignore */
  }
  if (seq !== remotePlaySeq || !state.inCall) return false;
  if (!v.paused && !v.muted) {
    stopRemoteAudioFallback();
    return true;
  }
  if (state.remoteStream) startRemoteAudioFallback(state.remoteStream);
  return false;
}

function addRemoteTrack(stream, track) {
  if (!state.remoteStream) state.remoteStream = new MediaStream();
  const remote = state.remoteStream;
  const tracks = track ? [track] : stream ? stream.getTracks() : [];
  for (const t of tracks) {
    if (!remote.getTracks().includes(t)) remote.addTrack(t);
    try {
      t.addEventListener("unmute", () => { if (state.inCall) tryPlayRemote(); });
    } catch {
      /* ignore */
    }
  }
  if (ui.remoteVideo.srcObject !== remote) ui.remoteVideo.srcObject = remote;
  tryPlayRemote();
}

function resetRemotePlayback() {
  remotePlaySeq++;
  stopRemoteAudioFallback();
  state.remoteStream = null;
  ui.remoteVideo.srcObject = null;
  ui.remoteVideo.muted = false;
}

// Kurzes Neuladen von /api/config vor jedem Anruf, damit eine lange offene
// (angehaltene) App die aktuellen TURN-Server bekommt. Bei Fehler/Zeitlimit
// bleibt die bisherige Konfiguration.
async function refreshCallConfig(timeoutMs = 2000) {
  if (!state.code || !state.config) return;
  let timer = null;
  try {
    const cfg = await Promise.race([
      loadConfig(state.code),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); }),
    ]);
    if (cfg && cfg.ok && Array.isArray(cfg.iceServers) && cfg.iceServers.length && state.config) {
      state.config = { ...state.config, iceServers: cfg.iceServers };
    }
  } catch {
    /* keep existing config */
  } finally {
    clearTimeout(timer);
  }
}

document.addEventListener("pointerdown", () => {
  if (state.inCall && ui.remoteVideo.srcObject && (ui.remoteVideo.paused || ui.remoteVideo.muted)) tryPlayRemote();
}, { capture: true, passive: true });
// V1.27: Knöpfe lösen schon beim Aufsetzen des Fingers aus (early-tap.js).
// Bei Touch gilt erst das Loslassen als Nutzer-Geste für die Wiedergabe,
// deshalb Bild/Ton des Gegenübers beim Loslassen erneut versuchen.
document.addEventListener("pointerup", () => {
  if (state.inCall && ui.remoteVideo.srcObject && (ui.remoteVideo.paused || ui.remoteVideo.muted)) tryPlayRemote();
}, { capture: true, passive: true });

function peerHandlers() {
  return {
    onIce: (candidate) =>
      state.signaling.send({ type: "ice", toDevice: state.peerDevice || undefined, fromDevice: getDeviceId(), candidate }),
    onTrack: (stream, track) => {
      addRemoteTrack(stream, track);
    },
    onIceConnected: () => {
      if (ui.remoteVideo.srcObject) tryPlayRemote();
    },
    onState: (s) => {
      if (s === "connected") {
        clearTimeout(state.failTimer);
        state.connected = true;
        ui.screens.call.classList.add("is-connected");
        ui.callStatus.textContent = "";
        if (state.pc) applySendCaps(state.pc, 1);
        if (ui.remoteVideo.srcObject) tryPlayRemote();
      } else if (s === "failed" || s === "disconnected") {
        ui.screens.call.classList.remove("is-connected");
        ui.callStatus.textContent = "Verbindung unterbrochen …";
        clearTimeout(state.failTimer);
        state.failTimer = setTimeout(() => {
          if (state.pc && state.pc.connectionState !== "connected") hangup(false);
        }, s === "failed" ? 4000 : 15000);
      }
    },
  };
}

async function startCall() {
  if (!state.config) return;
  if (state.inCall) return;
  if (anySleeping()) return;
  // Die andere Seite ruft gerade an: annehmen statt zurückrufen.
  if (state.pending) {
    acceptIncoming();
    return;
  }
  if (expecting()) {
    state.signaling.reconnect();
    return;
  }
  state.inCall = true;
  state.outgoing = true;
  state.connected = false;
  state.callId = (crypto.randomUUID && crypto.randomUUID()) || `c-${Date.now()}`;
  state.peerDevice = null;
  ui.screens.call.classList.remove("is-connected");
  ui.callStatus.textContent = `${OTHER_NAME} wird angerufen …`;
  delete ui.callStatus.dataset.offline;
  showScreen("call");
  clearTimeout(state.outgoingTimer);
  state.outgoingTimer = setTimeout(() => {
    if (state.outgoing && !state.connected && !state.pc?.remoteDescription) {
      hangup(false);
      toast(`${OTHER_NAME} hat nicht abgenommen`);
    }
  }, OUTGOING_RING_MS);
  const callId = state.callId;
  try {
    await refreshCallConfig();
    if (state.callId !== callId || !state.inCall) return;
    const stream = await getLocalStream();
    if (state.callId !== callId) {
      stopStream(stream);
      return;
    }
    state.localStream = stream;
    ui.localVideo.srcObject = stream;
    // Lokale Referenz: wird der Versuch verworfen (gleichzeitig getippt),
    // darf diese Funktion den neuen Anruf nicht anfassen.
    const pc = createPeer(state.config.iceServers, stream, peerHandlers());
    state.pc = pc;
    const offer = await pc.createOffer();
    if (state.callId !== callId) return closePeer(pc);
    await pc.setLocalDescription(offer);
    if (state.callId !== callId) return closePeer(pc);
    applySendCaps(pc, 1);
    state.signaling.send({
      type: "call",
      fromDevice: getDeviceId(),
      fromName: ME_NAME || "",
      callId,
      sdp: pc.localDescription,
    });
  } catch {
    if (state.callId === callId) ui.callStatus.textContent = "Kamera oder Mikrofon nicht verfügbar";
  }
}

function onCalleeOffline(data) {
  if (!state.outgoing || state.connected || (data.callId && data.callId !== state.callId)) return;
  ui.callStatus.textContent = `${OTHER_NAME} ist gerade nicht verbunden. Es klingelt, sobald ${OTHER_NAME}s iPad wieder online ist.`;
  ui.callStatus.dataset.offline = "1";
}

function onCalleeRinging() {
  if (!state.outgoing || state.connected || ui.callStatus.dataset.offline !== "1") return;
  delete ui.callStatus.dataset.offline;
  ui.callStatus.textContent = `${OTHER_NAME} wird angerufen …`;
}

async function onRemoteAnswer(data) {
  if (!state.pc || !data.sdp || !state.outgoing) return;
  if (state.pc.remoteDescription) return;
  clearTimeout(state.outgoingTimer);
  state.peerDevice = data.fromDevice || null;
  delete ui.callStatus.dataset.offline;
  ui.callStatus.textContent = "Verbinden …";
  await state.pc.setRemoteDescription(data.sdp);
  await flushIce(state.pc);
}

function onRemoteDeclined() {
  if (!state.outgoing || state.connected) return;
  hangup(true);
  toast(`${OTHER_NAME} kann gerade nicht`);
}

// ---------------------------------------------------------------------------
// Eingehender Anruf

function onRemoteCall(data) {
  if (!data?.sdp) return;
  if (state.sleep[SIDE.me]) return; // schlafend: nie klingeln
  if (state.inCall && !state.outgoing) return; // schon im Gespräch
  if (state.inCall && state.connected) return;
  // Gleiches Angebot noch einmal (nach Neuverbinden): nur ICE ergänzen.
  if (state.pending && data.callId && data.callId === state.pending.callId) {
    for (const c of data.ice || []) queueIce(c);
    endExpect();
    return;
  }
  // Beide haben gleichzeitig getippt: eigenen Versuch still verwerfen und annehmen.
  const glare = state.outgoing;
  if (glare) dropLocalCall();
  endExpect();
  state.pending = { offer: data.sdp, fromDevice: data.fromDevice || null, callId: data.callId || null };
  state.pendingIce = [];
  for (const c of data.ice || []) queueIce(c);
  ui.incomingTitle.textContent = `${OTHER_NAME} ruft an`;
  showScreen("incoming");
  beginRing();
  // Hat dieses Gerät gerade selbst angerufen (gleichzeitig getippt), sofort verbinden.
  if (glare) acceptIncoming();
}

async function beginRing() {
  await startRingtone();
  updateRingHint();
}

function updateRingHint() {
  // „Tippen zum Annehmen“ steht immer da; ohne hörbaren Ton pulsiert es stärker.
  const locked = !isRingAudible();
  ui.screens.incoming.classList.toggle("is-waiting-audio", locked && state.screen === "incoming");
}

function queueIce(c) {
  if (!c) return;
  if (state.pendingIce.length < 60) state.pendingIce.push(c);
}

async function onRemoteIce(data) {
  if (!data.candidate) return;
  if (!state.pc && state.pending) {
    queueIce(data.candidate);
    return;
  }
  if (state.pc) await addIce(state.pc, data.candidate);
}

ui.screens.incoming.addEventListener("click", (ev) => {
  if (ev.target.closest("#btn-decline")) return;
  acceptIncoming();
});

async function acceptIncoming() {
  const p = state.pending;
  if (!p) return;
  stopRingtone();
  unlockAudio(true);
  primeRemoteVideo();
  ui.screens.incoming.classList.remove("is-waiting-audio");
  state.pending = null;
  state.inCall = true;
  state.outgoing = false;
  state.connected = false;
  state.callId = p.callId;
  state.peerDevice = p.fromDevice;
  ui.screens.call.classList.remove("is-connected");
  ui.callStatus.textContent = "Verbinden …";
  showScreen("call");
  const callId = p.callId;
  try {
    await refreshCallConfig();
    if (state.callId !== callId || !state.inCall) return;
    const stream = await getLocalStream();
    if (state.callId !== callId || !state.inCall) return stopStream(stream);
    state.localStream = stream;
    ui.localVideo.srcObject = stream;
    const pc = createPeer(state.config.iceServers, stream, peerHandlers());
    state.pc = pc;
    await pc.setRemoteDescription(p.offer);
    for (const c of state.pendingIce) await addIce(pc, c);
    state.pendingIce = [];
    await flushIce(pc);
    const answer = await pc.createAnswer();
    if (state.pc !== pc) return;
    await pc.setLocalDescription(answer);
    if (state.pc !== pc) return;
    applySendCaps(pc, 1);
    state.signaling.send({
      type: "answer",
      toDevice: p.fromDevice || undefined,
      fromDevice: getDeviceId(),
      callId: p.callId || undefined,
      sdp: pc.localDescription,
    });
  } catch {
    if (state.callId === callId) ui.callStatus.textContent = "Kamera oder Mikrofon nicht verfügbar";
  }
}

ui.btnDecline.addEventListener("click", (ev) => {
  ev.stopPropagation();
  stopRingtone();
  if (state.pending) state.signaling.send({ type: "reject", callId: state.pending.callId || undefined });
  state.pending = null;
  state.pendingIce = [];
  goHome();
});

function onTakenElsewhere() {
  if (state.inCall) return;
  stopRingtone();
  state.pending = null;
  goHome();
}

function onRemoteHangup(d) {
  // V1.03: Gegenseite ist während des Klingelns eingeschlafen.
  if (d?.reason === "sleep" && state.outgoing && !state.connected) {
    hangup(true);
    toast(`${OTHER_NAME} schläft`);
    return;
  }
  if (state.pending && !state.inCall) {
    // Anrufer hat aufgegeben, während es klingelte.
    stopRingtone();
    state.pending = null;
    state.pendingIce = [];
    goHome();
    return;
  }
  if (state.inCall) hangup(true);
}

// ---------------------------------------------------------------------------
// Auflegen

function dropLocalCall() {
  clearTimeout(state.outgoingTimer);
  closePeer(state.pc);
  state.pc = null;
  stopStream(state.localStream);
  state.localStream = null;
  ui.localVideo.srcObject = null;
  state.inCall = false;
  state.outgoing = false;
  state.callId = null;
  state.peerDevice = null;
}

function hangup(remote) {
  stopRingtone();
  clearTimeout(state.outgoingTimer);
  clearTimeout(state.failTimer);
  if (!remote && state.inCall) {
    state.signaling.send({ type: "hangup", fromDevice: getDeviceId(), callId: state.callId || undefined });
  }
  closePeer(state.pc);
  state.pc = null;
  stopStream(state.localStream);
  state.localStream = null;
  ui.localVideo.srcObject = null;
  resetRemotePlayback();
  ui.screens.call.classList.remove("is-connected");
  ui.callStatus.textContent = "";
  state.inCall = false;
  state.outgoing = false;
  state.connected = false;
  state.callId = null;
  state.peerDevice = null;
  state.pending = null;
  state.pendingIce = [];
  goHome();
}

ui.btnHangup.addEventListener("click", (ev) => {
  ev.stopPropagation();
  hangup(false);
});

// ---------------------------------------------------------------------------
// V1.01 Schlummermodus: Mond-Knopf schaltet die eigene Seite schlafen. Die
// andere App zeigt dann „Ava schläft“ und kann nicht anrufen (der Worker
// lehnt Anrufe an eine schlafende Seite ab: kein Klingeln, kein Push).

function anySleeping() {
  return !!(state.sleep[SIDE.me] || state.sleep[SIDE.other]);
}

function applySleep(sleep) {
  if (!sleep) return;
  state.sleep = { ava: !!sleep.ava, romy: !!sleep.romy };
  const me = state.sleep[SIDE.me];
  const other = state.sleep[SIDE.other];
  const home = ui.screens.home;
  home.classList.toggle("is-me-sleeping", me);
  home.classList.toggle("is-other-sleeping", other && !me);
  show(ui.night, me);
  show(ui.otherSleep, other && !me);
  ui.photoBtn.disabled = me || other;
  ui.photoBtn.setAttribute("aria-label", me ? "Schlummermodus" : other ? `${OTHER_NAME} schläft` : `${OTHER_NAME} anrufen`);
  ui.btnSleep.setAttribute("aria-pressed", me ? "true" : "false");
  ui.btnSleep.setAttribute("aria-label", me ? "Aufwachen (Schlummermodus aus)" : "Schlummermodus einschalten");
  // Klingelt es gerade bei mir und ich schlafe jetzt: aufhören.
  if (me && state.pending && !state.inCall) {
    stopRingtone();
    state.pending = null;
    state.pendingIce = [];
    goHome();
  }
  // Ich rufe gerade an und die andere Seite schläft jetzt ein: abbrechen.
  if ((other || me) && state.outgoing && !state.connected && !state.pc?.remoteDescription) {
    hangup(false);
    if (other) toast(`${OTHER_NAME} schläft`);
  }
  syncWakeLock();
  if (!ui.sheet.hidden) paintSettings();
  updateHubTile();
  syncHomeBtn();
}

ui.btnSleep.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const on = !state.sleep[SIDE.me];
  unlockAudio(true);
  applySleep({ ...state.sleep, [SIDE.me]: on }); // sofort anzeigen, Worker bestätigt
  state.signaling.send({ type: "sleep", on });
});

// ---------------------------------------------------------------------------
// Bildschirm wach halten (wie Hannas iPad)

let wakeLock = null;
async function syncWakeLock() {
  // Im Schlummermodus darf das iPad den Bildschirm ausschalten.
  const want = document.visibilityState === "visible" && !!state.config && !!navigator.wakeLock && !state.sleep[SIDE.me];
  if (want && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch {
      wakeLock = null;
    }
  } else if (!want && wakeLock) {
    try { await wakeLock.release(); } catch { /* ignore */ }
    wakeLock = null;
  }
}
document.addEventListener("pointerdown", () => { if (!wakeLock) syncWakeLock(); }, { passive: true });

// Zurück aus dem Hintergrund: neu verbinden, damit ein klingelnder Anruf ankommt.
function revive() {
  if (document.visibilityState !== "visible") return;
  syncWakeLock();
  requestLayout();
  if (state.config && !state.inCall) state.signaling.reconnect();
}
document.addEventListener("visibilitychange", revive);
window.addEventListener("pageshow", (ev) => { if (ev.persisted) revive(); });

// ---------------------------------------------------------------------------
// Web Push

function pushSupported() {
  return "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
}

async function subscribePush() {
  if (!pushSupported()) return { ok: false, reason: "unsupported" };
  if (Notification.permission !== "granted") return { ok: false, reason: Notification.permission };
  const vapid = state.config?.vapidPublicKey;
  if (!vapid) return { ok: false, reason: "no-vapid" };
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapid) });
  }
  const ok = await postSubscribe(state.code, SIDE.me, sub.toJSON(), getDeviceId());
  return { ok, reason: ok ? "active" : "post-failed" };
}

let pushState = { label: "–", subscribed: false };
async function refreshPushUi() {
  let label = "nicht verfügbar";
  let subscribed = false;
  if (pushSupported()) {
    if (Notification.permission === "granted") {
      try { subscribed = !!(await subscribePush()).ok; } catch { subscribed = false; }
      label = subscribed ? "aktiv" : "nicht aktiv";
    } else if (Notification.permission === "denied") {
      label = "blockiert (iPad-Einstellungen)";
    } else {
      label = "nicht erlaubt";
    }
  }
  pushState = { label, subscribed };
  paintSettings();
}

ui.btnNotify.addEventListener("click", async () => {
  // Erlaubnis nur direkt im Tipp (iOS).
  try {
    if (!pushSupported()) return;
    await Notification.requestPermission();
  } catch {
    /* ignore */
  }
  await refreshPushUi();
});

ui.btnPushTest.addEventListener("click", async () => {
  const res = await postPushTest(state.code, { deviceId: getDeviceId(), side: SIDE.me }).catch(() => ({ ok: false }));
  ui.stPush.textContent = res.ok ? "Test gesendet" : "Test fehlgeschlagen";
});

// ---------------------------------------------------------------------------
// Versteckte Einstellungen: am unteren Rand der Übersicht 3 s halten

const HOLD_MS = 3000;
let holdTimer = null;
let holdShowTimer = null;
function cancelHold() {
  clearTimeout(holdTimer);
  clearTimeout(holdShowTimer);
  holdTimer = holdShowTimer = null;
  show(ui.settingsProgress, false);
}
ui.hotspot.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  cancelHold();
  holdShowTimer = setTimeout(() => show(ui.settingsProgress, true), 800);
  holdTimer = setTimeout(() => {
    cancelHold();
    openSettings();
  }, HOLD_MS);
});
for (const ev of ["pointerup", "pointerleave", "pointercancel"]) ui.hotspot.addEventListener(ev, cancelHold);
ui.hotspot.addEventListener("click", (ev) => ev.stopPropagation());
ui.hotspot.addEventListener("contextmenu", (ev) => ev.preventDefault());

function paintSettings() {
  ui.stConn.textContent = state.signaling.isOpen() ? "verbunden" : "nicht verbunden";
  ui.stOther.textContent = state.otherOnline == null ? "–" : state.otherOnline ? "online" : "nicht verbunden";
  ui.stPush.textContent = pushState.label;
  const supported = pushSupported();
  show(ui.btnNotify, supported && Notification.permission === "default");
  show(ui.btnPushTest, pushState.subscribed);
  show(ui.installHint, !isStandalone());
  ui.btnReset.textContent = "Code neu eingeben";
  delete ui.btnReset.dataset.armed;
  show(ui.btnReset, !!state.config);
}

function openSettings() {
  paintSettings();
  show(ui.sheet, true);
  refreshPushUi().catch(() => {});
  refreshMediaPermissionState();
}

ui.btnSettingsClose.addEventListener("click", () => show(ui.sheet, false));
ui.sheet.addEventListener("click", (ev) => {
  if (ev.target === ui.sheet) show(ui.sheet, false);
});

ui.btnReset.addEventListener("click", async () => {
  if (!ui.btnReset.dataset.armed) {
    ui.btnReset.dataset.armed = "1";
    ui.btnReset.textContent = "Wirklich? Nochmal tippen";
    return;
  }
  await fullReset();
});

async function fullReset() {
  hangup(false);
  state.signaling.close();
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (state.code) await postUnsubscribe(state.code, { endpoint: sub?.endpoint, deviceId: getDeviceId() });
    if (sub) await sub.unsubscribe();
  } catch {
    /* ignore */
  }
  localStorage.removeItem(STORAGE_CODE);
  await clearMediaCache();
  location.reload();
}

// ---------------------------------------------------------------------------
// Kleinkindsicher: kein Zoom, kein Kontextmenü, kein Ziehen

(function toddlerProof() {
  const block = (ev) => ev.preventDefault();
  for (const ev of ["gesturestart", "gesturechange", "gestureend", "contextmenu", "dragstart", "selectstart"]) {
    document.addEventListener(ev, (e) => {
      if (ev === "selectstart" && e.target.closest?.("input")) return;
      block(e);
    }, { passive: false });
  }
  document.addEventListener("touchmove", (ev) => {
    if (!ev.target.closest?.(".sheet-card, .guide-screen")) ev.preventDefault();
  }, { passive: false });
  let lastTouchEnd = 0;
  document.addEventListener("touchend", (ev) => {
    const now = Date.now();
    if (now - lastTouchEnd < 350 && !ev.target.closest?.("input")) ev.preventDefault();
    lastTouchEnd = now;
  }, { passive: false });
  document.addEventListener("wheel", (ev) => { if (ev.ctrlKey) ev.preventDefault(); }, { passive: false });
})();

// ---------------------------------------------------------------------------
// Service Worker (Offline-Hülle, Push, Mitteilung → Anruf zustellen)

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  navigator.serviceWorker.addEventListener("message", (ev) => {
    if (ev.data?.type === "incoming" && ev.data.data?.incoming === SIDE.other) expectIncoming();
  });
  navigator.serviceWorker.startMessages?.();
}

bindAudioUnlock();
bindGuides();
updateViewportFix();
hydrateIdentity().then((h) => {
  if (h.restored && !SIDE.me) {
    location.reload();
    return;
  }
  tryStoredCode();
});

// Test-Hooks (nur lesend bzw. für E2E)
window.__avaromyTest = {
  version: VERSION,
  identity: () => SIDE.me,
  side: SIDE,
  screen: () => state.screen,
  ready: () => !!(state.config && ui.photos[0].naturalWidth),
  faceRect: () => (state.faceRect ? { ...state.faceRect } : null),
  faceVisible: () => faceVisibleOn(state.screen),
  photoInfo: () => {
    const img = ui.photos[0];
    const r = img.getBoundingClientRect();
    const v = ui.app.getBoundingClientRect();
    return {
      orient: state.orient,
      img: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      view: { width: v.width, height: v.height, innerW: window.innerWidth, innerH: window.innerHeight },
      natural: { w: img.naturalWidth, h: img.naturalHeight },
      focus: state.photoMeta[state.orient]?.focus || null,
    };
  },
  call: () => ({
    inCall: state.inCall,
    outgoing: state.outgoing,
    connected: state.connected,
    pending: !!state.pending,
    pc: state.pc ? state.pc.connectionState : null,
  }),
  remoteLive: () => {
    const s = ui.remoteVideo.srcObject;
    return !!(s && s.getVideoTracks().some((t) => t.readyState === "live"));
  },
  audio: () => ({ ctx: audioContextState(), ...audioDebug() }),
  signaling: () => state.signaling.debug(),
  otherOnline: () => state.otherOnline,
  sleep: () => ({ ...state.sleep }),
  part: () => state.part,
  frameOpen: (name) => !!ui.frames[name]?.classList.contains("is-open"),
  frameLoaded: (name) => ui.frames[name]?.dataset.loaded === "1",
  openSettings: () => openSettings(),
  settingsOpen: () => !ui.sheet.hidden,
  homeHidden: () => {
    if (!ui.app.classList.contains("is-home-hidden")) return false;
    if (!ui.btnHome) return true;
    const cs = getComputedStyle(ui.btnHome);
    return cs.visibility === "hidden" || parseFloat(cs.opacity) === 0;
  },
  goPart: (name) => {
    if (name === "hub") goHub();
    else if (name === "home" || name === "malen" || name === "zuordnen") showScreen(name);
  },
  standalone: () => isStandalone(),
  guideStep: (kind) => state.guideStep?.[kind] || 0,
  skipGuides: () => {
    setGuideFlag(STORAGE_GUIDE_INSTALL);
    setGuideFlag(STORAGE_GUIDE_PERMS);
    setGuideFlag(STORAGE_GUIDE_ACCESS);
    if (state.screen === "guide-install" || state.screen === "guide-perms" || state.screen === "guide-access") showScreen("code");
  },
  tileBadge: () => {
    const badge = ui.tilePhoneBadge;
    const art = ui.tilePhoneImg?.closest(".tile-art") || badge?.parentElement;
    if (!badge || !art) return null;
    const a = art.getBoundingClientRect();
    const b = badge.getBoundingClientRect();
    const face = tileFaceInArt(art.clientWidth, art.clientHeight);
    return {
      mode: ui.tilePhone?.classList.contains("is-other-sleeping") ? "moon" : "phone",
      label: ui.tilePhoneLabel?.textContent || "",
      badge: { l: b.left - a.left, t: b.top - a.top, r: b.right - a.left, b: b.bottom - a.top, w: b.width, h: b.height },
      art: { w: a.width, h: a.height },
      face,
    };
  },
  pauseSignaling: () => state.signaling.pause(),
  resumeSignaling: () => state.signaling.resume(),
  coverPlacement,
};
