// Starts the app and connects every button, key, and panel to the editor.
import * as THREE from 'three';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import * as M from './model.js';
import { state } from './model.js';
import { Viewport } from './viewport.js';
import { Editor } from './editor.js';
import { SHAPES, SHAPE_ORDER, loadFont, makeThumbnails } from './shapes.js';
import { SliceUI } from './slice-ui.js';
import { loadAllMeshes, pruneMeshes } from './meshstore.js';
import { AIPanel } from './ai-ui.js';
import { OnlinePanel } from './online-ui.js';
import { HomePage } from './home.js';
import * as Lib from './library.js';
import { SunMode } from './sun.js';

// Faster clicking on shapes: each shape gets a "table of contents" for its triangles.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const $ = s => document.querySelector(s);
const PALETTE = ['#e53935', '#d81b60', '#8e24aa', '#3949ab', '#1e88e5', '#00897b', '#43a047', '#7cb342',
  '#fdd835', '#ffb300', '#fb8c00', '#f4511e', '#6d4c41', '#d4a017', '#9e9e9e', '#fafafa'];
const THEME_KEY = 'thakorji.theme';
const THEME_BAR = { light: '#ffffff', dark: '#22252b', saffron: '#f28c28' };

let vp, ed, slicer, sun, aiPanel, online, home;
function usedMeshIds(objs, out = new Set()) {
  for (const o of objs) {
    if (o.type === 'mesh' && o.params?.meshId) out.add(o.params.meshId);
    if (o.children) usedMeshIds(o.children, out);
  }
  return out;
}

// ---------- friendly messages ----------
let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

async function start() {
  vp = new Viewport($('#viewport'), $('#viewcube'));
  ed = new Editor(vp, {
    toast,
    onToolMode: mode => {
      document.querySelector('[data-cmd="align"]').classList.toggle('active', mode === 'align');
      document.querySelector('[data-cmd="mirror"]').classList.toggle('active', mode === 'mirror');
      document.querySelector('[data-cmd="workplane"]').classList.toggle('active', mode === 'workplane' || !!ed?.wp?.custom);
      document.querySelector('[data-cmd="ruler"]').classList.toggle('active', mode === 'ruler' || !!ed?.ruler);
    },
    onRuler: on => document.querySelector('[data-cmd="ruler"]').classList.toggle('active', on),
    selectRect: $('#select-rect'),
    dimLayer: $('#dim-layer'),
    dragLabel: $('#drag-label'),
  });
  window.__thakorji = { vp, ed, M, get ai() { return aiPanel; }, get online() { return online; }, get home() { return home; } }; // handy for testing

  let theme = 'light';
  try { theme = localStorage.getItem(THEME_KEY) || theme; } catch { /* storage is blocked: use the normal look */ }
  applyTheme(theme);
  await loadAllMeshes(); // big AI-made shapes live in their own storage box
  M.loadPrefs();
  try { Lib.bringInOldDesign(); } catch { toast("Couldn't save on this device. The storage may be full."); }
  const everyShape = Lib.allObjects();
  if (everyShape) pruneMeshes(usedMeshIds(everyShape)); // photo shapes no model uses any more
  $('#design-name').value = state.name;
  $('#units-select').value = state.units;
  vp.setUnits(state.units);
  buildSnapSelect();

  try {
    await Promise.race([loadFont(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
  } catch {
    toast('The letters for the Text shape could not load. Check your internet, then reload.');
  }

  buildShapePanel();
  buildColorRow();
  wireToolbar();
  wireViewButtons();
  wireSettings();
  wireKeyboard();
  wireInspector();
  slicer = new SliceUI(vp, ed, toast);
  sun = new SunMode(vp, toast);
  aiPanel = new AIPanel(vp, ed, toast);
  wireModes();
  setupInstall();

  ed.syncMeshes();
  M.resetHistory();
  M.onChange(kind => {
    if (kind === 'objects') { ed.syncMeshes(); updateInspector(); }
    if (kind === 'selection') {
      ed.setShowDims(false);
      if (ed.mode !== 'normal' && state.selection.size === 0) ed.setMode('normal');
      ed.refreshGizmo();
      updateInspector(true);
    }
    if (kind === 'history') updateToolbar();
    if (kind === 'name') $('#design-name').value = state.name;
    if (kind === 'save-failed') toast("Couldn't save on this device. The storage may be full.");
  });
  updateToolbar();
  updateInspector(true);
  home = new HomePage({ vp, ed, toast, putAway });
  online = new OnlinePanel(vp, ed, toast, home); // online saving and building together
  home.online = online;
  home.show();
  $('#loading').classList.add('gone');
}

// ---------- looks ----------
function applyTheme(name) {
  if (!THEME_BAR[name]) name = 'light';
  document.body.dataset.theme = name;
  $('#theme-select').value = name;
  document.querySelector('meta[name="theme-color"]').content = THEME_BAR[name];
  vp.setTheme(name);
  try { localStorage.setItem(THEME_KEY, name); } catch { /* fine */ }
}

// ---------- shapes panel ----------
function buildShapePanel() {
  const grid = $('#shape-grid');
  grid.innerHTML = '';
  let pics = {};
  try { pics = makeThumbnails(); } catch (e) { console.warn('thumbnails failed', e); }
  for (const type of SHAPE_ORDER) {
    const tile = document.createElement('button');
    tile.className = 'shape-tile';
    tile.type = 'button';
    tile.title = `${SHAPES[type].label}: drag onto the build area, or tap to add`;
    tile.innerHTML = `${pics[type] ? `<img alt="" src="${pics[type]}">` : '<div style="height:56px"></div>'}<span>${SHAPES[type].label}</span>`;
    let drag = null;
    tile.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, moved: false, point: null, id: e.pointerId };
      try { tile.setPointerCapture(e.pointerId); } catch { /* fine */ }
    });
    tile.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true;
      if (!drag.moved) return;
      const r = vp.canvas.getBoundingClientRect();
      const over = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      drag.point = over ? ed.placementPoint(e.clientX, e.clientY) : null;
      ed.showGhost(type, drag.point);
    });
    const end = (e, cancel) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag; drag = null;
      ed.hideGhost();
      if (cancel) return;
      if (!d.moved) ed.addShape(type);
      else if (d.point) ed.addShape(type, d.point);
    };
    tile.addEventListener('pointerup', e => end(e, false));
    tile.addEventListener('pointercancel', e => end(e, true));
    grid.appendChild(tile);
  }
  $('#shapes-toggle').addEventListener('click', () => {
    const p = $('#shapes-panel');
    p.classList.toggle('closed');
    $('#shapes-toggle').setAttribute('aria-expanded', String(!p.classList.contains('closed')));
    $('#shapes-toggle').textContent = p.classList.contains('closed') ? '▴' : '▾';
  });
}

