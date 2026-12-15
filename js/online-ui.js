// The Online box (sign in, my designs, sharing link) and the "keep in step" engine that
// sends your changes up and brings friends' changes down while you build together.
import * as M from './model.js';
import { state } from './model.js';
import { cloudConfigured, connectCloud, friendly, packMesh, unpackMesh, MESH_DOC_LIMIT } from './cloud.js';
import { getMesh, saveMesh } from './meshstore.js';
import * as Lib from './library.js';

const $ = id => document.getElementById(id);
const SAVED_KEY = 'thakorji.online.v1';
const FLUSH_MS = 400;

const loadSaved = () => { try { return JSON.parse(localStorage.getItem(SAVED_KEY) || '{}') || {}; } catch { return {}; } };
const store = patch => { try { localStorage.setItem(SAVED_KEY, JSON.stringify({ ...loadSaved(), ...patch })); } catch { /* storage is full or blocked */ } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// every photo-shape ID used by these shapes (including inside groups)
function meshIds(objs, out = new Set()) {
  for (const o of objs) {
    if (o.type === 'mesh' && o.params?.meshId) out.add(o.params.meshId);
    if (o.children) meshIds(o.children, out);
  }
  return out;
}

export class OnlinePanel {
  constructor(vp, ed, toast, home) {
    this.vp = vp; this.ed = ed; this.toast = toast; this.home = home;
    this.cloud = null; this.user = null;
    this.designId = null; this.meta = null;
    this.synced = new Map();     // shape id -> the exact text the online copy has
    this.remoteQueue = [];       // friends' changes waiting until you finish a drag
    this.inflight = 0; this.syncProblem = null;
    this.sentMeshes = new Set();
    this.retryDeletes = new Set();
    this.list = null; this.mode = 'in';
    this.wire();
    this.renderStatus();

    const params = new URLSearchParams(location.search);
    this.sharedId = params.get('d');
    // Connect right away only if there's a reason to: a shared link, or you were online last time.
    if (cloudConfigured() && (this.sharedId || loadSaved().signedIn)) { this.waitingForUser = true; this.connect(); }
    else if (this.sharedId) { // a shared link, but online saving isn't turned on for this copy of the app
      this.sharedId = null;
      this.clearUrl();
      setTimeout(() => this.open(), 0);
    }
  }

  // ---------- connecting ----------
  async connect() {
    if (this.cloud) return this.cloud;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        this.cloud = await connectCloud();
        this.cloud.finishRedirect().catch(e => this.say(e.message, true));
        this.cloud.onUser(u => this.userChanged(u));
        return this.cloud;
      } catch (e) {
        this.connectError = e.message;
        this.waitingForUser = false;
        this.connecting = null;
        this.render();
        return null;
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  async userChanged(u) {
    if (this.signingUp) return; // wait until the nickname is saved too
    const was = this.user?.uid;
    this.user = u;
    this.waitingForUser = false;
    store({ signedIn: !!u });
    if (!u) {
      this.list = null;
      if (this.designId) { this.home.show(); }
      this.render();
      if (this.sharedId) this.open();
      return;
    }
    if (was === u.uid) return;
    this.render();
    if (this.sharedId) {
      const id = this.sharedId;
      this.sharedId = null;
      await this.openShared(id);
    } else if (this.wantShare) {
      await this.shareCurrent();
    }
    this.refreshList();
  }

  // ---------- the Online box ----------
  wire() {
    $('online-btn').addEventListener('click', () => this.open());
    $('on-google').addEventListener('click', () => this.run(async () => { await this.cloud.signInGoogle(); }));
    document.querySelectorAll('[data-on-mode]').forEach(b => b.addEventListener('click', () => { this.mode = b.dataset.onMode; this.say(''); this.render(); }));
    $('on-forgot').addEventListener('click', () => { this.mode = 'reset'; this.say(''); this.render(); });
    $('on-email-form').addEventListener('submit', e => { e.preventDefault(); this.submitEmail(); });
    $('on-signout').addEventListener('click', () => this.run(async () => {
      await Promise.race([this.flushNow(), sleep(4000)]); // with no internet, don't wait forever
      await this.cloud.signOut();
    }));
    $('on-save').addEventListener('click', () => this.run(() => this.saveOnline()));
    $('online-dialog').addEventListener('close', () => { this.wantShare = false; });
    $('on-link').addEventListener('change', e => {
      const on = e.target.checked; // read it before the box redraws
      if (this.meta) this.meta.linkOn = on;
      this.run(async () => {
        try { await this.cloud.setLink(this.designId, on); }
        catch (err) { if (this.meta) this.meta.linkOn = !on; throw err; }
      });
    });
    $('on-copy').addEventListener('click', () => this.copyLink());
    M.onChange(kind => {
      if (!this.designId) return;
      if (kind === 'history') { this.applyQueue(); this.scheduleFlush(); }
    });
    // A drag can end without changing anything: still let friends' waiting changes in.
    window.addEventListener('pointerup', () => setTimeout(() => this.applyQueue(), 0));
    // Leaving the page: send what's waiting right away.
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.flushNow(); });
    window.addEventListener('pagehide', () => this.flushNow());
    window.addEventListener('online', () => this.renderStatus());
    window.addEventListener('offline', () => this.renderStatus());

    $('design-name').addEventListener('input', () => {
      if (!this.designId) return;
      clearTimeout(this.nameTimer);
      this.nameTimer = setTimeout(() => this.sendName(), 800);
    });
  }

  async open() {
    const d = $('online-dialog');
    if (!d.open) d.showModal();
    this.render();
    if (!cloudConfigured()) return;
    this.connectError = null;
    await this.connect();
    this.render();
    if (this.user) this.refreshList();
  }

  say(msg, bad = false) {
    const el = $('on-msg');
    el.textContent = msg;
    el.classList.toggle('err', !!bad);
  }

  // Run a button's job: show "busy", and turn any problem into a friendly message.
  async run(job) {
    if (this.busy) return;
    this.busy = true; this.render();
    try { await job(); }
    catch (e) { if (e.kind !== 'cancel') { this.say(e.message, true); if (!$('online-dialog').open) this.toast(e.message); } }
    finally { this.busy = false; this.render(); }
  }

  submitEmail() {
    const email = $('on-email').value.trim(), pass = $('on-pass').value, nick = $('on-nick').value.trim();
    if (this.mode === 'reset') {
      if (!email) return this.say('Type your email first.', true);
      return this.run(async () => {
        await this.cloud.resetPassword(email);
        this.mode = 'in';
        this.say('If that email has an account, a link to make a new password is on its way. Check the inbox.');
      });
    }
    if (this.mode === 'up' && !nick) return this.say('Pick a nickname first. Friends will see it.', true);
    this.run(async () => {
      if (this.mode === 'up') {
        this.signingUp = true;
        try { await this.cloud.signUpEmail(email, pass, nick); }
        finally { this.signingUp = false; }
        setTimeout(() => this.userChanged(this.cloud.me()), 0); // now with the nickname
      } else {
        await this.cloud.signInEmail(email, pass);
      }
      $('on-pass').value = '';
      this.say('');
    });
  }

  // Ask for the newest list of your online models (the homepage shows it).
  async refreshList() {
    if (!this.user || !this.cloud) return;
    const uid = this.user.uid;
    try {
      const list = await this.cloud.myDesigns(uid);
      if (this.user?.uid !== uid) return;
      this.list = list;
      this.listProblem = null;
    } catch (e) {
      this.listProblem = e.message;
    }
    this.home.render();
  }

  // ---------- choices ----------
  ask(text, buttons) {
    const d = $('on-choice');
    $('on-choice-text').textContent = text;
    const row = $('on-choice-buttons');
    row.innerHTML = '';
    return new Promise(resolve => {
      const finish = v => { d.close(); resolve(v); };
      buttons.forEach((b, i) => {
        if (i === buttons.length - 1 && buttons.length > 1) row.appendChild(document.createElement('span'));
        const el = document.createElement('button');
        el.textContent = b.label;
        el.className = b.primary ? 'primary' : 'sp-reset';
        el.addEventListener('click', () => finish(b.value));
        row.appendChild(el);
      });
      d.onclose = () => resolve(null);
      d.oncancel = () => resolve(null);
      d.showModal();
    });
  }

  // ---------- opening, saving, sharing ----------
  // Wait until another button's job is finished.
  async free() { while (this.busy) await sleep(50); }

  // Put the model on the plate online, so it can be shared and opened anywhere.
  async saveOnline() {
    if (!this.user || this.designId || !M.file.id) return !!this.designId;
    if (!navigator.onLine) throw friendly({ code: 'unavailable' });
    const fileId = M.file.id, user = this.user, name = state.name;
    if (this.saving) return false;
    this.saving = true;
    try {
      const objects = JSON.parse(JSON.stringify(state.objects));
      const id = await this.cloud.createDesign(user, name, objects);
      Lib.setOnline(fileId, id, user.uid);
      if (M.file.id === fileId && this.user?.uid === user.uid) {
        this.attach(id, 'created', { objects });
        this.scheduleFlush(); // anything you changed while it was being saved
        if (state.name !== name) this.track(this.cloud.rename(id, state.name));
      } else {
        // You already went somewhere else: send up the newest saved copy.
        const now = Lib.readModel(fileId);
        if (now) {
          const keep = new Set(now.objects.map(o => o.id));
          for (const m of meshIds(now.objects)) this.sendMesh(m, id);
          await this.cloud.writeObjects(id, now.objects.map((o, n) => ({ id: o.id, d: JSON.stringify(o), n })),
            objects.filter(o => !keep.has(o.id)).map(o => o.id), user.uid);
          if (now.name !== name) await this.cloud.rename(id, now.name);
        } else {
          await this.cloud.deleteDesign(id); // it was thrown away while it was being saved
          this.refreshList();
        }
      }
      return true;
    } finally {
      this.saving = false;
    }
  }
  // A new model was made: if you're signed in, put it online by itself.
  async newModelMade() {
    if (!this.user) return;
    try { await this.saveOnline(); }
    catch (e) { console.warn(e); this.toast("Saved on this device only for now. Press the cloud button to put it online."); }
  }

  openModel(id, name = 'Model') {
    let entry = Lib.findOnline(id);
    if (!entry || !Lib.readModel(entry.id)) {
      if (entry) Lib.removeModel(entry.id);
      entry = Lib.createModel({ name, onlineId: id, uid: this.user.uid });
    } else if (entry.uid !== this.user.uid) Lib.setOnline(entry.id, id, this.user.uid);
    this.home.openLocal(entry.id); // the copy on this device shows right away…
    this.attach(id, 'open');       // …then the newest online one takes its place
  }

  async openShared(id) {
    await this.free();
    await this.run(async () => {
      let meta;
      try {
        meta = await this.cloud.join(id, this.user);
      } catch (e) {
        this.clearUrl();
        throw e;
      }
      if (M.file.id) this.home.show(); // put away whatever was open
      this.openModel(id, meta.name);
      $('online-dialog').close();
      if (!meta.memberIds.includes(this.user.uid)) this.toast("You're in! Everyone builds on this same model.");
    });
  }

  // Make the open model shareable and show its link.
  async shareCurrent() {
    this.wantShare = true;
    await this.open();
    if (!this.user || !this.wantShare) return; // after signing in, this carries on by itself
    this.wantShare = false;
    await this.free();
    await this.run(async () => {
      while (this.saving) await sleep(50);
      if (!this.designId && !(await this.saveOnline())) return;
      for (let i = 0; i < 60 && this.designId && !this.meta; i++) await sleep(50);
      if (this.meta && this.meta.owner === this.user.uid && !this.meta.linkOn) {
        await this.cloud.setLink(this.designId, true);
        if (this.meta) this.meta.linkOn = true;
      }
    });
  }

  async renameModel(id, name) {
    try { await this.cloud.rename(id, name); }
    catch (e) { this.toast(e.message); return false; }
    const d = this.list?.find(x => x.id === id);
    if (d) d.name = name;
    return true;
  }
  async deleteModel(id) {
    try { await this.cloud.deleteDesign(id); }
    catch (e) { this.toast(e.message); return false; }
    if (this.list) this.list = this.list.filter(d => d.id !== id);
    return true;
  }
  // Going back to the homepage: send the last changes up, then stop listening.
  leave() {
    if (!this.designId) return;
    if (this.nameTimer) this.sendName();
    this.applyQueue();
    this.flushNow();
    this.detach();
  }
  // A model made just now that nobody else has joined: safe to throw away if it's still empty.
  get justMine() {
    return !!this.designId && this.bornNow && !!this.meta && !this.meta.linkOn && this.meta.memberIds.length === 1;
  }

  linkFor(id) {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('d', id);
    return u.toString();
  }
  async copyLink() {
    const url = this.linkFor(this.designId);
    try { await navigator.clipboard.writeText(url); this.toast('Link copied. Send it to a friend!'); }
    catch { $('on-link-url').select(); this.toast('Press Ctrl+C (or ⌘C) to copy the link.'); }
  }
  setUrl(id) {
    const u = new URL(location.href);
    if (id) u.searchParams.set('d', id); else u.searchParams.delete('d');
    try { history.replaceState(null, '', u); } catch { /* some pages don't allow it */ }
  }
  clearUrl() { this.setUrl(null); }

  // ---------- keeping in step ----------
  attach(id, how, { objects } = {}) {
    this.bornNow = how === 'created';
    if (this.designId) this.detach();
    this.designId = id;
    this.meta = null;
    this.synced = new Map();
    this.remoteQueue = [];
    this.syncProblem = null;
    this.sentMeshes = new Set();
    this.retryDeletes = new Set();
    this.how = how;
    this.before = new Map(state.objects.map(o => [o.id, JSON.stringify(o)])); // how the plate looked before the online copy arrived
    if (how === 'created') {
      objects.forEach(o => this.synced.set(o.id, JSON.stringify(o)));
      for (const m of meshIds(objects)) this.sendMesh(m);
    }
    this.setUrl(id);
    this.unwatch = this.cloud.watch(id, {
      onMeta: (meta, fromCache) => { if (meta || !fromCache) this.gotMeta(meta); }, // not here yet isn't the same as deleted
      onObjects: snap => this.gotObjects(snap),
      onError: e => this.watchFailed(e),
    });
    this.render();
  }

  detach() {
    this.unwatch?.();
    this.unwatch = null;
    clearTimeout(this.flushTimer);
    this.designId = null;
    this.meta = null;
    this.synced = new Map();
    this.remoteQueue = [];
    this.clearUrl();
    this.render();
  }

  // The online copy is gone for you: keep building on the copy that's on this device.
  lost(message) {
    const fileId = M.file.id;
    this.detach();
    if (fileId) Lib.setOnline(fileId, null);
    this.toast(message);
    if (!state.objects.length) this.home.show(); // it never arrived, so there's nothing to keep
  }
  watchFailed(e) {
    this.lost(e.kind === 'denied' ? "You can't open that model any more. Your copy stays on this device." : e.message);
  }

  gotMeta(meta) {
    if (!meta) {
      this.lost('This model was deleted by its owner. Your copy stays on this device.');
      return;
    }
    this.meta = meta;
    if (meta.name !== state.name && !this.nameTimer && document.activeElement !== $('design-name')) {
      state.name = meta.name;
      $('design-name').value = meta.name;
      M.scheduleSave();
    }
    this.render();
  }

  gotObjects({ changes, all, fromCache }) {
    if (this.how === 'open') {
      if (fromCache && !all.length && state.objects.length) return; // no internet yet: keep showing the copy from this device
      // The online copy is the real one: put it on the plate.
      const sorted = all.filter(x => x.d).sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
      let objs = [];
      for (const x of sorted) { try { objs.push(JSON.parse(x.d)); this.synced.set(x.id, x.d); } catch { /* a broken shape is skipped */ } }
      // Anything you changed while waiting for it stays changed.
      const here = new Set(state.objects.map(o => o.id));
      objs = objs.filter(o => here.has(o.id) || !this.before.has(o.id));
      for (const o of state.objects) {
        if (this.before.get(o.id) === JSON.stringify(o)) continue;
        const at = objs.findIndex(x => x.id === o.id);
        if (at >= 0) objs[at] = o; else objs.push(o);
      }
      const wasEmpty = !this.before.size;
      M.loadDesign(this.meta?.name || state.name, objs);
      $('design-name').value = state.name;
      this.fetchMissingMeshes(objs);
      if (wasEmpty && objs.length) this.vp.fitBox(M.selectionBox(objs.filter(o => !o.hidden)));
      this.how = 'live';
      this.scheduleFlush();
      return;
    }
    this.how = 'live';
    const fromFriends = changes.filter(c => !c.pending);
    if (!fromFriends.length) return;
    this.remoteQueue.push(...fromFriends);
    this.applyQueue();
  }

  // Put friends' changes on the plate (but never in the middle of your drag).
  applyQueue() {
    if (!this.remoteQueue.length || this.ed.drag) return;
    const queue = this.remoteQueue;
    this.remoteQueue = [];
    const patches = [];
    const added = [];
    for (const c of queue) {
      const local = M.byId(c.id);
      const localText = local ? JSON.stringify(local) : null;
      const syncedText = this.synced.has(c.id) ? this.synced.get(c.id) : null;
      if (localText !== syncedText) continue; // you changed it too: yours is on its way up and wins
      if (c.type === 'removed') {
        if (!this.synced.has(c.id)) continue;
        this.synced.delete(c.id);
        patches.push(arr => { const i = arr.findIndex(o => o.id === c.id); if (i >= 0) arr.splice(i, 1); });
      } else {
        if (c.d === syncedText) continue;
        let obj;
        try { obj = JSON.parse(c.d); } catch { continue; }
        this.synced.set(c.id, c.d);
        added.push(obj);
        patches.push(arr => {
          const i = arr.findIndex(o => o.id === c.id);
          const copy = JSON.parse(c.d);
          if (i >= 0) arr[i] = copy; else arr.push(copy);
        });
      }
    }
    if (!patches.length) return;
    const patch = arr => patches.forEach(p => p(arr));
    patch(state.objects);
    M.rebaseHistory(patch); // so Undo only undoes YOUR changes
    const ids = new Set(state.objects.map(o => o.id));
    const keep = [...state.selection].filter(id => ids.has(id));
    const selChanged = keep.length !== state.selection.size;
    state.selection = new Set(keep);
    M.emit('objects');
    if (selChanged) M.emit('selection');
    M.scheduleSave();
    this.fetchMissingMeshes(added);
  }

  sendName() {
    clearTimeout(this.nameTimer);
    this.nameTimer = 0;
    if (this.designId) this.track(this.cloud.rename(this.designId, state.name));
  }
  scheduleFlush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
  }
  flushNow() { clearTimeout(this.flushTimer); return this.flush(); }

  // Send up every shape that is different from the online copy.
  flush() {
    if (!this.designId || !this.cloud || !this.user || this.how === 'open') return Promise.resolve();
    const upserts = [], deletes = [], now = new Set();
    state.objects.forEach((o, n) => {
      now.add(o.id);
      const d = JSON.stringify(o);
      if (this.synced.get(o.id) !== d) upserts.push({ id: o.id, d, n, obj: o });
    });
    for (const id of this.synced.keys()) if (!now.has(id)) deletes.push(id);
    for (const id of this.retryDeletes) if (!now.has(id) && !deletes.includes(id)) deletes.push(id);
    this.retryDeletes.clear();
    if (!upserts.length && !deletes.length) return Promise.resolve();
    for (const u of upserts) this.synced.set(u.id, u.d);
    for (const id of deletes) this.synced.delete(id);
    for (const m of meshIds(upserts.map(u => u.obj))) this.sendMesh(m); // photo shapes go up first
    const p = this.cloud.writeObjects(this.designId, upserts.map(({ id, d, n }) => ({ id, d, n })), deletes, this.user.uid);
    return this.track(p, () => {
      // The online copy didn't take these: next time, send them again.
      for (const u of upserts) if (this.synced.get(u.id) === u.d) this.synced.delete(u.id);
      for (const id of deletes) this.retryDeletes.add(id);
    });
  }

  track(promise, undo) {
    const id = this.designId;
    this.inflight++;
    this.renderStatus();
    return promise.then(
      () => { this.syncProblem = null; },
      e => {
        this.toast(e.message);
        if (id !== this.designId) return; // about a model that isn't open any more
        this.syncProblem = e;
        // The online copy didn't take these changes: forget what we thought it had,
        // so the next change sends everything that's different again.
        if (e.kind === 'denied') this.lost("You can't change that model any more. Your copy stays on this device.");
        else undo?.();
      },
    ).finally(() => { this.inflight--; this.renderStatus(); });
  }

  sendMesh(meshId, designId = this.designId) {
    const open = designId === this.designId;
    if (open && this.sentMeshes.has(meshId)) return;
    const m = getMesh(meshId);
    if (!m) return;
    const packed = packMesh(m);
    if (packed.p.length + packed.i.length > MESH_DOC_LIMIT) {
      this.toast('One photo shape is too big to save online. It stays on this device.');
      return;
    }
    if (open) this.sentMeshes.add(meshId);
    this.track(this.cloud.putMesh(designId, meshId, packed, this.user.uid), () => { if (open) this.sentMeshes.delete(meshId); });
  }

  async fetchMissingMeshes(objs) {
    const need = [...meshIds(objs)].filter(id => !getMesh(id));
    if (!need.length || !this.designId) return;
    const designId = this.designId;
    let got = 0;
    for (const id of need) {
      try {
        const data = await this.cloud.getMesh(designId, id);
        if (!data) continue;
        const { positions, index } = unpackMesh(data);
        await saveMesh(id, positions, index);
        this.sentMeshes.add(id);
        got++;
      } catch (e) { console.warn('Could not bring down a photo shape:', e); }
    }
    if (got && designId === this.designId) {
      M.forgetMissingShapes();
      M.emit('objects');
    }
  }

  // ---------- drawing the box and the little status word ----------
  renderStatus() {
    const el = $('online-status');
    if (!this.designId) { el.hidden = true; $('online-btn').title = 'Online: save this model online and share it'; return; }
    el.hidden = false;
    let word, cls = 'saved';
    if (!navigator.onLine) { word = 'Offline: will save later'; cls = 'warn'; }
    else if (this.inflight > 0) { word = 'Saving…'; cls = 'saving'; }
    else if (this.syncProblem) { word = 'Not saved online'; cls = 'warn'; }
    else word = 'Saved online';
    const people = this.meta ? this.meta.memberIds.length : 1;
    $('online-btn').title = 'Online: ' + word + (people > 1 ? ` · ${people} people build this model together` : '');
    $('online-btn').setAttribute('aria-label', 'Online: ' + word);
    el.className = 'online-status ' + cls;
    $('online-btn').classList.toggle('on', true);
    const sw = $('on-sync-word');
    if (sw) sw.textContent = { 'Saved online': 'All changes are saved.', 'Saving…': 'Saving…' }[word] || word + '.';
  }

  render() {
    const configured = cloudConfigured();
    const show = (id, on) => { $(id).hidden = !on; };
    show('on-off', !configured);
    show('on-loading', configured && !this.cloud && !this.connectError);
    show('on-problem', configured && !!this.connectError && !this.cloud);
    $('on-problem').textContent = this.connectError || '';
    const signedOut = configured && !!this.cloud && !this.user;
    show('on-signin', signedOut);
    show('on-account', configured && !!this.user);
    $('online-btn').classList.toggle('on', !!this.designId);

    if (signedOut) {
      show('on-signin-why', !!this.sharedId);
      document.querySelectorAll('[data-on-mode]').forEach(b => b.classList.toggle('on', b.dataset.onMode === this.mode));
      show('on-nick-row', this.mode === 'up');
      show('on-pass-row', this.mode !== 'reset');
      show('on-forgot', this.mode === 'in');
      $('on-pass').required = this.mode !== 'reset';
      $('on-pass').autocomplete = this.mode === 'up' ? 'new-password' : 'current-password';
      $('on-submit').textContent = { in: 'Sign in', up: 'Make my account', reset: 'Send reset link' }[this.mode];
      $('on-google').disabled = $('on-submit').disabled = !!this.busy;
    }

    if (this.user) {
      $('on-name').textContent = this.user.name;
      document.querySelectorAll('.on-dname').forEach(e => { e.textContent = state.name; });
      show('on-this-head', !!M.file.id);
      show('on-this-local', !this.designId && !!M.file.id);
      show('on-this-online', !!this.designId);
      $('on-save').disabled = !!this.busy;
      if (this.designId) {
        const owner = this.meta?.owner === this.user.uid;
        const linkOn = !!this.meta?.linkOn;
        $('on-link').checked = linkOn;
        $('on-link').disabled = !owner || !!this.busy;
        $('on-link-url').value = this.linkFor(this.designId);
        $('on-link-url').closest('.ais-row').hidden = !linkOn && owner;
        $('on-link-note').textContent = owner
          ? (linkOn ? 'Friends open the link and sign in, then you build together. Turn this off to stop new people joining.'
                    : 'Turn this on to share. Friends will need to sign in too.')
          : `Only the owner${this.meta?.ownerName ? ' (' + this.meta.ownerName + ')' : ''} can change sharing.`;
        const names = this.meta ? this.meta.memberIds.map(id => this.meta.memberNames[id] || 'Friend') : [this.user.name];
        $('on-people').textContent = names.join(', ');
      }
    }
    this.home.render();
    this.renderStatus();
  }
}
