// The bookshelf: every model saved on this device.
// Each model has its own box in the browser's storage, plus one small list that says what's on the shelf.
// A model that lives online also keeps a copy here, so it opens fast.
const INDEX_KEY = 'thakorji.library.v1';
const MODEL_KEY = 'thakorji.model.';
const THUMB_KEY = 'thakorji.thumb.';
const OLD_KEY = 'thakorji.design.v1';        // where the app kept its one and only design before
const OLD_DONE_KEY = 'thakorji.design.moved';

const parse = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };
const get = key => { try { return localStorage.getItem(key); } catch { return null; } };
const newId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// [{ id, name, updated, onlineId, uid }]; onlineId is set when the model lives online.
export function listModels() {
  const list = parse(get(INDEX_KEY), []);
  return Array.isArray(list) ? list.filter(e => e && e.id) : [];
}
const writeIndex = list => localStorage.setItem(INDEX_KEY, JSON.stringify(list));
export const findModel = id => listModels().find(e => e.id === id) || null;
export const findOnline = onlineId => listModels().find(e => e.onlineId === onlineId) || null;

export function createModel({ name, objects = [], onlineId = null, uid = null }) {
  const entry = { id: newId(), name, updated: Date.now(), onlineId, uid };
  localStorage.setItem(MODEL_KEY + entry.id, JSON.stringify({ v: 1, name, objects }));
  writeIndex([...listModels(), entry]);
  return entry;
}
export function readModel(id) {
  const data = parse(get(MODEL_KEY + id), null);
  return data && Array.isArray(data.objects) ? data : null;
}
// Returns true if something really changed (so just looking at a model doesn't make it "newest").
export function saveModel(id, name, objects) {
  const text = JSON.stringify({ v: 1, name, objects });
  if (text === get(MODEL_KEY + id)) return false;
  localStorage.setItem(MODEL_KEY + id, text);
  const list = listModels();
  const e = list.find(x => x.id === id);
  if (e) Object.assign(e, { name, updated: Date.now() });
  else list.push({ id, name, updated: Date.now(), onlineId: null, uid: null });
  writeIndex(list);
  return true;
}
export function renameModel(id, name) {
  const data = readModel(id);
  if (data) saveModel(id, name, data.objects);
}
export function setOnline(id, onlineId, uid = null) {
  const list = listModels();
  const e = list.find(x => x.id === id);
  if (!e) return;
  Object.assign(e, { onlineId, uid });
  writeIndex(list);
}
export function removeModel(id) {
  writeIndex(listModels().filter(e => e.id !== id));
  localStorage.removeItem(MODEL_KEY + id);
  localStorage.removeItem(THUMB_KEY + id);
}

// "Model 1", "Model 2", … skipping names already used
export function nextName(taken = []) {
  const used = new Set([...listModels().map(e => e.name), ...taken]);
  let n = 1;
  while (used.has(`Model ${n}`)) n++;
  return `Model ${n}`;
}

export const getThumb = id => get(THUMB_KEY + id);
export function setThumb(id, url) {
  try {
    if (url) localStorage.setItem(THUMB_KEY + id, url); else localStorage.removeItem(THUMB_KEY + id);
  } catch { /* pictures are extra: skip when storage is full */ }
}

// The app used to remember just one design. Put it on the shelf (the old copy is left alone, as a spare).
export function bringInOldDesign() {
  const text = get(OLD_KEY);
  if (!text || text === get(OLD_DONE_KEY)) return;
  const old = parse(text, null);
  if (old && Array.isArray(old.objects) && old.objects.length) {
    createModel({ name: old.name || 'My Design', objects: old.objects });
  }
  localStorage.setItem(OLD_DONE_KEY, text);
}

// Every shape in every saved model, or null if one can't be read (then nothing may be thrown away).
export function allObjects() {
  const out = [];
  for (const e of listModels()) {
    const m = readModel(e.id);
    if (!m) return null;
    out.push(...m.objects);
  }
  return out;
}
