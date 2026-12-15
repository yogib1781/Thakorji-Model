// The design's "notebook": every shape, where it is, its color, and the undo history.
import * as THREE from 'three';
import { getShapeGeometry, SHAPES, defaultParams } from './shapes.js';
import { combine } from './csg.js';
import { readModel, saveModel } from './library.js';

export const MM_PER_IN = 25.4;
const PREFS_KEY = 'thakorji.prefs.v1';

export const state = {
  name: 'My Design',
  objects: [],
  selection: new Set(),
  units: 'mm',
  snap: 1, // millimeters; 0 means "off"
};

// ---------- little message system so parts of the app can hear about changes ----------
const listeners = new Set();
export const onChange = fn => listeners.add(fn);
export const emit = kind => listeners.forEach(fn => fn(kind));

export const newId = () => 'o' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- units ----------
export const SNAP_OPTIONS = {
  mm: [['Off', 0], ['0.1 mm', 0.1], ['0.25 mm', 0.25], ['0.5 mm', 0.5], ['1 mm', 1], ['2 mm', 2], ['5 mm', 5], ['10 mm', 10]],
  in: [['Off', 0], ['1/32 in', MM_PER_IN / 32], ['1/16 in', MM_PER_IN / 16], ['1/8 in', MM_PER_IN / 8], ['1/4 in', MM_PER_IN / 4], ['1/2 in', MM_PER_IN / 2], ['1 in', MM_PER_IN]],
};
export const toDisplay = mm => state.units === 'in' ? mm / MM_PER_IN : mm;
export const fromDisplay = v => state.units === 'in' ? v * MM_PER_IN : v;
export function fmt(mm) {
  const v = toDisplay(mm);
  const digits = state.units === 'in' ? 3 : 2;
  return String(Number(v.toFixed(digits)));
}
export const unitLabel = () => (state.units === 'in' ? 'in' : 'mm');
export function snapValue(v, step = state.snap) {
  return step > 0 ? Math.round(v / step) * step : v;
}

// ---------- transforms ----------
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
export function objMatrix(obj, target = new THREE.Matrix4()) {
  return target.compose(
    _p.fromArray(obj.pos), _q.fromArray(obj.quat), _s.fromArray(obj.scale));
}
export function setObjMatrix(obj, m) {
  m.decompose(_p, _q, _s);
  obj.pos = _p.toArray().map(clean);
  obj.quat = _q.toArray();
  obj.scale = _s.toArray().map(v => (Math.abs(v) < 1e-6 ? 1e-6 : v));
}
const clean = v => Math.round(v * 1e6) / 1e6;

// ---------- shapes ----------
export function geometryOf(obj) {
  return obj.type === 'group' ? groupGeometry(obj) : getShapeGeometry(obj.type, obj.params);
}

const groupCache = new Map();
// A photo shape arrived from online: groups made with its stand-in box must be rebuilt.
export function forgetMissingShapes() {
  for (const key of [...groupCache.keys()]) if (key.includes('"type":"mesh"')) groupCache.delete(key);
}
function groupGeometry(obj) {
  const key = JSON.stringify(obj.children);
  let g = groupCache.get(key);
  if (!g) {
    const { geometry } = combine(obj.children.map(c => ({
      geometry: geometryOf(c), matrix: objMatrix(c, new THREE.Matrix4()), hole: c.hole,
    })));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    g = geometry;
    groupCache.set(key, g);
  }
  return g;
}

export function localSize(obj) {
  const g = geometryOf(obj);
  if (!g.boundingBox) g.computeBoundingBox();
  const s = new THREE.Vector3();
  g.boundingBox.getSize(s);
  return s.multiply(new THREE.Vector3(...obj.scale.map(Math.abs)));
}

export function createShape(type, position) {
  const def = SHAPES[type];
  const params = defaultParams(type);
  const geom = getShapeGeometry(type, params); // may throw if text letters aren't ready
  geom.computeBoundingBox();
  const h = geom.boundingBox.max.y - geom.boundingBox.min.y;
  return {
    id: newId(), type, name: def.label, color: def.color, hole: false,
    pos: [position.x, h / 2, position.z], quat: [0, 0, 0, 1], scale: [1, 1, 1],
    params, locked: false, hidden: false,
  };
}

