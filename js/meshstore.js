// A storage box (IndexedDB, the browser's built-in database) for big AI-made shapes.
// The design itself only remembers a shape's ID; the shape's many triangles live here.
const DB_NAME = 'thakorji', STORE = 'meshes';
const meshes = new Map(); // id -> { positions: Float32Array, index: Uint32Array }
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });

export const getMesh = id => meshes.get(id);

export async function saveMesh(id, positions, index) {
  meshes.set(id, { positions, index });
  try {
    const db = await openDB();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ id, positions, index, created: Date.now() });
    await done(tx);
    return true;
  } catch (err) {
    console.warn('Could not save the shape for next time:', err);
    return false; // it still works until the page is closed
  }
}

// Load every saved shape (call before showing the design).
export async function loadAllMeshes() {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE, 'readonly');
    const all = await new Promise((resolve, reject) => {
      const r = tx.objectStore(STORE).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    for (const m of all) meshes.set(m.id, { positions: m.positions, index: m.index });
  } catch (err) {
    console.warn('Could not open saved shapes:', err);
  }
}

// Throw away saved shapes that no part of the design uses any more.
export async function pruneMeshes(usedIds) {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const id of [...meshes.keys()]) {
      if (!usedIds.has(id)) { store.delete(id); meshes.delete(id); }
    }
    await done(tx);
  } catch (err) {
    console.warn('Could not tidy saved shapes:', err);
  }
}