// ---------- Install as an app ----------
// Chrome and Edge give us an "install offer" we can save and use when the Install button is pressed.
// iPhones and Safari don't, so the help box shows the steps for those instead.
let installOffer = null;
let justInstalled = false;
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMacSafari = () => /Macintosh/.test(navigator.userAgent) && /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Firefox/.test(navigator.userAgent) && !isIOS();
function refreshInstallHelp() {
  const installed = isInstalled() || justInstalled;
  $('#install-installed').hidden = !installed;
  $('#install-ready').hidden = installed || !installOffer;
  $('#install-ios').hidden = installed || !!installOffer || !isIOS();
  $('#install-mac-safari').hidden = installed || !!installOffer || !isMacSafari();
  $('#install-other').hidden = installed || !!installOffer || isIOS() || isMacSafari();
  $('#install-btn').hidden = installed || !installOffer;
}
async function runInstall() {
  if (!installOffer) { refreshInstallHelp(); $('#help-dialog').showModal(); return; }
  const offer = installOffer;
  installOffer = null; // each offer can only be used once
  offer.prompt();
  const { outcome } = await offer.userChoice;
  if (outcome === 'accepted') justInstalled = true;
  else toast('No problem. You can install it later from the ? button.');
  refreshInstallHelp();
}
function setupInstall() {
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installOffer = e;
    refreshInstallHelp();
    // On phones the Install button lives in the help box, so give a one-time hint.
    if (matchMedia('(max-width: 760px)').matches && !localStorage.getItem('thakorji.installTip')) {
      localStorage.setItem('thakorji.installTip', '1');
      setTimeout(() => toast('Tip: you can install this app. Tap ? to see how.'), 4000);
    }
  });
  window.addEventListener('appinstalled', () => {
    installOffer = null;
    justInstalled = true;
    refreshInstallHelp();
    toast('Installed! Find Thakorji Model with your other apps.');
  });
  if (isIOS() && !isInstalled() && !localStorage.getItem('thakorji.installTip')) {
    localStorage.setItem('thakorji.installTip', '1');
    setTimeout(() => toast('Tip: you can add this app to your Home Screen. Tap ? to see how.'), 4000);
  }
  $('#install-btn').addEventListener('click', runInstall);
  $('#install-btn-2').addEventListener('click', runInstall);
  refreshInstallHelp();

  // The offline helper only works on https:// websites (and on this computer while testing).
  try {
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('./sw.js').catch(err => console.warn('Offline helper could not start:', err));
    }
  } catch { /* some pages (like a claude.ai link) don't allow it: the app still works */ }
}

