// The homepage: every model as a card. Make a new one, open one, or share one so everyone builds on it.
import * as M from './model.js';
import { state } from './model.js';
import * as Lib from './library.js';

const $ = id => document.getElementById(id);
const EMPTY_PICTURE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>';

export class HomePage {
  // putAway(): turns off everything that belongs to the model being left
  constructor({ vp, ed, toast, putAway }) {
    Object.assign(this, { vp, ed, toast, putAway });
    this.online = null; // set by main.js
    $('home-btn').addEventListener('click', () => this.show());
    $('home-new').addEventListener('click', () => this.newModel());
    $('home-account').addEventListener('click', () => this.online.open());
    $('home-grid').addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const item = this.items.find(i => i.key === b.closest('.home-card').dataset.key);
      if (item) this[b.dataset.act](item);
    });
    $('rename-form').addEventListener('submit', e => { e.preventDefault(); this.finishRename(); });
    $('rename-cancel').addEventListener('click', () => $('rename-dialog').close());
    window.addEventListener('focus', () => { if (this.isOpen) { this.render(); this.online?.refreshList(); } });
    M.onChange(kind => { if (kind === 'objects') this.pictureSoon(); });
  }
  get isOpen() { return !$('home').hidden; }

  // ---------- going home and leaving home ----------
  show() {
    if (M.file.id) {
      document.activeElement?.blur?.(); // finish any typing first
      this.putAway();
      this.takePicture();
      const e = Lib.findModel(M.file.id);
      // a new model nobody touched isn't worth a card
      const blank = e && (!e.onlineId || this.online.justMine) && state.objects.length === 0 && /^Model \d+$/.test(state.name);
      this.online?.leave();
      M.closeFile();
      if (blank) {
        Lib.removeModel(e.id);
        if (e.onlineId) this.online.deleteModel(e.onlineId);
      }
    }
    $('home').hidden = false;
    this.lock(true);
    this.render();
    this.online?.refreshList();
  }
  hide() {
    $('home').hidden = true;
    this.lock(false);
    this.vp.resize();
  }
  // While home is open, the editor behind it can't be clicked or reached with the Tab key.
  lock(on) {
    document.body.classList.toggle('at-home', on);
    $('topbar').inert = on;
    $('workspace').inert = on;
  }

  // ---------- pictures for the cards ----------
  takePicture() {
    if (!M.file.id) return;
    const shown = state.objects.filter(o => !o.hidden);
    const url = shown.length ? this.vp.picture(M.selectionBox(shown)) : '';
    if (url !== null) Lib.setThumb(M.file.id, url);
  }
  pictureSoon() {
    clearTimeout(this.pictureTimer);
    this.pictureTimer = setTimeout(() => {
      const busy = this.ed.drag || document.hidden || document.body.matches('.slicing, .sun-on, .ai-open');
      if (!this.isOpen && !busy) this.takePicture();
    }, 2500);
  }

  // ---------- the cards ----------
  collect() {
    const on = this.online, items = [], user = on?.user;
    const shelf = Lib.listModels();
    if (user && on.list) {
      for (const d of on.list) {
        const copy = shelf.find(e => e.onlineId === d.id);
        items.push({ key: 'o' + d.id, onlineId: d.id, id: copy?.id, name: d.name, updated: d.updatedAt,
          mine: d.owner === user.uid, owner: d.ownerName, people: d.memberIds.length });
      }
    } else if (user) { // signed in, but the online list can't be reached: show the copies on this device
      for (const e of shelf.filter(e => e.onlineId && e.uid === user.uid)) {
        items.push({ key: 'o' + e.onlineId, onlineId: e.onlineId, id: e.id, name: e.name, updated: e.updated, mine: false, people: 1 });
      }
    }
    for (const e of shelf.filter(e => !e.onlineId)) items.push({ key: 'd' + e.id, id: e.id, name: e.name, updated: e.updated, mine: true });
    return items.sort((a, b) => b.updated - a.updated);
  }
  render() {
    if (!this.isOpen) return;
    const on = this.online;
    this.items = this.collect();
    const grid = $('home-grid');
    grid.querySelectorAll('.home-card').forEach(c => c.remove());
    for (const item of this.items) grid.appendChild(this.card(item));

    const who = $('home-account');
    who.querySelector('span').textContent = on?.user ? on.user.name : 'Sign in';
    who.title = on?.user ? 'Your account' : 'Sign in to build together and see your models on other devices';
    let hint = '';
    if (on?.connecting || on?.waitingForUser) hint = 'Getting your online models…';
    else if (on?.user && !on.list) hint = on.listProblem || 'Getting your online models…';
    else if (!on?.user && Lib.listModels().some(e => e.onlineId)) hint = 'Sign in to see your online models.';
    else if (!this.items.length) hint = 'No models yet. Press New model to start building.';
    $('home-hint').textContent = hint;
  }
  card(item) {
    const el = document.createElement('article');
    el.className = 'home-card';
    el.dataset.key = item.key;
    const open = document.createElement('button');
    open.className = 'home-open';
    open.dataset.act = 'openItem';
    const pic = document.createElement('span');
    pic.className = 'home-pic';
    const url = item.id && Lib.getThumb(item.id);
    if (url && url.startsWith('data:image/')) { const img = new Image(); img.alt = ''; img.src = url; pic.appendChild(img); }
    else pic.innerHTML = EMPTY_PICTURE;
    const name = document.createElement('b');
    name.textContent = item.name;
    const sub = document.createElement('small');
    const bits = [new Date(item.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })];
    if (!item.onlineId) bits.push('on this device');
    else if (!item.mine && item.owner) bits.push(`by ${item.owner}`);
    if (item.people > 1) bits.push(`${item.people} people`);
    else if (item.onlineId && item.mine) bits.push('online');
    sub.textContent = bits.join(' · ');
    open.append(pic, name, sub);

    const acts = document.createElement('div');
    acts.className = 'home-acts';
    const add = (label, act, cls = '') => {
      const b = document.createElement('button');
      b.textContent = label; b.dataset.act = act; b.className = cls;
      b.setAttribute('aria-label', `${label} ${item.name}`);
      acts.appendChild(b);
    };
    add('Share', 'share');
    add('Rename', 'rename');
    if (item.mine) add('Delete', 'remove', 'home-del');
    el.append(open, acts);
    return el;
  }

  // ---------- what the buttons do ----------
  openItem(item) {
    if (item.onlineId) this.online.openModel(item.onlineId, item.name);
    else this.openLocal(item.id);
  }
  openLocal(id) {
    if (!M.openFile(id)) { this.toast("That model can't be opened. Its saved copy is broken."); return false; }
    this.hide();
    if (state.objects.length) this.vp.fitBox(M.selectionBox(state.objects.filter(o => !o.hidden)));
    return true;
  }
  newModel() {
    let entry;
    try { entry = Lib.createModel({ name: Lib.nextName((this.online?.list || []).map(d => d.name)) }); }
    catch { this.toast("There's no room left to save on this device. Delete an old model first."); return; }
    this.openLocal(entry.id);
    this.vp.home();
    this.online.newModelMade(); // signed in: it goes online by itself, ready to share
  }
  share(item) {
    this.openItem(item);
    if (M.file.id) this.online.shareCurrent();
  }
  rename(item) {
    this.renaming = item;
    $('rename-input').value = item.name;
    $('rename-dialog').showModal();
    $('rename-input').select();
  }
  async finishRename() {
    const item = this.renaming, name = $('rename-input').value.trim();
    $('rename-dialog').close();
    if (!item || !name || name === item.name) return;
    if (item.onlineId && !(await this.online.renameModel(item.onlineId, name))) return;
    if (item.id) Lib.renameModel(item.id, name);
    this.render();
  }
  async remove(item) {
    const shared = item.people > 1;
    const yes = await this.online.ask(
      `Delete "${item.name}"${shared ? ' for everyone who builds on it' : ''}? This can't be undone.`,
      [{ label: 'Delete', value: true }, { label: 'Keep it', value: false, primary: true }],
    );
    if (!yes) return;
    if (item.onlineId && !(await this.online.deleteModel(item.onlineId))) return;
    if (item.id) Lib.removeModel(item.id);
    this.toast('Deleted.');
    this.render();
  }
}
