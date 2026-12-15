// The helper panel: Chat (talk-to-3D), Picture (flat picture -> raised shape), Photo (photo -> 3D with AI).
// Every result is shown first as a see-through preview on the build plate, then you press Add or Try again.
import { inLinkPage } from './linkpage.js';
import * as THREE from 'three';
import * as M from './model.js';
import { SHAPES, getShapeGeometry, defaultParams, fontReady } from './shapes.js';
import { grayOf, autoThreshold, pictureToPaths, encodePaths } from './imagetrace.js';
import { saveMesh } from './meshstore.js';
import { loadAISettings, saveAISettings, askForModel, pickModel, photoTo3D, AIError } from './ai.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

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
    document.querySelector('[data-cmd="picture"]')?.classList.toggle('active', tab !== 'chat');
    if (tab === 'chat') setTimeout(() => $('chat-input').focus(), 0);
    if (tab === 'picture' && this.pic) this.updatePicture();
    if (tab === 'photo' && this.photoResult) this.showPhotoPreview();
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
    const objs = this.preview.objs.map(o => { const c = { ...o }; delete c.previewGeometry; return c; });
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
      if (!text) return;
      $('chat-input').value = '';
      this.history.push({ role: 'user', text });
      this.log.push({ who: 'me', text });
      this.ask(false);
    });
    $('chat-log').addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      if (b.dataset.act === 'add') {
        if (this.commitPreview()) { this.lastRecipeMsg.added = true; this.renderChat(); this.toast('Added to your design!'); }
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
    this.photoResult = null;
    $('photo-actions').hidden = true;
    $('photo-status').textContent = '';
    this.renderChat();
  }
  async ask(tryAgain) {
    if (this.busy) return;
    const round = this.round;
    this.busy = true;
    this.clearPreview();
    this.log.push({ who: 'ai', thinking: true, text: tryAgain ? 'Trying a different idea…' : 'Thinking…' });
    this.renderChat();
    const thinking = this.log.at(-1);
    try {
      const recipe = await askForModel(this.history, { tryAgain });
      if (round !== this.round) return;
      const { objs, skipped } = recipeToObjects(recipe);
      this.history.push({ role: 'model', text: JSON.stringify(recipe) });
      Object.assign(thinking, { thinking: false, text: recipe.reply + (skipped ? ` (${skipped} word part${skipped > 1 ? 's' : ''} left out because the letters didn't load.)` : ''), recipe: true, name: recipe.name });
      this.lastRecipeMsg = thinking;
      this.showPreview(objs, 'chat');
    } catch (err) {
      console.warn(err);
      const msg = err instanceof AIError ? err.message : 'Something went wrong. Try again.';
      Object.assign(thinking, { thinking: false, text: msg, error: true, needsKey: err?.kind === 'nokey' || err?.kind === 'key' });
    } finally {
      this.busy = false;
      this.renderChat();
    }
  }
  renderChat() {
    const log = $('chat-log');
    const hasKey = !!loadAISettings().geminiKey;
    let html = '';
    if (!this.log.length) {
      html += `<div class="chat-msg ai">Hi! Tell me what to build and I'll make it from basic shapes. Try: <i>"a pencil holder with stars"</i>, <i>"a small house"</i>, or <i>"a snowman"</i>.</div>`;
      const where = inLinkPage() ? 'Claude' : `a free AI service on the internet${hasKey ? ' (Google Gemini)' : ''}`;
      html += `<div class="chat-msg ai note">No account needed. What you type goes to ${where}, so don't type private things like your name or address.</div>`;
    }
    for (const m of this.log) {
      if (m.who === 'me') { html += `<div class="chat-msg me">${esc(m.text)}</div>`; continue; }
      html += `<div class="chat-msg ai${m.error ? ' err' : ''}${m.thinking ? ' thinking' : ''}">${m.name ? `<b>${esc(m.name)}</b><br>` : ''}${esc(m.text)}`;
      if (m.needsKey) html += ` <button class="chip" data-act="settings">Open AI settings</button>`;
      if (m.recipe && m === this.lastRecipeMsg) {
        html += m.added ? '<div class="chat-done">✓ Added</div>'
          : `<div class="chat-actions"><span class="sp-hint">See the preview on your build plate.</span><button class="primary" data-act="add">Add</button><button class="chip" data-act="again">Try again</button></div>`;
      }
      if (m.error && m === this.log.at(-1) && this.history.at(-1)?.role === 'user') {
        html += `<div class="chat-actions"><button class="chip" data-act="again">Try again</button></div>`;
      }
      html += '</div>';
    }
    log.innerHTML = html;
    log.scrollTop = log.scrollHeight;
    $('chat-send').disabled = this.busy;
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

  // ---------- photo -> 3D (AI) ----------
  wirePhoto() {
    const pick = $('photo-file');
    $('photo-choose').addEventListener('click', () => pick.click());
    pick.addEventListener('change', () => {
      const f = pick.files[0];
      pick.value = '';
      if (!f) return;
      if (!f.type.startsWith('image/')) { this.toast("That file isn't a photo."); return; }
      if (f.size > 15 * 1024 * 1024) { this.toast('That photo is too big (over 15 MB). Try a smaller one.'); return; }
      this.photoFile = f;
      this.photoResult = null;
      this.clearPreview();
      const img = $('photo-thumb');
      if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
      img.dataset.url = URL.createObjectURL(f);
      img.src = img.dataset.url;
      img.hidden = false;
      $('photo-make').disabled = false;
      $('photo-actions').hidden = true;
      $('photo-status').textContent = 'Ready. Press "Make 3D shape".';
    });
    $('photo-make').addEventListener('click', () => this.makePhoto(1234));
    $('photo-again').addEventListener('click', () => this.makePhoto(Math.floor(Math.random() * 1e6)));
    $('photo-add').addEventListener('click', async () => {
      if (!this.photoResult || !this.preview) return;
      const { positions, index } = this.photoResult;
      const id = this.preview.objs[0].params.meshId;
      const stored = await saveMesh(id, positions, index);
      this.commitPreview();
      this.photoResult = null;
      $('photo-actions').hidden = true;
      $('photo-status').textContent = 'Added! Choose another photo any time.';
      this.toast(stored ? 'Added your photo shape!' : 'Added! (It could not be saved for next time on this device, so save an STL to keep it.)');
    });
  }
  async makePhoto(seed) {
    if (!this.photoFile || this.busy) return;
    const round = this.round;
    this.busy = true;
    $('photo-make').disabled = true;
    $('photo-actions').hidden = true;
    this.clearPreview();
    const status = $('photo-status');
    status.classList.remove('err');
    try {
      const made = await photoTo3D(this.photoFile, { seed, onStatus: t => (status.textContent = t) });
      if (round !== this.round) { status.textContent = ''; return; }
      this.photoResult = made;
      this.showPhotoPreview();
      status.textContent = 'Here it is! See the preview on your build plate.';
      $('photo-actions').hidden = false;
    } catch (err) {
      console.warn(err);
      status.textContent = err instanceof AIError ? err.message : 'Something went wrong making the shape. Try again, or try a different photo.';
      status.classList.add('err');
    } finally {
      this.busy = false;
      $('photo-make').disabled = false;
    }
  }
  showPhotoPreview() {
    const { positions, index } = this.photoResult;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    const h = geo.boundingBox.max.y - geo.boundingBox.min.y;
    const obj = {
      id: M.newId(), type: 'mesh', name: (this.photoFile?.name || 'Photo').replace(/\.[^.]+$/, '').slice(0, 40), color: SHAPES.mesh.color, hole: false,
      pos: [0, h / 2, 0], quat: [0, 0, 0, 1], scale: [1, 1, 1], params: { meshId: 'm' + M.newId() }, locked: false, hidden: false,
      previewGeometry: geo,
    };
    this.showPreview([obj], 'photo');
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

// Turn the AI's recipe into shapes, sized and placed, standing on the floor and centered.
export function recipeToObjects(recipe) {
  const objs = [];
  let skipped = 0;
  for (const p of recipe.parts) {
    const params = defaultParams(p.shape);
    if (p.shape === 'text') {
      if (!fontReady()) { skipped++; continue; }
      params.text = (p.text || 'HI').trim() || 'HI';
    }
    let geo;
    try { geo = getShapeGeometry(p.shape, params); } catch { skipped++; continue; }
    if (!geo.boundingBox) geo.computeBoundingBox();
    const base = geo.boundingBox.getSize(new THREE.Vector3());
    const scale = [p.size[0] / (base.x || 1), p.size[1] / (base.y || 1), p.size[2] / (base.z || 1)];
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(...p.rotation.map(THREE.MathUtils.degToRad), 'XYZ'));
    objs.push({
      id: M.newId(), type: p.shape, name: SHAPES[p.shape].label, color: p.color || SHAPES[p.shape].color, hole: p.hole,
      pos: [...p.position], quat: quat.toArray(), scale, params, locked: false, hidden: false,
    });
  }
  // stand it on the floor, centered
  const box = new THREE.Box3();
  for (const o of objs) box.union(M.worldBox(o));
  if (!box.isEmpty()) {
    const c = box.getCenter(new THREE.Vector3());
    for (const o of objs) { o.pos[0] -= c.x; o.pos[1] -= box.min.y; o.pos[2] -= c.z; }
  }
  return { objs, skipped };
}