// ---------- Design / Slice & Print ----------
// Leaving a model: put every tool back in its drawer so the next model starts clean.
function putAway() {
  setScreen('design');
  sun.exit();
  aiPanel.startFresh();
  ed.setMode('normal');
  if (ed.ruler) ed.removeRuler();
  if (ed.wp.custom) ed.setWorkplane(new THREE.Vector3(), new THREE.Quaternion(), false);
  M.setSelection([]);
}
function setScreen(mode) {
  const slicing = mode === 'slice';
  if (mode === 'photo') { // the photo talker works on the Design screen, so you see the shape while you talk
    if (slicer.active) setScreen('design');
    sun.exit();
    aiPanel.open('photo');
    return;
  }
  if (mode === 'design' && aiPanel.isOpen && aiPanel.tab === 'photo') aiPanel.close();
  if (slicing === slicer.active) return;
  document.body.classList.toggle('slicing', slicing);
  if (slicing) { sun.exit(); aiPanel.close(); }
  if (slicing) slicer.enter(); else slicer.exit();
  markScreen();
}
// Light up the top tab for what's open now.
function markScreen() {
  const now = document.body.classList.contains('slicing') ? 'slice' : aiPanel.isOpen && aiPanel.tab === 'photo' ? 'photo' : 'design';
  document.querySelectorAll('.mode-tabs [data-mode]').forEach(b => {
    const on = b.dataset.mode === now;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
}
function wireModes() {
  aiPanel.onView = markScreen;
  document.querySelectorAll('.mode-tabs [data-mode]').forEach(b => b.addEventListener('click', () => setScreen(b.dataset.mode)));
  $('#export-btn').addEventListener('click', () => slicer.saveSTL());
}

// ---------- toolbar ----------
function wireToolbar() {
  const cmds = {
    copy: () => ed.copy(), paste: () => ed.paste(), duplicate: () => ed.duplicate(), delete: () => ed.deleteSelection(),
    undo: () => M.undo(), redo: () => M.redo(), hide: () => ed.hideSelection(), showAll: () => ed.showAll(),
    group: () => ed.group(), ungroup: () => ed.ungroup(), align: () => ed.toggleMode('align'), mirror: () => ed.toggleMode('mirror'),
    workplane: () => ed.toggleMode('workplane'), ruler: () => ed.toggleRuler(), sun: () => sun.toggle(),
    chat: () => aiPanel.toggle('chat'), picture: () => aiPanel.toggle('picture'),
  };
  document.querySelectorAll('#toolbar [data-cmd]').forEach(b => b.addEventListener('click', () => cmds[b.dataset.cmd]()));
  // On narrow screens the toolbar scrolls sideways: fade the edge that has more buttons, and let the mouse wheel scroll it.
  const bar = $('#toolbar');
  const edges = () => {
    bar.classList.toggle('more-left', bar.scrollLeft > 2);
    bar.classList.toggle('more-right', bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 2);
  };
  bar.addEventListener('scroll', edges, { passive: true });
  bar.addEventListener('wheel', e => {
    if (bar.scrollWidth <= bar.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    bar.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  new ResizeObserver(edges).observe(bar);
  edges();
}
function updateToolbar() {
  document.querySelector('[data-cmd="undo"]').disabled = !M.canUndo();
  document.querySelector('[data-cmd="redo"]').disabled = !M.canRedo();
}

function wireViewButtons() {
  const acts = {
    home: () => vp.home(),
    fit: () => fitView(),
    zoomIn: () => vp.zoomBy(0.8),
    zoomOut: () => vp.zoomBy(1.25),
    ortho: b => {
      const on = !vp.camera.isOrthographicCamera;
      vp.setOrtho(on);
      b.classList.toggle('active', on);
      toast(on ? 'Flat view: no depth, good for measuring.' : 'Depth view.');
    },
  };
  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => acts[b.dataset.view](b)));
}
function fitView() {
  const sel = M.selectedObjects().filter(o => !o.hidden);
  const objs = sel.length ? sel : state.objects.filter(o => !o.hidden);
  vp.fitBox(objs.length ? M.selectionBox(objs) : new THREE.Box3());
}

// ---------- units, snap, theme, name ----------
function buildSnapSelect() {
  const sel = $('#snap-select');
  const opts = M.SNAP_OPTIONS[state.units];
  sel.innerHTML = opts.map(([label, v], i) => `<option value="${i}">${label}</option>`).join('');
  // choose the closest choice to the current snap size
  let best = 0;
  opts.forEach(([, v], i) => { if (Math.abs(v - state.snap) < Math.abs(opts[best][1] - state.snap)) best = i; });
  if (state.snap > 0 && best === 0) best = 1;
  sel.value = String(best);
  state.snap = opts[best][1];
}
function wireSettings() {
  $('#units-select').addEventListener('change', e => {
    state.units = e.target.value;
    vp.setUnits(state.units);
    buildSnapSelect();
    ed.rebuildRuler();
    updateInspector(true);
    M.saveNow();
  });
  $('#snap-select').addEventListener('change', e => {
    state.snap = M.SNAP_OPTIONS[state.units][+e.target.value][1];
    M.saveNow();
  });
  $('#theme-select').addEventListener('change', e => applyTheme(e.target.value));
  $('#design-name').addEventListener('input', e => { state.name = e.target.value.trim() || 'My Design'; M.scheduleSave(); });
  $('#design-name').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  $('#help-btn').addEventListener('click', () => { refreshInstallHelp(); $('#help-dialog').showModal(); });
}

// ---------- keyboard ----------
function wireKeyboard() {
  window.addEventListener('keydown', e => {
    const t = e.target;
    if (t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (home?.isOpen || document.querySelector('dialog[open]')) return;
    if (slicer?.active) {
      // Only view keys work while looking at layers.
      if (e.key.toLowerCase() === 'f') { e.preventDefault(); fitView(); }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const s = $('#layer-slider');
        if (!$('#layer-bar').hidden) { s.value = String(+s.value + (e.key === 'ArrowUp' ? 1 : -1)); slicer.showLayer(+s.value); e.preventDefault(); }
      }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let handled = true;
    if (mod && k === 'z' && !e.shiftKey) M.undo();
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) M.redo();
    else if (mod && k === 'c') ed.copy();
    else if (mod && k === 'v') ed.paste();
    else if (mod && k === 'd') ed.duplicate();
    else if (mod && k === 'g') e.shiftKey ? ed.ungroup() : ed.group();
    else if (mod && k === 'a') ed.selectAll();
    else if (mod && k === 'h') e.shiftKey ? ed.showAll() : ed.hideSelection();
    else if (mod && k === 'l') ed.toggleLock();
    else if (mod && k === 'arrowup') ed.liftBy(1, e.shiftKey);
    else if (mod && k === 'arrowdown') ed.liftBy(-1, e.shiftKey);
    else if (mod) handled = false;
    else if (k === 'delete' || k === 'backspace') ed.deleteSelection();
    else if (k === 'escape') { if (ed.mode !== 'normal') ed.setMode('normal'); else M.setSelection([]); }
    else if (k === 'arrowleft') ed.nudge(-1, 0, e.shiftKey);
    else if (k === 'arrowright') ed.nudge(1, 0, e.shiftKey);
    else if (k === 'arrowup') ed.nudge(0, 1, e.shiftKey);
    else if (k === 'arrowdown') ed.nudge(0, -1, e.shiftKey);
    else if (k === 'h') ed.setHole(true);
    else if (k === 's') ed.setHole(false);
    else if (k === 'l') ed.toggleMode('align');
    else if (k === 'm') ed.toggleMode('mirror');
    else if (k === 'w') ed.toggleMode('workplane');
    else if (k === 'r') ed.toggleRuler();
    else if (k === 'd') ed.dropToPlate();
    else if (k === 'f') fitView();
    else handled = false;
    if (handled) e.preventDefault();
  });
}

// ---------- inspector (shape settings box) ----------
function buildColorRow() {
  const row = $('#insp-colors');
  row.innerHTML = '';
  for (const c of PALETTE) {
    const b = document.createElement('button');
    b.style.background = c;
    b.dataset.color = c;
    b.title = c;
    b.setAttribute('aria-label', `Color ${c}`);
    b.addEventListener('click', () => ed.setColor(c));
    row.appendChild(b);
  }
  const custom = document.createElement('label');
  custom.title = 'Pick any color';
  custom.innerHTML = '+<input type="color" aria-label="Pick any color">';
  custom.querySelector('input').addEventListener('change', e => ed.setColor(e.target.value));
  row.appendChild(custom);
}
function wireInspector() {
  $('#insp-solid').addEventListener('click', () => ed.setHole(false));
  $('#insp-hole').addEventListener('click', () => ed.setHole(true));
  $('#insp-lock').addEventListener('click', () => ed.toggleLock());
  $('#insp-hide').addEventListener('click', () => ed.hideSelection());
  $('#insp-collapse').addEventListener('click', () => {
    const p = $('#inspector');
    p.classList.toggle('collapsed');
    $('#insp-collapse').textContent = p.classList.contains('collapsed') ? '+' : '–';
  });
}
function updateInspector(rebuildParams) {
  const panel = $('#inspector');
  const sel = M.selectedObjects();
  if (!sel.length) { panel.hidden = true; return; }
  panel.hidden = false;
  const one = sel.length === 1 ? sel[0] : null;
  $('#insp-title').textContent = one ? one.name : `${sel.length} shapes`;
  const allHole = sel.every(o => o.hole), allSolid = sel.every(o => !o.hole);
  $('#insp-solid').classList.toggle('on', allSolid);
  $('#insp-hole').classList.toggle('on', allHole);
  $('#insp-swatch').style.background = (sel.find(o => !o.hole) || sel[0]).color;
  document.querySelectorAll('#insp-colors button').forEach(b =>
    b.classList.toggle('on', allSolid && sel.every(o => o.color.toLowerCase() === b.dataset.color)));
  const locked = sel.every(o => o.locked);
  $('#insp-lock').setAttribute('aria-pressed', String(locked));
  $('#insp-lock').title = locked ? 'Unlock (Ctrl+L)' : 'Lock (Ctrl+L)';

  const box = $('#insp-params');
  if (box.contains(document.activeElement) && !rebuildParams) return; // don't disturb typing or sliding
  box.innerHTML = '';
  if (!one || one.type === 'group') {
    if (one) box.innerHTML = '<p class="panel-hint" style="margin:0">A group of shapes. Ungroup it (Ctrl+Shift+G) to change the pieces.</p>';
    return;
  }
  for (const [key, def] of Object.entries(SHAPES[one.type].params)) {
    const wrap = document.createElement('div');
    wrap.className = 'param';
    if (def.type === 'text') {
      wrap.innerHTML = `<div class="row"><span>${def.label}</span></div><input class="txt" maxlength="40">`;
      const inp = wrap.querySelector('input');
      inp.value = one.params[key];
      inp.addEventListener('input', () => ed.setParam(key, inp.value, false));
      inp.addEventListener('change', () => ed.setParam(key, inp.value, true));
      inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
    } else {
      wrap.innerHTML = `<div class="row"><span>${def.label}</span><input class="num" type="number" min="${def.min}" max="${def.max}" step="${def.step}"></div>
        <input type="range" min="${def.min}" max="${def.max}" step="${def.step}" aria-label="${def.label}">`;
      const num = wrap.querySelector('.num'), rng = wrap.querySelector('input[type=range]');
      num.value = rng.value = one.params[key];
      const clamp = v => Math.min(def.max, Math.max(def.min, v));
      rng.addEventListener('input', () => { num.value = rng.value; ed.setParam(key, +rng.value, false); });
      rng.addEventListener('change', () => ed.setParam(key, +rng.value, true));
      num.addEventListener('change', () => {
        const v = parseFloat(num.value);
        if (!isFinite(v)) { num.value = one.params[key]; toast('Please type a number.'); return; }
        const c = clamp(v);
        if (c !== v) toast(`${def.label} goes from ${def.min} to ${def.max}.`);
        num.value = rng.value = c;
        ed.setParam(key, c, true);
      });
      num.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') num.blur(); });
    }
    box.appendChild(wrap);
  }
}

window.addEventListener('error', e => console.error('App error:', e.message));
start().catch(err => {
  console.error(err);
  const el = $('#loading');
  el.classList.add('error');
  el.textContent = 'Thakorji Model could not start: ' + (err?.message || err) + '. Check your internet and reload the page.';
});
