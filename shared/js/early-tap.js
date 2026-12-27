// Ava/Romyfon V1.27 – Knöpfe lösen sofort aus, wenn der Finger aufsetzt.
//
// Kleinkinder bewegen den Finger beim Tippen oft ein wenig. Der Browser
// schickt den „click“ aber erst beim Loslassen, und nur, wenn der Finger
// dabei kaum bewegt wurde und noch auf demselben Knopf liegt. Deshalb:
//  - pointerdown auf einem Knopf → der Knopf wird sofort ausgelöst
//    (ein click-Ereignis wird auf dem Knopf erzeugt, alle vorhandenen
//    click-Handler laufen wie bisher),
//  - der echte click beim Loslassen wird geschluckt → keine doppelte
//    Auslösung, und kein anderer Knopf unter dem Finger wird ausgelöst,
//    falls der Bildschirm inzwischen gewechselt hat,
//  - Tastatur (Enter/Leertaste) und programmatische clicks funktionieren weiter.
// Ausnahmen:
//  - Knöpfe in einem Bereich, der gerade scrollen kann (Zuordnen-Menü,
//    Einstellungen, Eltern-Anleitung): dort erst beim Loslassen auslösen,
//    wenn der Finger sich nur wenig bewegt hat (SCROLL_SLOP), damit
//    Scrollen weiter geht.
//  - Einstellungen-Hotspot (3 Sekunden halten) bleibt unverändert.
//  - Malen/Zuordnen: Malflächen und Ziehen sind keine Knöpfe und bleiben
//    unverändert; Malen-Knöpfe reagieren schon selbst auf pointerdown.
(function earlyTap() {
  if (window.__avaromyEarlyTap) return;
  window.__avaromyEarlyTap = true;

  var SCROLL_SLOP = 24; // px Bewegung, die in scrollbaren Bereichen noch als Tippen gilt
  var CONTROL = 'button, [role="button"], input[type="submit"], input[type="button"], #screen-incoming';
  var EXCLUDE = '#hub-settings-hotspot';

  var active = {};        // pointerId → Zustand
  var activeCount = 0;
  var suppressClicks = 0; // echte clicks, die nach einer Auslösung noch kommen
  var suppressTimer = null;
  var synthetic = false;  // gerade wird unser eigener click verschickt

  function closest(el, sel) {
    if (!el) return null;
    if (el.nodeType !== 1) el = el.parentElement;
    return el && el.closest ? el.closest(sel) : null;
  }

  function findControl(target) {
    var el = closest(target, CONTROL);
    if (!el) return null;
    if (el.matches && el.matches(EXCLUDE)) return null;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return null;
    return el;
  }

  // Vorfahre, der gerade wirklich scrollen kann
  function scrollableAncestor(el) {
    var n = el.parentElement;
    while (n && n !== document.body && n !== document.documentElement) {
      var st = window.getComputedStyle(n);
      var oy = st.overflowY, ox = st.overflowX;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && n.scrollHeight > n.clientHeight + 2) return n;
      if ((ox === 'auto' || ox === 'scroll' || ox === 'overlay') && n.scrollWidth > n.clientWidth + 2) return n;
      n = n.parentElement;
    }
    return null;
  }

  function fire(el) {
    synthetic = true;
    try {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 1 }));
    } finally {
      synthetic = false;
    }
  }

  function armSuppress() {
    suppressClicks++;
    clearTimeout(suppressTimer);
    // Sicherheitsnetz: falls doch kein click folgt, Sperre später lösen.
    suppressTimer = setTimeout(function () { suppressClicks = 0; }, 700);
  }

  function isTouchLike(e) {
    return e.pointerType === 'touch' || e.pointerType === 'pen';
  }

  // V1.27: Übersicht (Telefon, Malen, Zuordnen) – immer sofort beim Aufsetzen.
  var HUB_TILE = '.hub-tile';
  var pointerDownThisTouch = false;
  var touchFallback = null;

  function handleDown(e, target, x, y, touchLike, id) {
    var el = findControl(target);
    if (!el) return;
    var hub = !!(el.matches && el.matches(HUB_TILE));
    var scrollBox = hub ? null : scrollableAncestor(el);
    active[id] = {
      el: el,
      x: x,
      y: y,
      scrollBox: scrollBox,
      scrollTop: scrollBox ? scrollBox.scrollTop : 0,
      scrollLeft: scrollBox ? scrollBox.scrollLeft : 0,
      moved: false,
      fired: false,
      touch: touchLike
    };
    activeCount++;
    if (scrollBox) return; // erst beim Loslassen entscheiden
    active[id].fired = true;
    fire(el);
    armSuppress();
  }

  document.addEventListener('pointerdown', function (e) {
    pointerDownThisTouch = true;
    if (activeCount === 0) suppressClicks = 0; // alte, nicht eingelöste Sperre verwerfen
    if (e.button != null && e.button !== 0) return;
    handleDown(e, e.target, e.clientX, e.clientY, isTouchLike(e), e.pointerId);
  }, false); // bubble: erst die eigenen pointerdown-Handler der Knöpfe (Malen)

  // Rückfall für Touch-Geräte, falls pointerdown einmal ausbleibt (ältere iPads):
  // touchstart der Kachel löst dann aus. Kam kurz vorher ein pointerdown, nichts tun.
  document.addEventListener('touchstart', function (e) {
    if (window.PointerEvent && pointerDownThisTouch) return;
    var t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    var el = findControl(e.target);
    if (!el || !(el.matches && el.matches(HUB_TILE))) return;
    if (touchFallback) return;
    touchFallback = { id: t.identifier };
    fire(el);
    armSuppress();
  }, true);

  document.addEventListener('pointermove', function (e) {
    var a = active[e.pointerId];
    if (!a || !a.scrollBox) return;
    var dx = e.clientX - a.x, dy = e.clientY - a.y;
    if (Math.sqrt(dx * dx + dy * dy) > SCROLL_SLOP) a.moved = true;
  }, true);

  function finish(e, cancelled) {
    var a = active[e.pointerId];
    if (!a) return;
    delete active[e.pointerId];
    activeCount = Math.max(0, activeCount - 1);
    if (a.fired || cancelled || !a.scrollBox) return;
    var sb = a.scrollBox;
    if (sb.scrollTop !== a.scrollTop || sb.scrollLeft !== a.scrollLeft) a.moved = true;
    var dx = e.clientX - a.x, dy = e.clientY - a.y;
    if (Math.sqrt(dx * dx + dy * dy) > SCROLL_SLOP) a.moved = true;
    if (a.moved) {
      // Scrollen: falls der Browser doch einen click liefert, nicht auslösen.
      armSuppress();
      return;
    }
    if (!a.el.isConnected) return;
    fire(a.el);
    armSuppress();
  }

  document.addEventListener('pointerup', function (e) { finish(e, false); }, true);
  document.addEventListener('touchend', function () { touchFallback = null; pointerDownThisTouch = false; }, true);
  document.addEventListener('touchcancel', function () { touchFallback = null; pointerDownThisTouch = false; }, true);
  document.addEventListener('pointercancel', function (e) { finish(e, true); }, true);

  document.addEventListener('click', function (e) {
    if (synthetic) return;
    if (suppressClicks <= 0) return;
    if (e.detail === 0) return; // Tastatur oder programmatisch
    suppressClicks--;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
})();
