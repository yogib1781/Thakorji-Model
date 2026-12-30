// The helper panel: Chat (talk-to-3D), Picture (flat picture -> raised shape), Photo (photo -> 3D with AI).
// Every result is shown first as a see-through preview on the build plate, then you press Add or Try again.
import { inLinkPage } from './linkpage.js';
import * as THREE from 'three';
import * as M from './model.js';
import { SHAPES } from './shapes.js';
import { grayOf, autoThreshold, pictureToPaths, encodePaths } from './imagetrace.js';
import { saveMesh } from './meshstore.js';
import { recipeToObjects } from './sculpt.js';
import { loadAISettings, saveAISettings, askForModel, pickModel, sculptPhoto, mainItem, talkAboutPhoto, findInPhoto, AIError } from './ai.js';
import { describe, newState, applyChange, freshTry, stateToObjects, easyWish, shortThing, withExtras, isChange } from './phototalk.js';
import { findPhotos, getPhoto } from './photos.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const SIDE_NAMES = { front: 'Front', back: 'Back', left: '← Side', right: 'Side →' };

export class AIPanel {
  constructor(vp, ed, toast) {
    this.vp = vp; this.ed = ed; this.toast = toast;
    this.tab = 'chat';
    this.history = [];      // chat turns sent to the AI
    this.preview = null;    // { group, objs, kind }
    this.busy = false;
    this.wireTabs();
    this.wireChat();
    this.wirePicture();
    this.wirePhoto();
    this.wireSettings();
    this.renderChat();
    // On phones the panel covers the bottom of the view; tell the view so previews show above it.
    this.phone = matchMedia('(max-width: 760px)');
    const report = () => this.vp.setBottomCover(this.isOpen && this.phone.matches ? $('ai-panel').offsetHeight + 60 : 0);
    new ResizeObserver(report).observe($('ai-panel'));
    this.phone.addEventListener('change', report);
    this.reportCover = report;
  }

