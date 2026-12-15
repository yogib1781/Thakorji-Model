// The "Slice & Print" screen: Bambu-style settings, slicing, layer preview, and saving files.
import { saveFile, inLinkPage } from './linkpage.js';
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import * as M from './model.js';
import { state } from './model.js';
import { bakeGeometry } from './csg.js';
import { PRINTERS, FILAMENTS, QUALITY, DEFAULTS } from './printers.js';

const KEY = 'thakorji.slice.v1';
// Path colors, like Bambu Studio's preview
const TYPES = {
  1: { label: 'Outer wall', color: '#ff8c1a' },
  2: { label: 'Inner wall', color: '#f2cf2a' },
  3: { label: 'Solid top & bottom', color: '#b14ce0' },
  4: { label: 'Inside filling', color: '#c0392b' },
  5: { label: 'Support', color: '#2bb673' },
  6: { label: 'Skirt / brim', color: '#1fb5c9' },
};

// ---------- turning the design into triangles for printing ----------
// Printer files use "z = up". The app uses "y = up", so (x, y, z) becomes (x, -z, y).
export function collectTriangles(objs) {
  const meshes = [];
  let holesSkipped = 0;
  for (const o of objs) {
    if (o.hidden) continue;
    if (o.hole) { holesSkipped++; continue; }
    let g;
    try { g = M.geometryOf(o); } catch { continue; }
    const baked = bakeGeometry(g, M.objMatrix(o, new THREE.Matrix4()));
    const p = baked.attributes.position.array;
    const out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) { out[i] = p[i]; out[i + 1] = -p[i + 2]; out[i + 2] = p[i + 1]; }
    baked.dispose();
    meshes.push(out);
  }
  return { meshes, holesSkipped };
}
function boundsOf(meshes) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) for (let i = 0; i < m.length; i += 3) for (let k = 0; k < 3; k++) {
    if (m[i + k] < min[k]) min[k] = m[i + k];
    if (m[i + k] > max[k]) max[k] = m[i + k];
  }
  return { min, max };
}

export function stlBlob(meshes) {
  const count = meshes.reduce((n, m) => n + m.length / 9, 0);
  const buf = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buf);
  const title = 'Made with Thakorji Model';
  for (let i = 0; i < title.length; i++) dv.setUint8(i, title.charCodeAt(i));
  dv.setUint32(80, count, true);
  let o = 84;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (const m of meshes) {
    for (let i = 0; i < m.length; i += 9) {
      a.fromArray(m, i); b.fromArray(m, i + 3); c.fromArray(m, i + 6);
      n.subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b)).normalize();
      for (const v of [n, a, b, c]) { dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true); dv.setFloat32(o + 8, v.z, true); o += 12; }
      o += 2;
    }
  }
  return new Blob([buf], { type: 'model/stl' });
}

export function download(blob, name, toast = () => {}) {
  return saveFile(blob, name, toast);
}
const safeName = () => (state.name || 'design').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'design';

