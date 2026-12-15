// The "post office" to the online service (Google Firebase, free Spark plan):
// accounts, the list of your designs, and each design's shapes.
// Every shape is its own small letter (document), so two friends changing
// different shapes at the same time never bump into each other.
import { FIREBASE_CONFIG } from './online-config.js';

const SDK_VERSION = '13.4.0';
const SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/`;
const MAX_BATCH = 450; // the service allows 500 changes in one go; stay under it

// For testing on this computer only: http://localhost/?testcloud uses a pretend service.
const testMode = () =>
  /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('testcloud');

export const cloudConfigured = () =>
  testMode() || !!(FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);

export class CloudError extends Error {
  constructor(kind, message, code = '') { super(message); this.kind = kind; this.code = code; }
}

// Turn the service's error codes into words a kid can act on.
export function friendly(err) {
  if (err instanceof CloudError) return err;
  const code = String(err?.code || '').replace(/^(auth|firestore)\//, '');
  const say = (kind, msg) => new CloudError(kind, msg, code);
  if (/api-key|invalid-app-id|project-not-found|configuration-not-found/.test(code)) {
    return say('setup', "The online settings look wrong. A grown-up should paste them again (PUT-IT-ONLINE.md, Part 2, step 5).");
  }
  switch (code) {
    case 'invalid-credential': case 'wrong-password': case 'user-not-found': case 'invalid-login-credentials':
      return say('login', "That email and password don't match. Check them, or press Forgot password.");
    case 'email-already-in-use': return say('login', 'That email already has an account. Press Sign in instead.');
    case 'weak-password': return say('login', 'The password needs at least 6 letters or numbers.');
    case 'invalid-email': return say('login', "That doesn't look like an email address.");
    case 'missing-password': return say('login', 'Type your password too.');
    case 'too-many-requests': return say('busy', 'Too many tries. Wait a few minutes, then try again.');
    case 'popup-closed-by-user': case 'cancelled-popup-request': case 'user-cancelled':
      return say('cancel', 'Sign-in was closed before it finished.');
    case 'unauthorized-domain':
      return say('setup', "This web address isn't allowed to sign in yet. A grown-up needs to add it in Firebase (see PUT-IT-ONLINE.md, Part 2, step 6).");
    case 'operation-not-allowed':
      return say('setup', "This way of signing in isn't turned on yet. A grown-up can turn it on in Firebase (see PUT-IT-ONLINE.md, Part 2, step 4).");
    case 'network-request-failed': case 'unavailable':
      return say('offline', "Can't reach the internet right now. Your work is still saved on this device.");
    case 'permission-denied':
      return say('denied', "You're not allowed into that model. Its owner may have turned off the sharing link.");
    case 'not-found': return say('gone', 'That model was deleted.');
    case 'resource-exhausted': case 'quota-exceeded':
      return say('resting', 'The free online space is resting: it used up its free turns for today. Your work is saved on this device and goes online tomorrow.');
    default:
      console.warn('Online problem:', err);
      return say('other', 'Something went wrong online. Your work is still saved on this device. Try again in a moment.');
  }
}

let sdkPromise = null;
function loadSDK() {
  if (!sdkPromise) {
    sdkPromise = (async () => {
      if (testMode()) return (await import('../test/fake-firebase.js')).sdk;
      const [app, auth, fs] = await Promise.all([
        import(SDK_BASE + 'firebase-app.js'),
        import(SDK_BASE + 'firebase-auth.js'),
        import(SDK_BASE + 'firebase-firestore.js'),
      ]);
      return { ...app, ...auth, ...fs };
    })();
    sdkPromise.catch(() => { sdkPromise = null; }); // let a later try load it again
  }
  return sdkPromise;
}

export async function connectCloud() {
  if (!cloudConfigured()) throw new CloudError('setup', "Online saving isn't turned on yet.");
  let sdk;
  try { sdk = await loadSDK(); }
  catch { throw new CloudError('offline', "Can't reach the internet right now. Your work is still saved on this device."); }
  return new Cloud(sdk, testMode() ? { apiKey: 'test', projectId: 'test' } : FIREBASE_CONFIG);
}

class Cloud {
  constructor(sdk, config) {
    const s = (this.s = sdk);
    this.app = s.initializeApp(config);
    this.auth = s.getAuth(this.app);
    try {
      // Keep a copy on this device, so it opens fast and changes made offline go up later.
      this.db = s.initializeFirestore(this.app, {
        localCache: s.persistentLocalCache({ tabManager: s.persistentMultipleTabManager() }),
      });
    } catch {
      this.db = s.getFirestore(this.app);
    }
  }

  // ---------- accounts ----------
  person(u) { return u ? { uid: u.uid, name: (u.displayName || '').trim() || 'Friend' } : null; }
  onUser(cb) { return this.s.onAuthStateChanged(this.auth, u => cb(this.person(u))); }
  me() { return this.person(this.auth.currentUser); }

  async signInGoogle() {
    const s = this.s, provider = new s.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await s.signInWithPopup(this.auth, provider);
    } catch (err) {
      // Some installed apps (like on iPhone) block pop-up windows: go to Google's page instead.
      if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(err?.code)) {
        await s.signInWithRedirect(this.auth, provider);
        return;
      }
      throw friendly(err);
    }
  }
  async finishRedirect() {
    try { await this.s.getRedirectResult(this.auth); } catch (err) { throw friendly(err); }
  }
  async signInEmail(email, password) {
    try { await this.s.signInWithEmailAndPassword(this.auth, email, password); } catch (err) { throw friendly(err); }
  }
  async signUpEmail(email, password, nickname) {
    try {
      const cred = await this.s.createUserWithEmailAndPassword(this.auth, email, password);
      await this.s.updateProfile(cred.user, { displayName: nickname });
    } catch (err) { throw friendly(err); }
  }
  async resetPassword(email) {
    try { await this.s.sendPasswordResetEmail(this.auth, email); } catch (err) { throw friendly(err); }
  }
  async signOut() { await this.s.signOut(this.auth); }

  // ---------- designs ----------
  designRef(id) { return this.s.doc(this.db, 'designs', id); }
  objectsCol(id) { return this.s.collection(this.db, 'designs', id, 'objects'); }
  meshesCol(id) { return this.s.collection(this.db, 'designs', id, 'meshes'); }

  async myDesigns(uid) {
    const s = this.s;
    try {
      const snap = await s.getDocs(s.query(s.collection(this.db, 'designs'), s.where('memberIds', 'array-contains', uid)));
      const list = snap.docs.map(d => ({ id: d.id, ...plainMeta(d.data()) }));
      return list.sort((a, b) => b.updatedAt - a.updatedAt);
    } catch (err) { throw friendly(err); }
  }

  // Make a new online design from what's on the plate now.
  async createDesign(user, name, objects) {
    const s = this.s, ref = s.doc(s.collection(this.db, 'designs'));
    try {
      await s.setDoc(ref, {
        name, owner: user.uid, ownerName: user.name, memberIds: [user.uid], memberNames: { [user.uid]: user.name },
        linkOn: false, createdAt: s.serverTimestamp(), updatedAt: s.serverTimestamp(),
      });
    } catch (err) { throw friendly(err); }
    const ups = objects.map((o, n) => ({ id: o.id, d: JSON.stringify(o), n }));
    await this.writeObjects(ref.id, ups, [], user.uid, false);
    return ref.id;
  }

  // Come into a design someone shared: add yourself to its list of people.
  async join(id, user) {
    const s = this.s, ref = this.designRef(id);
    let snap;
    try { snap = await s.getDoc(ref); } catch (err) { throw friendly(err); }
    if (!snap.exists()) throw friendly({ code: 'not-found' });
    const data = snap.data();
    if (!data.memberIds.includes(user.uid)) {
      try {
        await s.updateDoc(ref, { memberIds: s.arrayUnion(user.uid), ['memberNames.' + user.uid]: user.name });
      } catch (err) { throw friendly(err); }
    }
    return plainMeta(data);
  }

  // Send changed shapes up. Returns a promise that finishes when the service has them
  // (while offline it waits, and the changes go up when the internet comes back).
  writeObjects(id, upserts, deletes, by, touch = true) {
    const s = this.s, col = this.objectsCol(id), ops = [];
    for (const u of upserts) ops.push(b => b.set(s.doc(col, u.id), { d: u.d, n: u.n, by }));
    for (const oid of deletes) ops.push(b => b.delete(s.doc(col, oid)));
    if (touch) ops.push(b => b.update(this.designRef(id), { updatedAt: s.serverTimestamp() }));
    return this.runOps(ops);
  }
  runOps(ops) {
    const commits = [];
    for (let i = 0; i < ops.length; i += MAX_BATCH) {
      const b = this.s.writeBatch(this.db);
      ops.slice(i, i + MAX_BATCH).forEach(op => op(b));
      commits.push(b.commit());
    }
    return Promise.all(commits).catch(err => { throw friendly(err); });
  }

  rename(id, name) {
    return this.s.updateDoc(this.designRef(id), { name, updatedAt: this.s.serverTimestamp() }).catch(err => { throw friendly(err); });
  }
  setLink(id, on) {
    return this.s.updateDoc(this.designRef(id), { linkOn: !!on }).catch(err => { throw friendly(err); });
  }

  // Delete a design for everyone (only its owner may).
  async deleteDesign(id) {
    const s = this.s;
    try {
      const [objs, meshes] = await Promise.all([s.getDocs(this.objectsCol(id)), s.getDocs(this.meshesCol(id))]);
      const ops = [...objs.docs, ...meshes.docs].map(d => b => b.delete(d.ref));
      ops.push(b => b.delete(this.designRef(id)));
      await this.runOps(ops);
    } catch (err) { throw friendly(err); }
  }

  // Listen for changes: the design's name/sharing, and every shape.
  watch(id, { onMeta, onObjects, onError }) {
    const s = this.s;
    const fail = err => onError(friendly(err));
    const offMeta = s.onSnapshot(this.designRef(id), snap => onMeta(snap.exists() ? plainMeta(snap.data()) : null, snap.metadata.fromCache), fail);
    let first = true;
    const offObjs = s.onSnapshot(this.objectsCol(id), snap => {
      const changes = snap.docChanges().map(c => ({
        type: c.type, id: c.doc.id, d: c.doc.data().d, n: c.doc.data().n, pending: c.doc.metadata.hasPendingWrites,
      }));
      const all = snap.docs.map(d => ({ id: d.id, d: d.data().d, n: d.data().n }));
      onObjects({ initial: first, changes, all, fromCache: snap.metadata.fromCache });
      first = false;
    }, fail);
    return () => { offMeta(); offObjs(); };
  }

  // ---------- big photo shapes ----------
  putMesh(id, meshId, data, by) {
    return this.s.setDoc(this.s.doc(this.meshesCol(id), meshId), { ...data, by }).catch(err => { throw friendly(err); });
  }
  async getMesh(id, meshId) {
    try {
      const snap = await this.s.getDoc(this.s.doc(this.meshesCol(id), meshId));
      return snap.exists() ? snap.data() : null;
    } catch (err) { throw friendly(err); }
  }
}

function plainMeta(d) {
  const t = d.updatedAt;
  return {
    name: d.name || 'My Design', owner: d.owner, ownerName: d.ownerName || '', linkOn: !!d.linkOn,
    memberIds: d.memberIds || [], memberNames: d.memberNames || {},
    updatedAt: t && typeof t.toMillis === 'function' ? t.toMillis() : (typeof t === 'number' ? t : Date.now()),
  };
}

// ---------- packing a photo shape small enough to send ----------
// Each corner's position is stored as a number from 0 to 65535 inside the shape's box
// (plenty exact: 50 mm / 65535 is less than a thousandth of a millimeter).
const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = str => { const bin = atob(str), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };

export function packMesh({ positions, index }) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const k = i % 3; if (positions[i] < min[k]) min[k] = positions[i]; if (positions[i] > max[k]) max[k] = positions[i]; }
  const q = new Uint16Array(positions.length);
  for (let i = 0; i < positions.length; i++) { const k = i % 3, span = max[k] - min[k] || 1; q[i] = Math.round(((positions[i] - min[k]) / span) * 65535); }
  const big = positions.length / 3 > 65535;
  const idx = big ? Uint32Array.from(index) : Uint16Array.from(index);
  return { v: 1, min, max, big, p: toB64(new Uint8Array(q.buffer)), i: toB64(new Uint8Array(idx.buffer)) };
}
export function unpackMesh(m) {
  const q = new Uint16Array(fromB64(m.p).buffer), positions = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) { const k = i % 3; positions[i] = m.min[k] + (q[i] / 65535) * (m.max[k] - m.min[k] || 1); }
  const ib = fromB64(m.i).buffer;
  const index = Uint32Array.from(m.big ? new Uint32Array(ib) : new Uint16Array(ib));
  return { positions, index };
}
export const MESH_DOC_LIMIT = 1_000_000; // the service's size limit for one letter, with room to spare