  // ---------- open / close ----------
  get isOpen() { return !$('ai-panel').hidden; }
  toggle(tab) {
    if (this.isOpen && this.tab === tab) this.close();
    else this.open(tab);
  }
  open(tab = this.tab) {
    $('ai-panel').hidden = false;
    document.body.classList.add('ai-open');
    this.reportCover();
    this.showTab(tab);
  }
  close() {
    this.clearPreview();
    $('ai-panel').hidden = true;
    document.body.classList.remove('ai-open');
    this.reportCover();
    document.querySelectorAll('[data-cmd="chat"],[data-cmd="picture"]').forEach(b => b.classList.remove('active'));
    this.onView?.();
  }
  showTab(tab) {
    if (tab !== this.tab) this.clearPreview();
    this.tab = tab;
    document.querySelectorAll('#ai-panel [data-ai-tab]').forEach(b => {
      const on = b.dataset.aiTab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    for (const t of ['chat', 'picture', 'photo']) $(`ai-${t}`).hidden = t !== tab;
    document.querySelector('[data-cmd="chat"]')?.classList.toggle('active', tab === 'chat');
    document.querySelector('[data-cmd="picture"]')?.classList.toggle('active', tab === 'picture');
    this.onView?.();
    if (tab === 'chat') setTimeout(() => $('chat-input').focus(), 0);
    if (tab === 'picture' && this.pic) this.updatePicture();
    if (tab === 'photo' && this.photoState && !this.photoAdded) this.showPhotoPreview();
  }
  wireTabs() {
    document.querySelectorAll('#ai-panel [data-ai-tab]').forEach(b => b.addEventListener('click', () => this.showTab(b.dataset.aiTab)));
    $('ai-close').addEventListener('click', () => this.close());
  }

  // ---------- the see-through preview ----------
  // objs use floor-centered positions (like addPrepared expects).
  showPreview(objs, kind) {
    this.clearPreview();
    const group = new THREE.Group();
    const center = this.ed.viewCenterPoint(), q = this.ed.wp.q;
    group.position.copy(center);
    group.quaternion.copy(q);
    for (const o of objs) {
      const geo = o.previewGeometry || M.geometryOf(o);
      const mat = new THREE.MeshStandardMaterial({
        color: o.hole ? 0x9e9e9e : o.color, transparent: true, opacity: o.hole ? 0.3 : 0.6, depthWrite: false, roughness: 0.6,
      });
      const mesh = new THREE.Mesh(geo, mat);
      M.objMatrix(o, mesh.matrix);
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
    this.vp.scene.add(group);
    this.preview = { group, objs, kind };
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    if (!box.isEmpty()) this.vp.fitBox(box);
    this.vp.requestRender();
  }
  clearPreview() {
    if (!this.preview) return;
    this.vp.scene.remove(this.preview.group);
    this.preview.group.traverse(o => o.material?.dispose());
    this.preview = null;
    this.vp.requestRender();
  }
  // Turn the preview into real shapes in the design.
  commitPreview() {
    if (!this.preview) return false;
    const objs = this.preview.objs.map(o => {
      const { previewGeometry, meshData, ...c } = o;
      if (meshData) { // smooth shapes live in the big-shape storage box
        saveMesh(c.params.meshId, meshData.positions, meshData.index).then(ok => {
          if (!ok) this.toast('Added! (It could not be saved for next time on this device, so save an STL to keep it.)');
        });
      }
      return c;
    });
    const needsGroup = objs.length > 1 && objs.some(o => o.hole);
    this.clearPreview();
    this.ed.addPrepared(objs, { group: needsGroup });
    return true;
  }

  // ---------- chat (talk-to-3D) ----------
  wireChat() {
    $('chat-form').addEventListener('submit', e => {
      e.preventDefault();
      const text = $('chat-input').value.trim();
      if (!text || this.busy) return;
      $('chat-input').value = '';
      const talk = this.lastRecipeMsg?.talk;
      if (talk && isChange(text, talk.state)) { this.changeSculpt(talk, text); return; }
      this.history.push({ role: 'user', text });
      this.log.push({ who: 'me', text });
      this.ask(false);
    });
    $('chat-log').addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      if (b.dataset.act === 'add') {
        const msg = this.lastRecipeMsg;
        if (!this.preview) msg.show(); // the preview was put away: bring it back first
        if (this.commitPreview()) { msg.added = true; this.renderChat(); this.toast('Added to your design!'); }
      } else if (b.dataset.act === 'photo') {
        const { photos } = this.log[+b.dataset.m];
        this.buildPhoto(photos[+b.dataset.i], { photos });
      } else if (b.dataset.act === 'photo-again') {
        this.buildPhoto(this.lastRecipeMsg.photo, { photos: this.lastRecipeMsg.photos, seed: Math.floor(Math.random() * 1e6) });
      } else if (b.dataset.act === 'sculpt') {
        // your own words find better photos than the model's name, when they're short ("a swan")
        const said = this.log.slice(0, this.log.indexOf(this.lastRecipeMsg)).findLast(m => m.who === 'me')?.text || '';
        this.offerPhotos(shortThing(said) || this.lastRecipeMsg.name);
      } else if (b.dataset.act === 'talk') {
        this.talkAbout(this.lastRecipeMsg.talk);
      } else if (b.dataset.act === 'again') {
        if (this.history.at(-1)?.role === 'model') this.history.pop();
        this.ask(true);
      } else if (b.dataset.act === 'settings') {
        this.openSettings();
      }
    });
    this.log = [];
  }
  // A different model is open now: forget the old chat, and ignore answers still on their way.
  startFresh() {
    this.round = (this.round || 0) + 1;
    this.close();
    this.log = [];
    this.history = [];
    this.resetPhoto();
    this.renderChat();
  }
  async ask(tryAgain) {
    if (this.busy) return;
    const round = this.round;
    this.setBusy(true);
    this.clearPreview();
    this.log.push({ who: 'ai', thinking: true, text: tryAgain ? 'Trying a different idea… This can take a minute.' : 'Thinking… A good model can take a minute.' });
    this.renderChat();
    const thinking = this.log.at(-1);
    const said = this.history.at(-1).text, { thing, then: extras } = withExtras(said), first = this.history.length === 1;
    let sculpt = null; // photos of the thing, when it should be sculpted right away
    try {
      let recipe;
      try { recipe = await askForModel(this.history, { tryAgain }); }
      catch (err) { // the chat helpers are resting or busy: sculpting a real thing works without them
        if (!thing || !['resting', 'busy'].includes(err?.kind) || !(await findPhotos(thing).then(p => (sculpt = p), () => null))) throw err;
        recipe = { reply: '', findPhoto: thing, parts: [], then: extras };
      }
      if (round !== this.round) return;
      if (!recipe.findPhoto && recipe.smooth && thing && first && !tryAgain) { // a round, real thing: sculpted looks better than parts
        const photos = await findPhotos(thing).catch(() => null);
        if (round !== this.round) return;
        if (photos) { sculpt = photos; Object.assign(recipe, { findPhoto: thing, then: extras }); }
      }
      if (recipe.findPhoto) {
        thinking.text = `Looking for photos of ${recipe.findPhoto}…`;
        this.renderChat();
        const photos = sculpt || await findPhotos(recipe.findPhoto);
        sculpt = null;
        if (round !== this.round) return;
        this.history.push({ role: 'model', text: JSON.stringify({ reply: recipe.reply, find_photo: recipe.findPhoto, parts: [] }) });
        if (/\b(photo|picture|image)s?\b/i.test(said)) Object.assign(thinking, { thinking: false, text: 'Which photo should I build? Tap one.', photos });
        else { this.log.splice(this.log.indexOf(thinking), 1); sculpt = { photos, then: recipe.then }; }
        return;
      }
      const { objs, skipped } = recipeToObjects(recipe);
      this.history.push({ role: 'model', text: JSON.stringify(recipe) });
      thinking.show = () => this.showPreview(objs, 'chat');
      Object.assign(thinking, { thinking: false, text: recipe.reply + (skipped ? ` (${skipped} word part${skipped > 1 ? 's' : ''} left out because the letters didn't load.)` : ''), recipe: true, name: recipe.name });
      this.lastRecipeMsg = thinking;
      this.showPreview(objs, 'chat');
    } catch (err) {
      console.warn(err);
      const msg = err instanceof AIError ? err.message : 'Something went wrong. Try again.';
      Object.assign(thinking, { thinking: false, text: msg, error: true, needsKey: err?.kind === 'nokey' || err?.kind === 'key' });
    } finally {
      this.setBusy(false);
      this.renderChat();
      if (sculpt?.photos && round === this.round) this.buildPhoto(null, sculpt);
    }
  }
  // You asked to change the sculpted shape: that happens on the Photo screen, where undo and the photos are too.
  changeSculpt(talk, words) {
    this.log.push({ who: 'me', text: words }, { who: 'ai', text: "I'm changing it on the Photo to 3D screen. Keep talking to me there!" });
    this.renderChat();
    this.talkAbout(talk);
    this.photoSay('me', words);
    return this.photoJob(() => this.talkPhoto(words), words);
  }
  // Find photos of the thing the chat just built from shapes, to sculpt a smoother one.
  async offerPhotos(name) {
    if (this.busy) return;
    const round = this.round, msg = { who: 'ai', thinking: true, text: `Looking for photos of ${name}…` };
    this.setBusy(true);
    this.log.push(msg);
    this.renderChat();
    try {
      const photos = await findPhotos(name);
      Object.assign(msg, { thinking: false, text: 'Which photo should I sculpt? Tap one.', photos });
    } catch (err) {
      console.warn(err);
      Object.assign(msg, { thinking: false, text: err instanceof AIError ? err.message : "I couldn't find photos right now. Try again.", error: true });
    } finally {
      this.setBusy(false);
      if (round === this.round) this.renderChat();
    }
  }
  // Sculpt the main item of a photo the chat found. With no photo picked, use the first one that shows the whole thing clearly.
  // photos: the other choices, to show under the result. then: more changes to make afterwards, in words.
  async buildPhoto(photo, { photos = null, then = '', seed = 1234 } = {}) {
    if (this.busy) return;
    const round = this.round;
    this.setBusy(true);
    this.clearPreview();
    const msg = { who: 'ai', thinking: true, text: 'Getting the photo…' };
    const say = t => { msg.text = t; if (round === this.round) this.renderChat(); };
    this.log.push(msg);
    say(msg.text);
    try {
      let file, cut, spare = null;
      for (const p of photo ? [photo] : photos.slice(0, 4)) {
        try {
          say('Getting the photo…');
          file = await getPhoto(p);
          say('Finding the main item…');
          cut = await mainItem(file);
        } catch (err) { if (photo) throw err; console.warn(err); continue; }
        if (round !== this.round) return;
        if (photo || (cut && !cut.clipped)) { photo = p; spare = null; break; }
        if (cut && !spare) spare = { p, file, cut };
      }
      if (spare) ({ p: photo, file, cut } = spare);
      if (!photo) throw new AIError('unclear', "I couldn't find a photo that shows it clearly. Try other words, or use your own photo in Photo to 3D.");
      const made = await sculptPhoto(file, { cuts: cut ? { front: cut } : {}, seed, onStatus: say });
      if (round !== this.round) return;
      let text = 'Here is the main item from the photo, in 3D! Want something different? Press "Change it".';
      const state = newState(made, made.color || SHAPES.mesh.color);
      const objs = stateToObjects(state, photo.title, (data, n) => this.photoObject(data, n));
      msg.talk = { file, cut, state, item: photo.title };
      if (photos?.length > 1) text += ' Or tap a different photo.';
      msg.show = () => this.showPreview(objs, 'chat');
      Object.assign(msg, { thinking: false, text, recipe: true, name: photo.title, photo, photos });
      this.lastRecipeMsg = msg;
      msg.show();
    } catch (err) {
      console.warn(err);
      Object.assign(msg, { thinking: false, text: err instanceof AIError ? err.message : 'Something went wrong. Tap a photo to try again.', error: true, photos });
    } finally {
      this.setBusy(false);
      if (round === this.round) this.renderChat();
    }
    if (then && msg.talk && round === this.round) await this.changeSculpt(msg.talk, then);
  }
  renderChat() {
    const log = $('chat-log');
    const hasKey = !!loadAISettings().geminiKey;
    let html = '';
    if (!this.log.length) {
      html += `<div class="chat-msg ai">Hi! Tell me what to build and I'll make it. Try: <i>"a pencil holder with stars"</i>, <i>"a swan"</i>, or <i>"find a photo of a castle and build it"</i>.</div>`;
      const where = inLinkPage() ? 'Claude' : `a free AI service on the internet${hasKey ? ' (Google Gemini)' : ''}`;
      html += `<div class="chat-msg ai note">No account needed. What you type goes to ${where}, so don't type private things like your name or address.</div>`;
    }
    for (const [n, m] of this.log.entries()) {
      if (m.who === 'me') { html += `<div class="chat-msg me">${esc(m.text)}</div>`; continue; }
      html += `<div class="chat-msg ai${m.error ? ' err' : ''}${m.thinking ? ' thinking' : ''}">${m.name ? `<b>${esc(m.name)}</b><br>` : ''}${esc(m.text)}`;
      if (m.needsKey) html += ` <button class="chip" data-act="settings">Open AI settings</button>`;
      if (m.photos) {
        html += '<div class="chat-photos">' + m.photos.map((p, i) => `<figure><button data-act="photo" data-m="${n}" data-i="${i}" ${this.busy ? 'disabled' : ''} aria-label="Build ${esc(p.title)}"><img src="${esc(p.url)}" alt="" loading="lazy"></button>`
          + `<figcaption><b>${esc(p.title)}</b><br>Photo: ${p.page ? `<a href="${esc(p.page)}" target="_blank" rel="noopener">${esc(p.credit)}</a>` : esc(p.credit)}</figcaption></figure>`).join('') + '</div>';
      }
      if (m.recipe && m === this.lastRecipeMsg) {
        html += m.added ? '<div class="chat-done">✓ Added</div>'
          : `<div class="chat-actions"><span class="sp-hint">See the preview on your build plate.</span><button class="primary" data-act="add">Add</button><button class="chip" data-act="${m.photo ? 'photo-again' : 'again'}">Try again</button>${m.talk ? '<button class="chip" data-act="talk">Change it</button>' : m.photo ? '' : '<button class="chip" data-act="sculpt">Sculpt from a photo</button>'}</div>`;
      }
      if (m.error && m === this.log.at(-1) && this.history.at(-1)?.role === 'user') {
        html += `<div class="chat-actions"><button class="chip" data-act="again">Try again</button></div>`;
      }
      html += '</div>';
    }
    log.innerHTML = html;
    log.scrollTop = log.scrollHeight;
    if (this.log.at(-1)?.photos && !this.log.at(-1).recipe) log.lastElementChild.scrollIntoView({ block: 'start' }); // start at the first photo
  }

  // ---------- picture -> raised shape (no AI) ----------
  wirePicture() {
    const pick = $('pic-file');
    $('pic-choose').addEventListener('click', () => pick.click());
    pick.addEventListener('change', () => { if (pick.files[0]) this.loadPicture(pick.files[0]); pick.value = ''; });
    const drop = $('ai-picture');
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', e => {
      e.preventDefault(); drop.classList.remove('drag');
      const f = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
      if (f) this.loadPicture(f); else this.toast('Please drop a picture file.');
    });
    let t;
    const later = () => { clearTimeout(t); t = setTimeout(() => this.updatePicture(), 120); };
    $('pic-cut').addEventListener('input', () => { $('pic-cut-val').textContent = $('pic-cut').value; later(); });
    $('pic-invert').addEventListener('change', later);
    for (const id of ['pic-size', 'pic-thick']) $(id).addEventListener('change', () => {
      const el = $(id), lo = +el.min, hi = +el.max;
      let v = parseFloat(el.value);
      if (!Number.isFinite(v)) { v = +el.defaultValue; this.toast('Please type a number.'); }
      el.value = Math.min(hi, Math.max(lo, v));
      later();
    });
    $('pic-add').addEventListener('click', () => {
      if (!this.preview || this.preview.kind !== 'picture') { this.toast('Choose a picture first.'); return; }
      this.commitPreview();
      this.toast('Added your picture shape!');
    });
  }
  async loadPicture(file) {
    if (!file.type.startsWith('image/')) { this.toast("That file isn't a picture."); return; }
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { this.toast("That picture couldn't be opened. Try a PNG or JPG."); return; }
    // shrink big pictures so tracing stays quick
    const max = 320, s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    this.pic = { gray: grayOf(g.getImageData(0, 0, w, h)), name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Picture' };
    const cut = autoThreshold(this.pic.gray);
    $('pic-cut').value = cut; $('pic-cut-val').textContent = cut;
    $('pic-controls').hidden = false;
    this.updatePicture();
  }
  updatePicture() {
    if (!this.pic || this.tab !== 'picture') return;
    const res = pictureToPaths(this.pic.gray, { threshold: +$('pic-cut').value, invert: $('pic-invert').checked, sizeMM: +$('pic-size').value });
    this.drawPictureCut(res);
    if (!res) {
      this.clearPreview();
      $('pic-info').textContent = 'Nothing would stick up. Move the slider, or tick "Swap".';
      $('pic-add').disabled = true;
      return;
    }
    const thick = +$('pic-thick').value;
    const obj = {
      id: M.newId(), type: 'raised', name: this.pic.name, color: SHAPES.raised.color, hole: false,
      pos: [0, thick / 2, 0], quat: [0, 0, 0, 1], scale: [1, thick / 10, 1],
      params: { paths: encodePaths(res.paths) }, locked: false, hidden: false,
    };
    try { M.geometryOf(obj); } catch (err) {
      console.warn(err);
      this.clearPreview();
      $('pic-info').textContent = 'This picture is too tangled to turn into a shape. Try a simpler picture or move the slider.';
      $('pic-add').disabled = true;
      return;
    }
    this.showPreview([obj], 'picture');
    $('pic-info').textContent = `${res.width.toFixed(0)} × ${res.depth.toFixed(0)} mm, ${thick} mm thick.`;
    $('pic-add').disabled = false;
  }
  drawPictureCut(res) {
    const cv = $('pic-canvas'), g = cv.getContext('2d');
    g.clearRect(0, 0, cv.width, cv.height);
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    if (!res) return;
    const s = (cv.width - 16) / Math.max(res.width, res.depth);
    g.save();
    g.translate(cv.width / 2, cv.height / 2);
    g.scale(s, -s);
    g.beginPath();
    for (const l of res.paths) { l.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); }
    g.fillStyle = '#3949ab';
    g.fill('evenodd');
    g.restore();
  }

  // ---------- photo -> 3D (AI), and talking about it ----------
  wirePhoto() {
    this.resetPhoto();
    const pick = $('photo-file');
    $('photo-choose').addEventListener('click', () => { this.pickFor = ''; pick.multiple = true; pick.click(); });
    pick.addEventListener('change', () => {
      const files = [...pick.files], slot = this.pickFor;
      pick.value = '';
      this.addPhotos(files, slot);
    });
    $('photo-reset').addEventListener('click', () => { if (!this.busy) { this.clearPreview(); this.resetPhoto(); } });
    const sides = $('photo-sides');
    sides.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || this.busy) return;
      if (b.dataset.drop) { delete this.sides[b.dataset.drop]; this.renderSides(); this.sidesChanged(); return; }
      this.pickFor = b.dataset.side;
      pick.multiple = false;
      pick.click();
    });
    sides.addEventListener('change', e => { if (!this.busy) this.moveSide(e.target.dataset.move, e.target.value); });
    const drop = $('ai-photo');
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', e => {
      e.preventDefault(); drop.classList.remove('drag');
      if (!this.busy) this.addPhotos([...(e.dataTransfer?.files || [])], e.target.closest?.('[data-side]')?.dataset.side || '');
    });
    $('photo-make').addEventListener('click', () => this.photoJob(async () => { await this.finding; this.stillMine(); await this.makePhoto(1234); }));
    $('photo-again').addEventListener('click', () => this.photoJob(() => this.makePhoto(Math.floor(Math.random() * 1e6))));
    $('photo-add').addEventListener('click', () => {
      if (!this.photoState) return;
      if (!this.preview) this.showPhotoPreview(); // the preview was put away: bring it back first
      this.commitPreview();
      this.photoAdded = true;
      $('photo-actions').hidden = true;
      this.photoStatus('Added! Keep talking to make another version, or choose another photo.');
      this.toast('Added your photo shape!');
    });
    $('photo-form').addEventListener('submit', e => {
      e.preventDefault();
      const words = $('photo-input').value.trim();
      if (!words || this.busy) return;
      $('photo-input').value = '';
      this.photoSay('me', words);
      this.photoJob(() => this.talkPhoto(words), words);
    });
    this.wireMic();
  }
  resetPhoto() {
    this.photoFile = this.photoCut = this.photoState = null;
    this.sides = {};          // photos of the other sides: { back, left, right }, each { file, cut }
    this.finding = null;
    this.photoPast = [];      // older versions, for "undo"
    this.photoLog = [];
    this.photoItem = '';      // the thing in the photo you asked for, if you named one
    this.photoAdded = false;
    $('photo-actions').hidden = true;
    $('photo-make').disabled = true;
    this.renderSides();
    $('ai-photo').classList.remove('has-photo');
    this.photoStatus('');
    this.renderPhotoLog();
  }
  // New photos from you. slot: the box you tapped, or '' to fill the empty boxes in order.
  addPhotos(files, slot) {
    const good = files.filter(f => f.type.startsWith('image/') && f.size <= 15 * 1024 * 1024);
    if (good.length < files.length) this.toast(files.every(f => f.type.startsWith('image/')) ? 'Photos over 15 MB are too big. Try smaller ones.' : 'Only photos can go here.');
    if (!good.length) return;
    if (slot === 'front') {
      this.photoFile = good.shift(); this.photoCut = null;
      this.queue(() => this.findMain(this.photoFile));
    } else if (!this.photoFile) this.usePhoto(good.shift());
    const free = slot && slot !== 'front' ? [slot] : ['back', 'left', 'right'].filter(n => !this.sides[n]);
    if (good.length > free.length) this.toast('There is room for 4 photos: the front, the back and two sides.');
    const many = good.length > 1;
    for (const n of free) {
      const file = good.shift();
      if (!file) break;
      const side = this.sides[n] = { file, cut: null };
      this.queue(() => this.findSide(side));
    }
    if (many) this.queue(() => this.photoStatus('Check that each photo is in the right box. If not, change the name under it. Then press "Make 3D shape".'));
    this.renderSides();
  }
  // Look at one photo at a time.
  queue(work) {
    this.waiting = (this.waiting || 0) + 1;
    this.finding = Promise.resolve(this.finding).then(work).catch(err => console.warn(err)).then(() => { this.waiting--; this.renderSides(); });
  }
  async findSide(side) {
    const mine = () => Object.values(this.sides).includes(side);
    if (!mine()) return;
    if (!this.busy) this.photoStatus('Finding the main item…');
    try { side.cut = await mainItem(side.file); }
    catch (err) { if (mine()) this.photoStatus(err.message, true); }
    if (!mine()) return;
    if (!side.cut) { // it can't be used: say so instead of quietly leaving it out
      const n = Object.keys(this.sides).find(k => this.sides[k] === side);
      delete this.sides[n];
      this.toast(`I couldn't spot the thing in the "${SIDE_NAMES[n]}" photo, so I took it out. Try another one.`);
    }
    this.renderSides();
    if (!this.busy) this.sidesChanged();
  }
  sidesChanged() { this.photoStatus('Press "Make 3D shape" to use all your photos.'); }
  // You said a photo belongs in another box: swap the two.
  moveSide(from, to) {
    const all = { front: { file: this.photoFile, cut: this.photoCut }, ...this.sides };
    [all[from], all[to]] = [all[to], all[from]];
    const { front, ...rest } = all;
    this.photoFile = front.file; this.photoCut = front.cut;
    this.sides = Object.fromEntries(Object.entries(rest).filter(([, v]) => v));
    this.renderSides();
    this.sidesChanged();
  }
  renderSides() {
    const box = $('photo-sides'), old = box.querySelectorAll('img');
    box.hidden = !this.photoFile;
    $('photo-reset').hidden = !this.photoFile;
    const all = { front: { file: this.photoFile, cut: this.photoCut }, ...this.sides };
    box.innerHTML = !this.photoFile ? '' : Object.entries(SIDE_NAMES).map(([n, name]) => {
      const it = all[n], still = this.waiting || this.busy ? 'disabled' : '';
      if (!it) return `<figure data-side="${n}"><button type="button" class="side-photo empty" data-side="${n}" ${still} aria-label="Add a photo: ${name}">+</button><figcaption>${name}</figcaption></figure>`;
      const names = Object.entries(SIDE_NAMES).filter(([k]) => n !== 'front' || all[k]);
      return `<figure data-side="${n}"><button type="button" class="side-photo" data-side="${n}" ${still} aria-label="Change the photo: ${name}"><img src="${URL.createObjectURL(it.cut || it.file)}" alt=""></button>`
        + (n === 'front' ? '' : `<button type="button" class="side-drop" data-drop="${n}" ${still} aria-label="Take out the photo: ${name}">×</button>`)
        + `<select data-move="${n}" ${still} aria-label="Which side is this?">${names.map(([k, t]) => `<option value="${k}"${k === n ? ' selected' : ''}>${t}</option>`).join('')}</select></figure>`;
    }).join('');
    $('photo-side-hint').hidden = !this.photoFile || !!(this.sides.left && this.sides.right);
    const gone = [...old].map(i => i.src);
    setTimeout(() => gone.forEach(u => URL.revokeObjectURL(u)), 4000); // they may still be loading
  }
  usePhoto(file) {
    this.clearPreview();
    this.resetPhoto();
    this.photoFile = file;
    $('ai-photo').classList.add('has-photo');
    this.renderPhotoLog();
    this.setBusy(this.busy);
    this.queue(() => this.findMain(file));
  }
  // Take a shape the chat made from a photo to the Photo screen, so you can talk about it.
  talkAbout({ file, cut, state, item }) {
    if (this.busy) return;
    this.clearPreview();
    this.resetPhoto();
    this.photoFile = file; this.photoCut = cut; this.photoItem = item;
    $('ai-photo').classList.add('has-photo');
    this.renderPhotoLog();
    this.setBusy(false);
    this.showTab('photo');
    this.newVersion(state);
    this.photoStatus('Tell me what to change!');
  }
  photoStatus(text, bad = false) {
    const el = $('photo-status');
    el.textContent = text;
    el.classList.toggle('err', bad);
    if (text) this.photoToEnd();
  }
  // Before anything is made, messages show right under your photos; after that, at the end of the talk.
  photoToEnd() {
    const box = $('photo-scroll'), setup = !this.photoState && !this.photoLog.length;
    $('ai-photo').classList.toggle('setup', setup);
    box.scrollTop = setup ? 0 : box.scrollHeight;
  }
  photoSay(who, text) { this.photoLog.push({ who, text }); this.renderPhotoLog(); this.photoToEnd(); }
  renderPhotoLog() {
    const hi = this.photoFile ? '<div class="chat-msg ai">Tell me what you want! Try: <i>"make it blue and twice as big"</i>, <i>"put a party hat on it"</i>, <i>"turn it around"</i>, or <i>"undo"</i>. If I picked the wrong thing, say <i>"use the cup"</i>.</div>' : '';
    $('photo-log').innerHTML = hi + this.photoLog.map(m => `<div class="chat-msg ${m.who}">${esc(m.text)}</div>`).join('');
  }
  setBusy(on) {
    this.busy = on;
    $('chat-send').disabled = $('photo-send').disabled = on;
    $('photo-make').disabled = on || !this.photoFile;
    $('photo-again').disabled = $('photo-add').disabled = $('photo-reset').disabled = on;
    this.renderSides();
  }
  // Run one photo job at a time, and say why if it doesn't work.
  async photoJob(work, words = '') {
    if (this.busy) return;
    const round = this.round, file = this.photoFile;
    const gone = () => round !== this.round || file !== this.photoFile; // another model or photo was opened meanwhile
    this.setBusy(true);
    this.stillMine = () => { if (gone()) throw new AIError('gone', ''); };
    try {
      await work();
    } catch (err) {
      if (err?.kind === 'gone' || gone()) return;
      console.warn(err);
      this.photoStatus(err instanceof AIError ? err.message : 'Something went wrong. Try again, or try a different photo.', true);
      if (words && !$('photo-input').value) $('photo-input').value = words; // so you can just press Send again
    } finally {
      this.setBusy(false);
    }
  }
  // Cut out the main item and show it, so you can see what will become 3D.
  async findMain(file) {
    this.photoStatus('Finding the main item…');
    let cut = null;
    try { cut = await mainItem(file); }
    catch (err) { if (file === this.photoFile) this.photoStatus(err.message, true); return; }
    if (file !== this.photoFile) return; // another photo was chosen meanwhile
    this.photoCut = cut;
    this.renderSides();
    if (this.busy) return; // you already asked for something: that job shows its own messages
    this.photoStatus(cut ? 'Found it! Only this part will be made 3D. For a better shape, add photos of its other sides too. Then press "Make 3D shape", or tell me what you want.'
      : 'I couldn\'t spot one main item, so I\'ll use the whole photo. You can tell me which thing to use.');
  }
  // A new version of the shape; the old one is kept for "undo".
  newVersion(state) {
    if (this.photoState) this.photoPast = [...this.photoPast, { state: this.photoState, cut: this.photoCut, item: this.photoItem, sides: this.sides }].slice(-12);
    this.photoState = state;
    this.showVersion();
  }
  showVersion() {
    if (this.tab === 'photo' && this.isOpen) this.showPhotoPreview();
    $('photo-actions').hidden = false;
    this.photoAdded = false;
  }
  async makePhoto(seed, { cut = this.photoCut, item = this.photoItem, sides = this.sides } = {}) {
    const say = t => this.photoStatus(t), same = cut === this.photoCut;
    if (!cut) { say('Finding the main item…'); cut = await mainItem(this.photoFile); this.stillMine(); }
    const cuts = cut ? { front: cut } : {};
    if (cut) for (const [n, s] of Object.entries(sides)) if (s.cut) cuts[n] = s.cut;
    const made = await sculptPhoto(this.photoFile, { cuts, seed, onStatus: t => { this.stillMine(); say(t); } });
    let state = newState(made, made.color || SHAPES.mesh.color);
    if (same) state = freshTry(this.photoState, state);
    this.stillMine();
    if (!same) { this.photoItem = item; }
    this.newVersion(state);
    this.photoCut = cut; this.sides = sides;
    this.renderSides();
    const guess = ['back', 'left', 'right'].filter(n => !cuts[n]).length;
    say(`Here it is! See the preview on your build plate.${made.carved && guess ? (guess === 3 ? ' The front comes from your photo, and the rest is a guess. Add photos of the other sides to make it better!' : ' Any side without a photo is a guess.') : ''}`);
  }
  // You said something about the photo: work out what you want, then do it.
  async talkPhoto(words, step = 0) {
    if (!this.photoFile) { this.photoSay('ai', 'Choose a photo first. Then tell me what you want!'); return; }
    this.photoStatus('Thinking…');
    await this.finding;
    this.stillMine();
    const notes = this.photoLog.slice(-7, -1).map(m => `${m.who === 'me' ? 'Kid' : 'You'}: ${m.text}`);
    const wish = easyWish(words, this.photoState) || await talkAboutPhoto(this.photoFile, describe(this.photoState, notes), words);
    this.stillMine();
    const answer = text => { this.photoStatus(''); this.photoSay('ai', text); };

    if (wish.undo) {
      const old = this.photoPast.pop();
      if (!old) { answer("There's nothing to undo yet."); return; }
      this.photoState = old.state; this.photoCut = old.cut; this.photoItem = old.item; this.sides = old.sides;
      this.renderSides();
      this.showVersion();
      answer(wish.reply);
      return;
    }
    if (wish.item) {
      this.photoStatus(`Looking for ${wish.item}…`);
      const spot = await findInPhoto(this.photoFile, wish.item);
      this.stillMine();
      if (!spot) { answer(`I can't see ${wish.item} in this photo. Try other words, or choose another photo.`); return; }
      const cut = (await mainItem(spot)) || spot;
      this.stillMine();
      const sides = {}; // the same thing in the photos of the other sides
      for (const [n, s] of Object.entries(this.sides)) {
        const there = await findInPhoto(s.file, wish.item).catch(err => { console.warn(err); return null; });
        const own = there && await mainItem(there);
        this.stillMine();
        if (own) sides[n] = { file: s.file, cut: own };
      }
      if (!this.photoState && !wish.make && !wish.then) { // nothing made yet: show it first
        this.photoCut = cut; this.photoItem = wish.item; this.sides = sides;
        this.renderSides();
        answer(`Found it! Is this the right part? If yes, press "Make 3D shape".`);
        return;
      }
      await this.makePhoto(1234, { cut, item: wish.item, sides });
    } else if (wish.again && this.photoState) {
      await this.makePhoto(Math.floor(Math.random() * 1e6));
    } else if (wish.make || (!this.photoState && (wish.then || wish.again))) {
      await this.makePhoto(1234);
    } else if (this.photoState && (wish.color || wish.size || wish.turn || wish.parts)) {
      const copy = this.photoAdded;
      this.newVersion(applyChange(this.photoState, wish));
      answer(wish.reply + (copy ? ' (This is a new copy. The one you added stays the same.)' : ''));
      return;
    } else { answer(wish.reply); return; }

    // something new was made: now do the rest of what you asked for
    if (wish.then && step === 0) await this.talkPhoto(wish.then, 1);
    else this.photoSay('ai', wish.reply);
  }
  showPhotoPreview() {
    const name = this.photoItem || (this.photoFile?.name || 'Photo').replace(/\.[^.]+$/, '');
    this.showPreview(stateToObjects(this.photoState, name, (data, n) => this.photoObject(data, n)), 'photo');
  }
  // The microphone button: your words are typed for you. You check them and press Send.
  wireMic() {
    const Ear = window.SpeechRecognition || window.webkitSpeechRecognition, b = $('photo-mic');
    if (!Ear || inLinkPage()) return; // this browser can't listen: typing still works
    b.hidden = false;
    let ear = null;
    const stop = () => { ear = null; b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); $('photo-input').placeholder = 'Tell me what you want…'; };
    b.addEventListener('click', () => {
      if (ear) { ear.stop(); return; }
      ear = new Ear();
      ear.lang = navigator.language || 'en-US';
      ear.interimResults = true;
      ear.onresult = e => { $('photo-input').value = [...e.results].map(r => r[0].transcript).join('').slice(0, 300); };
      ear.onerror = e => {
        const why = {
          'not-allowed': 'The microphone is turned off for this page. Allow it in your browser, or type instead.',
          'service-not-allowed': "This browser doesn't allow listening here. Type instead.",
          'audio-capture': "I can't find a microphone. Type instead.",
          'no-speech': "I didn't hear anything. Press the microphone and try again.",
          network: "Listening isn't working right now. Type instead.",
        }[e.error];
        if (e.error !== 'aborted') this.toast(why || "I couldn't hear that. Try again, or type instead.");
      };
      ear.onend = () => { stop(); $('photo-input').focus(); };
      try {
        ear.start();
        b.classList.add('on'); b.setAttribute('aria-pressed', 'true');
        $('photo-input').placeholder = 'Listening…';
      } catch (err) { console.warn(err); stop(); this.toast("Listening didn't start. Type instead."); }
    });
  }
  photoObject({ positions, index }, name) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    const h = geo.boundingBox.max.y - geo.boundingBox.min.y;
    return {
      id: M.newId(), type: 'mesh', name: name.slice(0, 40), color: SHAPES.mesh.color, hole: false,
      pos: [0, h / 2, 0], quat: [0, 0, 0, 1], scale: [1, 1, 1], params: { meshId: 'm' + M.newId() }, locked: false, hidden: false,
      previewGeometry: geo, meshData: { positions, index },
    };
  }

  // ---------- AI settings (for grown-ups) ----------
  wireSettings() {
    document.querySelectorAll('[data-ai-settings]').forEach(b => b.addEventListener('click', () => this.openSettings()));
    $('ais-show').addEventListener('change', e => { $('ais-gemini').type = $('ais-hf').type = e.target.checked ? 'text' : 'password'; });
    $('ais-check').addEventListener('click', async () => {
      const key = $('ais-gemini').value.trim();
      const out = $('ais-result');
      if (!key) { out.textContent = 'Paste a key first.'; return; }
      out.textContent = 'Checking…';
      try {
        const model = await pickModel(key);
        out.textContent = `✅ It works! (Using ${model.replace('models/', '')}.)`;
        this.checkedModel = { key, model };
      } catch (err) {
        out.textContent = '❌ ' + (err instanceof AIError ? err.message : 'That key did not work.');
      }
    });
    $('ais-save').addEventListener('click', () => {
      const key = $('ais-gemini').value.trim();
      const old = loadAISettings();
      const model = this.checkedModel?.key === key ? this.checkedModel.model : (key === old.geminiKey ? old.model : '');
      saveAISettings({ geminiKey: key, hfToken: $('ais-hf').value.trim(), model });
      $('ai-settings').close();
      this.toast('AI settings saved on this device.');
      this.renderChat();
    });
    $('ais-clear').addEventListener('click', () => {
      $('ais-gemini').value = ''; $('ais-hf').value = '';
      saveAISettings({});
      $('ais-result').textContent = 'Keys removed from this device.';
      this.renderChat();
    });
  }
  openSettings() {
    const s = loadAISettings();
    $('ais-gemini').value = s.geminiKey;
    $('ais-hf').value = s.hfToken;
    $('ais-show').checked = false;
    $('ais-gemini').type = $('ais-hf').type = 'password';
    $('ais-result').textContent = '';
    $('ai-settings').showModal();
  }
}