// World box around one shape, measured from its real corners and curves.
const _box = new THREE.Box3();
export function worldBox(obj, target = new THREE.Box3()) {
  const g = geometryOf(obj);
  const m = objMatrix(obj, _m);
  target.makeEmpty();
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  // Walk the points (fast enough for these shapes; very large shapes are sampled).
  const step = Math.max(1, Math.floor(pos.count / 20000));
  for (let i = 0; i < pos.count; i += step) {
    v.fromBufferAttribute(pos, i).applyMatrix4(m);
    target.expandByPoint(v);
  }
  return target;
}
export function selectionBox(objs = selectedObjects()) {
  const box = new THREE.Box3();
  for (const o of objs) box.union(worldBox(o, _box));
  return box;
}

export const byId = id => state.objects.find(o => o.id === id);
export const selectedObjects = () => state.objects.filter(o => state.selection.has(o.id));
export const editableSelection = () => selectedObjects().filter(o => !o.locked);

export function setSelection(ids) {
  state.selection = new Set(ids);
  emit('selection');
}

// ---------- history (undo / redo) ----------
const history = { stack: [], index: -1 };
const MAX_HISTORY = 150;
const snapshot = () => JSON.stringify(state.objects);

export function resetHistory() {
  history.stack = [snapshot()];
  history.index = 0;
  emit('history');
}
export function commit() {
  const s = snapshot();
  if (s === history.stack[history.index]) return false;
  history.stack.splice(history.index + 1);
  history.stack.push(s);
  if (history.stack.length > MAX_HISTORY) history.stack.shift();
  history.index = history.stack.length - 1;
  emit('history');
  emit('objects');
  scheduleSave();
  return true;
}
function restore(s) {
  state.objects = JSON.parse(s);
  const ids = new Set(state.objects.map(o => o.id));
  state.selection = new Set([...state.selection].filter(id => ids.has(id)));
  emit('objects');
  emit('selection');
  emit('history');
  scheduleSave();
}
// A friend changed something online: make the same change in every undo step too,
// so Undo only takes back YOUR changes and never theirs.
export function rebaseHistory(patch) {
  history.stack = history.stack.map(st => { const a = JSON.parse(st); patch(a); return JSON.stringify(a); });
  emit('history');
}
// Swap in a whole different design (opening one from online).
export function loadDesign(name, objects) {
  state.name = name || 'My Design';
  state.objects = objects;
  state.selection = new Set();
  resetHistory();
  emit('objects');
  emit('selection');
  emit('name');
  scheduleSave();
}
export const canUndo = () => history.index > 0;
export const canRedo = () => history.index < history.stack.length - 1;
export function undo() { if (canUndo()) restore(history.stack[--history.index]); }
export function redo() { if (canRedo()) restore(history.stack[++history.index]); }

// ---------- saving on this device ----------
export const file = { id: null }; // which model on the shelf is open (null: none, we're on the homepage)
let saveTimer = 0;
export function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
export function saveNow() {
  clearTimeout(saveTimer);
  try {
    if (file.id) saveModel(file.id, state.name, state.objects);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ units: state.units, snap: state.snap }));
  } catch (e) {
    emit('save-failed');
  }
}
export function openFile(id) {
  saveNow();
  const data = readModel(id);
  if (!data) return false;
  file.id = id;
  loadDesign(data.name, data.objects);
  return true;
}
export function closeFile() {
  saveNow();
  file.id = null;
  loadDesign('', []);
}
export function loadPrefs() {
  try {
    const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (!prefs) return;
    if (prefs.units === 'in' || prefs.units === 'mm') state.units = prefs.units;
    if (typeof prefs.snap === 'number') state.snap = prefs.snap;
  } catch { /* broken settings are ignored */ }
}