// ---------- the screen ----------
export class SliceUI {
  constructor(vp, ed, toast) {
    this.vp = vp; this.ed = ed; this.toast = toast;
    this.panel = document.getElementById('slice-panel');
    this.bar = document.getElementById('layer-bar');
    this.slider = document.getElementById('layer-slider');
    this.layerLabel = document.getElementById('layer-label');
    this.active = false;
    try { this.settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { this.settings = { ...DEFAULTS }; }
    this.settings.custom = { ...DEFAULTS.custom, ...(this.settings.custom || {}) };
    this.buildPanel();
    this.slider.addEventListener('input', () => this.showLayer(+this.slider.value));
    vp.beforeRender.push(() => { if (this.preview) this.preview.material.resolution.set(vp.canvas.clientWidth, vp.canvas.clientHeight); });
    this.buildLegend();
  }

  printer() { return PRINTERS.find(p => p.id === this.settings.printerId) || PRINTERS[0]; }
  resolved() {
    const s = this.settings, pr = this.printer(), fil = FILAMENTS[s.filament] || FILAMENTS.PLA;
    const bed = pr.custom ? s.custom : pr;
    return {
      ...s,
      bedW: +bed.w, bedD: +bed.d, bedH: +bed.h,
      flavor: pr.custom ? s.custom.flavor : pr.flavor,
      printerName: pr.custom ? `Custom printer (${bed.w} x ${bed.d} x ${bed.h} mm)` : pr.name,
      nozzleTemp: s.nozzleTemp ?? fil.nozzle,
      bedTemp: s.bedTemp ?? fil.bed,
      fan: s.fan ?? fil.fan,
      density: fil.density,
      filamentName: s.filament,
    };
  }
  save() { try { localStorage.setItem(KEY, JSON.stringify(this.settings)); } catch { /* fine */ } }

  // ---------- panel ----------
  buildPanel() {
    const s = this.settings;
    const el = this.panel.querySelector('.sp-body');
    const opt = (v, label, cur) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${label}</option>`;
    const num = (key, label, min, max, step, unit = '', placeholder = '') =>
      `<label class="sp-row"><span>${label}</span><span class="sp-in"><input type="number" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${s[key] ?? ''}" placeholder="${placeholder}">${unit ? `<em>${unit}</em>` : ''}</span></label>`;
    const fil = FILAMENTS[s.filament] || FILAMENTS.PLA;
    el.innerHTML = `
      <section class="sp-section">
        <h3>Printer</h3>
        <select data-key="printerId" aria-label="Printer">${PRINTERS.map(p => opt(p.id, p.name, s.printerId)).join('')}</select>
        <div class="sp-custom" ${this.printer().custom ? '' : 'hidden'}>
          <p class="sp-hint">Type your printer's build size. You can find it in its manual or on the maker's website.</p>
          <label class="sp-row"><span>Width (left-right)</span><span class="sp-in"><input type="number" data-custom="w" min="50" max="1000" value="${s.custom.w}"><em>mm</em></span></label>
          <label class="sp-row"><span>Depth (front-back)</span><span class="sp-in"><input type="number" data-custom="d" min="50" max="1000" value="${s.custom.d}"><em>mm</em></span></label>
          <label class="sp-row"><span>Height</span><span class="sp-in"><input type="number" data-custom="h" min="50" max="1000" value="${s.custom.h}"><em>mm</em></span></label>
          <label class="sp-row"><span>Printer brain (firmware)</span>
            <select data-custom="flavor">${opt('marlin', 'Marlin (most printers)', s.custom.flavor)}${opt('klipper', 'Klipper', s.custom.flavor)}${opt('prusa', 'Prusa', s.custom.flavor)}</select></label>
        </div>
      </section>
      <section class="sp-section">
        <h3>Filament</h3>
        <select data-key="filament" aria-label="Filament">${Object.entries(FILAMENTS).map(([k, f]) => opt(k, f.label, s.filament)).join('')}</select>
      </section>
      <section class="sp-section">
        <h3>Print settings</h3>
        <label class="sp-row"><span>Quality (layer height)</span><select data-key="layerHeight">${QUALITY.map(q => opt(q.value, q.label, s.layerHeight)).join('')}</select></label>
        ${num('walls', 'Walls', 1, 8, 1)}
        <label class="sp-row sp-col"><span>Inside filling: <b id="sp-infill-val">${s.infill}%</b></span><input type="range" data-key="infill" min="0" max="100" step="5" value="${s.infill}"></label>
        <label class="sp-row"><span>Filling pattern</span><select data-key="pattern">${opt('grid', 'Grid (strong)', s.pattern)}${opt('lines', 'Lines (fast)', s.pattern)}</select></label>
        ${num('topLayers', 'Solid top layers', 0, 12, 1)}
        ${num('bottomLayers', 'Solid bottom layers', 0, 12, 1)}
        <label class="sp-row"><span>Supports (for parts hanging in the air)</span><input type="checkbox" data-key="supports" ${s.supports ? 'checked' : ''}></label>
        <label class="sp-row"><span>Plate helper</span><select data-key="adhesion">${opt('skirt', 'Skirt (a loop around)', s.adhesion)}${opt('brim', 'Brim (helps it stick)', s.adhesion)}${opt('none', 'None', s.adhesion)}</select></label>
        ${num('speed', 'Print speed', 10, 300, 5, 'mm/s')}
        <button type="button" class="sp-adv-toggle" aria-expanded="false">Advanced ▸</button>
        <div class="sp-adv" hidden>
          <label class="sp-row"><span>Nozzle size</span><select data-key="nozzle">${[0.2, 0.4, 0.6, 0.8].map(v => opt(v, v + ' mm', s.nozzle)).join('')}</select></label>
          ${num('lineWidth', 'Line width', 0.15, 1.2, 0.01, 'mm')}
          ${num('firstLayerHeight', 'First layer height', 0.08, 0.4, 0.02, 'mm')}
          ${num('firstLayerSpeed', 'First layer speed', 5, 100, 1, 'mm/s')}
          ${num('outerWallSpeed', 'Outer wall speed', 5, 300, 1, 'mm/s')}
          ${num('travelSpeed', 'Travel speed', 20, 500, 5, 'mm/s')}
          ${num('nozzleTemp', 'Nozzle temperature', 150, 300, 1, '°C', String(fil.nozzle))}
          ${num('bedTemp', 'Bed temperature', 0, 120, 1, '°C', String(fil.bed))}
          ${num('fan', 'Cooling fan', 0, 100, 5, '%', String(fil.fan))}
          ${num('retractLength', 'Pull-back (retraction) length', 0, 10, 0.1, 'mm')}
          ${num('retractSpeed', 'Pull-back speed', 5, 100, 1, 'mm/s')}
          <label class="sp-row"><span>Filament thickness</span><select data-key="filamentDiameter">${opt(1.75, '1.75 mm', s.filamentDiameter)}${opt(2.85, '2.85 mm', s.filamentDiameter)}</select></label>
          ${num('brimWidth', 'Brim width', 1, 20, 1, 'mm')}
          <button type="button" class="sp-reset">Reset all settings</button>
        </div>
      </section>`;

    el.querySelectorAll('[data-key]').forEach(inp => inp.addEventListener(inp.type === 'range' ? 'input' : 'change', () => this.onField(inp)));
    el.querySelectorAll('[data-custom]').forEach(inp => inp.addEventListener('change', () => {
      const k = inp.dataset.custom;
      if (k === 'flavor') this.settings.custom.flavor = inp.value;
      else {
        const v = Math.round(+inp.value);
        if (!(v >= 50 && v <= 1000)) { this.toast('Please type a size from 50 to 1000 mm.'); inp.value = this.settings.custom[k]; return; }
        this.settings.custom[k] = v;
      }
      this.changed();
    }));
    const adv = el.querySelector('.sp-adv'), advBtn = el.querySelector('.sp-adv-toggle');
    advBtn.addEventListener('click', () => {
      adv.hidden = !adv.hidden;
      advBtn.textContent = adv.hidden ? 'Advanced ▸' : 'Advanced ▾';
      advBtn.setAttribute('aria-expanded', String(!adv.hidden));
    });
    el.querySelector('.sp-reset').addEventListener('click', () => {
      this.settings = { ...DEFAULTS, printerId: this.settings.printerId, custom: { ...this.settings.custom } };
      this.applyPrinterDefaults();
      this.buildPanel();
      this.changed();
      this.toast('Settings are back to normal.');
    });
    el.querySelectorAll('input[type=number]').forEach(i => i.addEventListener('keydown', e => e.stopPropagation()));

    document.getElementById('sp-slice').onclick = () => this.slice();
    document.getElementById('sp-save-stl').onclick = () => this.saveSTL();
    document.getElementById('sp-save-gcode').onclick = () => this.saveGcode();
  }
  applyPrinterDefaults() {
    const pr = this.printer();
    this.settings.retractLength = pr.retract ?? DEFAULTS.retractLength;
  }
  onField(inp) {
    const k = inp.dataset.key, s = this.settings;
    let v;
    if (inp.type === 'checkbox') v = inp.checked;
    else if (inp.type === 'number' || inp.type === 'range') {
      if (inp.value === '' && ['nozzleTemp', 'bedTemp', 'fan'].includes(k)) v = null; // empty = use the filament's own
      else {
        v = parseFloat(inp.value);
        const min = parseFloat(inp.min), max = parseFloat(inp.max);
        if (!isFinite(v)) { this.toast('Please type a number.'); inp.value = s[k] ?? ''; return; }
        if (v < min || v > max) { this.toast(`That one goes from ${min} to ${max}.`); v = Math.min(max, Math.max(min, v)); inp.value = v; }
      }
    } else v = isNaN(+inp.value) || k === 'printerId' || k === 'filament' || k === 'pattern' || k === 'adhesion' ? inp.value : +inp.value;
    s[k] = v;
    if (k === 'infill') document.getElementById('sp-infill-val').textContent = v + '%';
    if (k === 'nozzle') { s.lineWidth = Math.round(v * 1.05 * 100) / 100; this.buildPanel(); }
    if (k === 'printerId') { this.applyPrinterDefaults(); this.buildPanel(); this.showBed(); }
    if (k === 'filament') this.buildPanel();
    if (k === 'layerHeight' && s.layerHeight > s.nozzle * 0.75) this.toast('That layer is thick for this nozzle. Prints may come out weak.');
    this.changed();
  }
  changed() {
    this.save();
    if (this.result) {
      this.clearPreview();
      document.getElementById('sp-result').hidden = true;
      document.getElementById('sp-status').textContent = 'Settings changed. Press Slice again to see the new layers.';
    }
    this.showBed();
  }

  // ---------- screen on / off ----------
  enter() {
    this.active = true;
    M.setSelection([]);
    this.ed.setDisabled(true);
    this.panel.hidden = false;
    document.getElementById('shapes-panel').hidden = true;
    document.getElementById('inspector').hidden = true;
    this.showBed();
    document.getElementById('sp-status').textContent = state.objects.some(o => !o.hidden && !o.hole)
      ? 'Pick your printer and settings, then press Slice.' : 'There is nothing to print yet. Go back to Design and add a shape.';
    this.vp.fitBox(new THREE.Box3(new THREE.Vector3(-this.resolved().bedW / 2, 0, -this.resolved().bedD / 2), new THREE.Vector3(this.resolved().bedW / 2, 40, this.resolved().bedD / 2)));
  }
  exit() {
    this.active = false;
    this.worker?.terminate(); this.worker = null;
    this.clearPreview();
    this.hideBed();
    this.panel.hidden = true;
    document.getElementById('shapes-panel').hidden = false;
    this.ed.setDisabled(false);
    this.vp.objectsRoot.visible = true;
    this.vp.requestRender();
  }

  showBed() {
    this.hideBed();
    if (!this.active) return;
    const r = this.resolved();
    const g = new THREE.Group();
    const box = new THREE.BoxGeometry(r.bedW, r.bedH, r.bedD);
    box.translate(0, r.bedH / 2, 0);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: 0xd4a017, transparent: true, opacity: 0.55 }));
    box.dispose();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(r.bedW, r.bedD).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xd4a017, transparent: true, opacity: 0.12, depthWrite: false }));
    floor.position.y = 0.05;
    g.add(edges, floor);
    this.bed = g;
    this.vp.scene.add(g);
    this.vp.requestRender();
  }
  hideBed() {
    if (!this.bed) return;
    this.vp.scene.remove(this.bed);
    this.bed.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    this.bed = null;
    this.vp.requestRender();
  }

  // ---------- slicing ----------
  prepare() {
    const { meshes, holesSkipped } = collectTriangles(state.objects);
    if (!meshes.length) return { error: 'There is nothing to print yet. Go back to Design and add a solid shape.' };
    const r = this.resolved();
    const b = boundsOf(meshes);
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    if (size[0] > r.bedW || size[1] > r.bedD || size[2] > r.bedH) {
      return { error: `Your design is ${size.map(v => Math.round(v)).join(' x ')} mm, but this printer fits ${r.bedW} x ${r.bedD} x ${r.bedH} mm. Make it smaller in Design, or pick a bigger printer.` };
    }
    // put the design in the middle of the bed, sitting on it
    const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2, z0 = b.min[2];
    for (const m of meshes) for (let i = 0; i < m.length; i += 3) { m[i] -= cx; m[i + 1] -= cy; m[i + 2] -= z0; }
    return { meshes, maxZ: size[2], holesSkipped, settings: r };
  }

  slice() {
    const job = this.prepare();
    const status = document.getElementById('sp-status');
    if (job.error) { status.textContent = job.error; this.toast(job.error); return; }
    if (job.holesSkipped) this.toast(`${job.holesSkipped} hole shape(s) aren't grouped with anything, so they were left out. Group a hole with a solid shape to cut it.`);
    this.worker?.terminate();
    this.clearPreview();
    document.getElementById('sp-result').hidden = true;
    const btn = document.getElementById('sp-slice');
    btn.disabled = true;
    const started = performance.now();
    const w = (this.worker = new Worker(new URL('./slicer-worker.js', import.meta.url), { type: 'module' }));
    w.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') { btn.textContent = `Slicing… ${Math.round(m.p * 100)}%`; status.textContent = m.stage + '…'; return; }
      btn.disabled = false; btn.textContent = 'Slice';
      w.terminate(); this.worker = null;
      if (m.type === 'error') { status.textContent = 'Slicing stopped: ' + m.message; this.toast('Slicing hit a problem. Try a different setting.'); console.error(m.message); return; }
      this.result = { ...m, settings: job.settings };
      this.showResult(performance.now() - started);
    };
    w.onerror = err => {
      btn.disabled = false; btn.textContent = 'Slice';
      status.textContent = 'The slicer could not start. Check your internet the first time, then try again.';
      console.error(err);
    };
    btn.textContent = 'Slicing… 0%';
    w.postMessage({ meshes: job.meshes, set: job.settings, maxZ: job.maxZ }, job.meshes.map(m => m.buffer));
  }

  showResult(ms) {
    const r = this.result, st = r.stats;
    const h = Math.floor(st.time / 3600), min = Math.round((st.time % 3600) / 60);
    document.getElementById('sp-status').textContent = `Sliced in ${(ms / 1000).toFixed(1)} seconds. Drag the slider to look at each layer.`;
    document.getElementById('sp-stats').innerHTML = `
      <div><b>${h ? h + ' h ' : ''}${min} min</b><span>print time (about)</span></div>
      <div><b>${st.meters.toFixed(2)} m</b><span>filament (${st.grams.toFixed(1)} g)</span></div>
      <div><b>${st.layers}</b><span>layers</span></div>`;
    const bambu = r.settings.flavor === 'bambu';
    document.getElementById('sp-save-gcode').hidden = bambu;
    document.getElementById('sp-bambu-note').hidden = !bambu;
    document.getElementById('sp-result').hidden = false;
    this.buildPreview();
  }

  // ---------- layer preview ----------
  buildPreview() {
    const r = this.result;
    const n = r.segTypes.length;
    const pos = new Float32Array(n * 6), col = new Float32Array(n * 6);
    const s = r.segs;
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      // printer (x, y, z) back to the app's (x, z, -y)
      pos[o] = s[o]; pos[o + 1] = s[o + 2]; pos[o + 2] = -s[o + 1];
      pos[o + 3] = s[o + 3]; pos[o + 4] = s[o + 5]; pos[o + 5] = -s[o + 4];
      c.set(TYPES[r.segTypes[i]]?.color || '#888');
      col[o] = col[o + 3] = c.r; col[o + 1] = col[o + 4] = c.g; col[o + 2] = col[o + 5] = c.b;
    }
    const geo = new LineSegmentsGeometry();
    geo.setPositions(pos);
    geo.setColors(col);
    const mat = new LineMaterial({ vertexColors: true, linewidth: 2.2, worldUnits: false });
    mat.resolution.set(this.vp.canvas.clientWidth, this.vp.canvas.clientHeight);
    this.preview = new LineSegments2(geo, mat);
    this.vp.scene.add(this.preview);
    this.vp.objectsRoot.visible = false;
    const layers = r.stats.layers;
    this.slider.max = String(layers);
    this.slider.value = String(layers);
    this.bar.hidden = false;
    this.showLayer(layers);
  }
  showLayer(k) {
    const r = this.result;
    if (!r || !this.preview) return;
    k = Math.max(1, Math.min(r.stats.layers, k));
    this.preview.geometry.instanceCount = r.layerStarts[k];
    this.layerLabel.innerHTML = `Layer <b>${k}</b> of ${r.stats.layers}<br>${M.fmt(r.layerZ[k - 1])} ${M.unitLabel()}`;
    this.vp.requestRender();
  }
  clearPreview() {
    if (this.preview) {
      this.vp.scene.remove(this.preview);
      this.preview.geometry.dispose();
      this.preview.material.dispose();
      this.preview = null;
    }
    this.result = null;
    this.bar.hidden = true;
    this.vp.objectsRoot.visible = true;
    this.vp.requestRender();
  }
  buildLegend() {
    document.getElementById('layer-legend').innerHTML = Object.values(TYPES)
      .map(t => `<span><i style="background:${t.color}"></i>${t.label}</span>`).join('');
  }

  // ---------- saving ----------
  async saveSTL() {
    const sel = M.selectedObjects();
    const { meshes, holesSkipped } = collectTriangles(sel.length && !this.active ? sel : state.objects);
    if (!meshes.length) { this.toast('There is nothing to save yet. Add a solid shape first.'); return; }
    const saved = await download(stlBlob(meshes), safeName() + '.stl', this.toast);
    if (!saved) return;
    this.toast(holesSkipped
      ? `Saved! (${holesSkipped} hole shape(s) weren't grouped with anything, so they were left out.)`
      : 'Saved the design as an STL file. Look in your Downloads folder.');
  }
  async saveGcode() {
    if (!this.result?.gcode) { this.toast('Press Slice first.'); return; }
    const name = `${safeName()}_${this.printer().id}.gcode`;
    const saved = await download(new Blob([this.result.gcode], { type: 'text/plain' }), name, this.toast);
    if (!saved) return;
    this.toast(inLinkPage()
      ? 'Saved the print file inside a .zip. Open the .zip, then copy the .gcode file to your printer.'
      : 'Saved the print file. Copy it to your printer’s memory card or send it with your printer’s app.');
  }
}
