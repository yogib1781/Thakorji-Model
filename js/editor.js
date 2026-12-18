// The editor: picking shapes, dragging them, the resize squares, turning arrows,
// lift cone, align dots, mirror arrows, and every "do something to my shapes" action.
import * as THREE from 'three';
import * as M from './model.js';
import { state } from './model.js';
import { SHAPES, getShapeGeometry, defaultParams } from './shapes.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const AXES = [V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)];
const GOLD = 0xd4a017;
const placeholder = new THREE.BoxGeometry(20, 6, 8);

function overlayMat(color, opacity = 1) {
  return new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity });
}
function lineMat(color, opacity = 1) {
  return new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity });
}
const pickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false, colorWrite: false });

export class Editor {
  constructor(vp, ui) {
    this.vp = vp;
    this.ui = ui; // { toast(msg), onToolMode(mode) }
    this.meshes = new Map();
    this.mode = 'normal';
    this.drag = null;
    this.hovered = null;
    this.showDims = false;
    this.alignKey = null;
    this.repeat = null;
    this.clipboard = null;
    this.isTouch = matchMedia('(pointer: coarse)').matches;

    this.gizmo = new THREE.Group();
    vp.overlay.add(this.gizmo);
    // The workplane: the surface you build on. It starts as the build plate.
    this.wp = { origin: V(), q: new THREE.Quaternion(), custom: false };
    this.ruler = null; // { origin, q }
    this.rulerGroup = new THREE.Group();
    this.readout = new THREE.Group();
    vp.overlay.add(this.rulerGroup, this.readout);
    this.wpPreview = null;
    this.ghost = null;

    this.holeMatTemplate = { color: 0x8a949f, opacity: 0.42 };
    this.setupDims();
    this.setupRulerLabels();
    vp.beforeRender.push(() => this.beforeRender());
    vp.controls.addEventListener('end', () => this.refreshGizmo());

    const cv = vp.canvas;
    // "capture" makes these run before the camera controls see the click.
    cv.addEventListener('pointerdown', e => this.onDown(e), { capture: true });
    cv.addEventListener('pointermove', e => this.onMove(e));
    cv.addEventListener('pointerup', e => this.onUp(e));
    cv.addEventListener('pointercancel', e => this.onUp(e, true));
    cv.addEventListener('pointerleave', () => { if (!this.drag) this.setHover(null); });
  }

  // =====================================================================
  // Keeping the 3D shapes in step with the design notebook
  // =====================================================================
  syncMeshes() {
    const seen = new Set();
    for (const o of state.objects) {
      seen.add(o.id);
      let geom;
      try { geom = M.geometryOf(o); } catch { geom = placeholder; }
      if (!geom.boundsTree && geom.computeBoundsTree) geom.computeBoundsTree();
      let mesh = this.meshes.get(o.id);
      if (!mesh) {
        mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.02 }));
        mesh.matrixAutoUpdate = false;
        mesh.userData.id = o.id;
        this.meshes.set(o.id, mesh);
        this.vp.objectsRoot.add(mesh);
      }
      if (mesh.geometry !== geom) mesh.geometry = geom;
      this.paintMesh(mesh, o);
      M.objMatrix(o, mesh.matrix);
      mesh.matrixWorldNeedsUpdate = true;
      mesh.visible = !o.hidden;
    }
    for (const [id, mesh] of this.meshes) {
      if (!seen.has(id)) {
        this.vp.objectsRoot.remove(mesh);
        mesh.material.dispose();
        this.meshes.delete(id);
      }
    }
    this.refreshGizmo();
    this.vp.requestRender();
  }
  paintMesh(mesh, o) {
    const m = mesh.material;
    if (o.hole) {
      if (!m.transparent) { m.transparent = true; m.depthWrite = false; m.needsUpdate = true; }
      m.color.set(this.holeMatTemplate.color);
      m.opacity = this.holeMatTemplate.opacity;
      mesh.renderOrder = 1;
    } else {
      if (m.transparent) { m.transparent = false; m.depthWrite = true; m.opacity = 1; m.needsUpdate = true; }
      m.color.set(o.color);
      mesh.renderOrder = 0;
    }
    m.side = mesh.matrix.determinant() < 0 ? THREE.DoubleSide : THREE.FrontSide;
  }
  // Fast path while dragging: only move the shapes, don't rebuild anything.
  moveMeshes(objs) {
    for (const o of objs) {
      const mesh = this.meshes.get(o.id);
      if (!mesh) continue;
      M.objMatrix(o, mesh.matrix);
      mesh.matrixWorldNeedsUpdate = true;
    }
    this.refreshGizmo();
    this.vp.requestRender();
  }

  // =====================================================================
  // The selection "frame": the box the handles sit on
  // =====================================================================
  computeFrame() {
    const objs = M.selectedObjects().filter(o => !o.hidden);
    if (!objs.length) return null;
    if (objs.length === 1) {
      const o = objs[0];
      let g;
      try { g = M.geometryOf(o); } catch { g = placeholder; }
      if (!g.boundingBox) g.computeBoundingBox();
      const m = M.objMatrix(o, new THREE.Matrix4());
      const p = V(), q = new THREE.Quaternion(), s = V();
      m.decompose(p, q, s);
      const center = g.boundingBox.getCenter(V()).applyMatrix4(m);
      const half = g.boundingBox.getSize(V()).multiply(V(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z))).multiplyScalar(0.5);
      return { q, center, half, single: true, objs };
    }
    const q = this.wp.q.clone();
    const lb = this.localBox(objs, q, V());
    return {
      q, center: lb.getCenter(V()).applyQuaternion(q), half: lb.getSize(V()).multiplyScalar(0.5),
      single: false, objs, box: M.selectionBox(objs),
    };
  }

  refreshGizmo() {
    const g = this.gizmo;
    g.traverse(o => { if (o !== g) { o.geometry?.dispose?.(); if (o.material && o.material !== pickMat) o.material.dispose?.(); } });
    g.clear();
    this.handles = [];
    const frame = (this.frame = this.disabled ? null : this.drag?.frame && this.drag.keepFrame ? this.drag.frame : this.computeFrame());
    this.buildRulerReadout();
    if (!frame) { this.vp.requestRender(); return; }
    const locked = frame.objs.some(o => o.locked);
    const fg = new THREE.Group();
    fg.position.copy(frame.center);
    fg.quaternion.copy(frame.q);
    g.add(fg);
    this.frameGroup = fg;
    const h = frame.half;

    // outline
    const box = new THREE.BoxGeometry(h.x * 2, h.y * 2, h.z * 2);
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(box), lineMat(locked ? 0x888888 : GOLD, 0.85));
    box.dispose();
    outline.renderOrder = 9;
    fg.add(outline);

    if (this.mode === 'align') return this.buildAlignDots(frame);
    if (this.mode === 'mirror') return this.buildMirrorArrows(frame);
    if (locked) { this.vp.requestRender(); return; }

    // resize squares
    const sq = (pos, axes, signs, kind = 'resize') => {
      const grp = new THREE.Group();
      grp.position.copy(pos);
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), overlayMat(0xffffff));
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), lineMat(0x222222));
      m.renderOrder = 11; edge.renderOrder = 12;
      grp.add(m, edge);
      grp.userData = { handle: { kind, axes, signs }, px: 9, face: m };
      fg.add(grp);
      this.handles.push(grp);
    };
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) sq(V(sx * h.x, -h.y, sz * h.z), [0, 2], [sx, sz]);
    for (const s of [-1, 1]) { sq(V(s * h.x, -h.y, 0), [0], [s]); sq(V(0, -h.y, s * h.z), [2], [s]); }
    sq(V(0, h.y, 0), [1], [1]);

    // lift cone
    const lift = new THREE.Group();
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.2, 20), overlayMat(0x111111));
    cone.renderOrder = 11;
    const pick = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), pickMat);
    lift.add(cone, pick);
    lift.userData = { handle: { kind: 'lift' }, px: 14, face: cone, liftOffset: 28 };
    fg.add(lift);
    this.handles.push(lift);

    // turning arrows
    const px = (this.builtPx = this.vp.pixelSize(frame.center));
    const arc = (axis, radius, placeFn) => {
      const tube = px * 2.2;
      const grp = new THREE.Group();
      // a short curved arrow: 50 degrees of a circle, centered on the corner
      const a0 = THREE.MathUtils.degToRad(20), a1 = THREE.MathUtils.degToRad(70);
      const ringGeo = new THREE.TorusGeometry(radius, tube, 6, 24, a1 - a0).rotateZ(a0);
      const ring = new THREE.Mesh(ringGeo, overlayMat(0x333333, 0.9));
      ring.renderOrder = 11;
      const pk = new THREE.Mesh(new THREE.TorusGeometry(radius, tube * 5, 6, 16, a1 - a0).rotateZ(a0), pickMat);
      const tipGeo = new THREE.ConeGeometry(tube * 3.2, tube * 7, 12);
      const tipAt = (a, dir) => {
        const t = new THREE.Mesh(tipGeo, ring.material);
        t.position.set(Math.cos(a) * radius, Math.sin(a) * radius, 0);
        t.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize());
        t.renderOrder = 11;
        return t;
      };
      const tip = tipAt(a1, V(-Math.sin(a1), Math.cos(a1), 0));
      const tip2 = tipAt(a0, V(Math.sin(a0), -Math.cos(a0), 0));
      grp.add(ring, pk, tip, tip2);
      placeFn(grp);
      grp.userData = { handle: { kind: 'rotate', axis, radius }, face: ring, faces: [ring, tip, tip2] };
      fg.add(grp);
      this.handles.push(grp);
    };
    const pad = px * 18;
    arc(1, Math.max(h.x, h.z) * 1.15 + pad, gr => { gr.rotation.set(Math.PI / 2, 0, 0); gr.rotateOnWorldAxis(AXES[1], -Math.PI / 2); gr.position.y = -h.y; });
    arc(2, Math.max(h.x, h.y) * 1.15 + pad, gr => { gr.rotation.z = Math.PI / 2; gr.position.z = h.z; });
    arc(0, Math.max(h.y, h.z) * 1.15 + pad, gr => { gr.rotation.y = -Math.PI / 2; gr.position.x = h.x; });

    this.vp.requestRender();
  }

  buildAlignDots(frame) {
    const box = frame.single ? M.selectionBox(frame.objs) : frame.box;
    // Align dots sit on world axes, so rebuild them outside the (maybe turned) frame.
    this.frameGroup.quaternion.identity();
    this.frameGroup.position.set(0, 0, 0);
    this.frameGroup.clear();
    const min = box.min, max = box.max, c = box.getCenter(V());
    const size = box.getSize(V());
    const off = Math.max(6, Math.max(size.x, size.z) * 0.15);
    const dot = (pos, axis, where) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), overlayMat(0x333333));
      m.renderOrder = 11;
      m.position.copy(pos);
      m.userData = { handle: { kind: 'align', axis, where }, px: 6, face: m };
      this.frameGroup.add(m);
      this.handles.push(m);
    };
    const vals = (a) => [min.getComponent(a), c.getComponent(a), max.getComponent(a)];
    vals(0).forEach((v, i) => dot(V(v, min.y, max.z + off), 0, i));
    vals(2).forEach((v, i) => dot(V(max.x + off, min.y, v), 2, i));
    vals(1).forEach((v, i) => dot(V(min.x - off, v, max.z + off), 1, i));
    this.vp.requestRender();
  }

  buildMirrorArrows(frame) {
    const h = frame.half;
    const px = this.vp.pixelSize(frame.center);
    const off = px * 26;
    const arrow = (axis, sign) => {
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.1, 20), overlayMat(0x333333));
      m.renderOrder = 11;
      const p = V(); p.setComponent(axis, sign * (h.getComponent(axis) + off));
      m.position.copy(p);
      const dir = AXES[axis].clone().multiplyScalar(sign);
      m.quaternion.setFromUnitVectors(V(0, 1, 0), dir);
      m.userData = { handle: { kind: 'mirror', axis }, px: 16, face: m };
      this.frameGroup.add(m);
      this.handles.push(m);
    };
    for (const a of [0, 1, 2]) for (const s of [-1, 1]) arrow(a, s);
    this.vp.requestRender();
  }

  // Runs right before each drawing: keeps handles the same size on screen, moves labels.
  beforeRender() {
    // The turning arrows are sized for one zoom level; rebuild them when the zoom changes a lot.
    if (this.frame && this.builtPx && !this.drag) {
      const px = this.vp.pixelSize(this.frame.center);
      if (Math.abs(px - this.builtPx) / this.builtPx > 0.2) this.refreshGizmo();
    }
    if (this.frameGroup && this.handles) {
      this.frameGroup.updateMatrixWorld(true);
      for (const hd of this.handles) {
        const ud = hd.userData;
        if (ud.liftOffset !== undefined) {
          const px = this.vp.pixelSize(this.frame.center);
          hd.position.set(0, this.frame.half.y + ud.liftOffset * px, 0);
        }
        if (ud.px) {
          const wp = hd.getWorldPosition(V());
          hd.scale.setScalar(this.vp.pixelSize(wp) * ud.px);
        }
      }
    }
    this.placeDims();
  }

  // =====================================================================
  // Mouse and touch
  // =====================================================================
  hitHandle(e) {
    if (!this.handles?.length) return null;
    const ray = this.vp.rayFrom(e.clientX, e.clientY);
    this.gizmo.updateMatrixWorld(true);
    const hits = ray.intersectObjects(this.handles, true);
    for (const h of hits) {
      let o = h.object;
      while (o && !o.userData.handle) o = o.parent;
      if (o) return { obj: o, point: h.point };
    }
    return null;
  }
  hitShape(e) {
    const ray = this.vp.rayFrom(e.clientX, e.clientY);
    const list = [...this.meshes.values()].filter(m => m.visible);
    const hit = ray.intersectObjects(list, false)[0];
    return hit ? { id: hit.object.userData.id, point: hit.point, hit } : null;
  }
  planeHit(e, plane) {
    const ray = this.vp.rayFrom(e.clientX, e.clientY).ray;
    return ray.intersectPlane(plane, V());
  }

  onDown(e) {
    if (this.drag) return; // already busy with one finger/button
    const isMouse = e.pointerType === 'mouse';
    // Tinkercad-style: Ctrl (or Cmd) + left-drag spins the view; add Shift to slide it.
    // (The camera helper treats a held Ctrl as "swap", so PAN here means spin, and ROTATE means slide.)
    const mb = this.vp.controls.mouseButtons;
    if (isMouse && e.button === 0 && (e.ctrlKey || e.metaKey)) {
      mb.LEFT = e.shiftKey ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
      return;
    }
    mb.LEFT = null;
    if (this.disabled) return; // slicing view: only the camera moves
    if (isMouse && e.button !== 0) return; // right/middle: camera controls
    this.vp.canvas.focus({ preventScroll: true });

    if (this.mode === 'workplane') { e.stopImmediatePropagation(); this.pickWorkplane(e); return; }
    if (this.mode === 'ruler') { e.stopImmediatePropagation(); this.placeRuler(e); return; }

    const handle = this.hitHandle(e);
    if (handle) {
      const { kind } = handle.obj.userData.handle;
      e.stopImmediatePropagation();
      if (kind === 'align') { this.doAlign(handle.obj.userData.handle); return; }
      if (kind === 'mirror') { this.doMirror(handle.obj.userData.handle.axis); return; }
      this.startHandleDrag(e, handle);
      return;
    }

    const shape = this.hitShape(e);
    if (this.mode !== 'normal') {
      if (this.mode === 'align' && shape && state.selection.has(shape.id)) {
        this.alignKey = shape.id;
        this.ui.toast('This shape will stay put. The others line up with it.');
        e.stopImmediatePropagation();
        return;
      }
      this.setMode('normal');
    }

    if (shape) {
      e.stopImmediatePropagation();
      const already = state.selection.has(shape.id);
      if (e.shiftKey) {
        if (!already) M.setSelection([...state.selection, shape.id]);
      } else if (!already) {
        M.setSelection([shape.id]);
      }
      this.beginDrag(e, {
        type: 'move-pending', startX: e.clientX, startY: e.clientY, hitId: shape.id,
        toggleOff: e.shiftKey && already, point: shape.point, alt: e.altKey,
      });
      return;
    }

    // empty space
    if (isMouse) {
      e.stopImmediatePropagation();
      this.beginDrag(e, { type: 'box', startX: e.clientX, startY: e.clientY, shift: e.shiftKey });
    } else {
      // touch: one finger on empty space spins the camera; a quick tap deselects
      this.tap = { x: e.clientX, y: e.clientY, t: performance.now() };
    }
  }

  beginDrag(e, d) {
    this.drag = { pointerId: e.pointerId, ...d };
    this.vp.controls.enabled = false;
    try { this.vp.canvas.setPointerCapture(e.pointerId); } catch { /* fine */ }
  }

  onMove(e) {
    const d = this.drag;
    if (this.disabled) return;
    if (!d) {
      if (this.mode === 'workplane') { this.updateWpPreview(e); return; }
      if (e.pointerType === 'mouse') {
        const h = this.hitHandle(e);
        this.setHover(h?.obj || null);
        if (h && (h.obj.userData.handle.kind === 'resize')) this.setShowDims(true);
        this.vp.canvas.style.cursor = h ? 'pointer' : (this.hitShape(e) ? 'move' : 'default');
      }
      return;
    }
    if (e.pointerId !== d.pointerId) return;
    if (d.type === 'move-pending') {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      this.startMove(e, d);
    }
    if (d.type === 'move') this.updateMove(e);
    else if (d.type === 'resize') this.updateResize(e);
    else if (d.type === 'rotate') this.updateRotate(e);
    else if (d.type === 'lift') this.updateLift(e);
    else if (d.type === 'box') this.updateBox(e);
  }

  onUp(e, cancelled = false) {
    const d = this.drag;
    if (!d) {
      if (this.tap && !cancelled) {
        const moved = Math.hypot(e.clientX - this.tap.x, e.clientY - this.tap.y);
        if (moved < 8 && performance.now() - this.tap.t < 400 && state.selection.size) M.setSelection([]);
      }
      this.tap = null;
      return;
    }
    if (e.pointerId !== d.pointerId) return;
    this.drag = null;
    this.vp.controls.enabled = true;
    try { this.vp.canvas.releasePointerCapture(e.pointerId); } catch { /* fine */ }
    this.hideLabel();

    if (d.type === 'move-pending') {
      if (d.toggleOff) M.setSelection([...state.selection].filter(id => id !== d.hitId));
      return;
    }
    if (d.type === 'box') return this.finishBox(e, d);

    if (cancelled) { this.restoreOriginals(d); return; }
    const changed = M.commit();
    if (changed) this.noteRepeat();
    this.refreshGizmo();
  }

  restoreOriginals(d) {
    if (!d.originals) return;
    for (const [id, o0] of d.originals) {
      const o = M.byId(id);
      if (o) Object.assign(o, { pos: [...o0.pos], quat: [...o0.quat], scale: [...o0.scale] });
    }
    this.syncMeshes();
  }

  setHover(obj) {
    if (this.hovered === obj) return;
    const paint = (o, color) => {
      if (!o) return;
      const faces = o.userData.faces || [o.userData.face];
      faces.forEach(f => f?.material.color.set(color));
    };
    if (this.hovered) {
      const k = this.hovered.userData.handle?.kind;
      paint(this.hovered, k === 'resize' ? 0xffffff : k === 'lift' ? 0x111111 : 0x333333);
    }
    this.hovered = obj;
    paint(obj, GOLD);
    this.vp.requestRender();
  }

  // ---------- moving ----------
  startMove(e, d) {
    const objs = M.selectedObjects();
    if (objs.some(o => o.locked)) {
      this.ui.toast('A selected shape is locked. Unlock it (Ctrl+L) to move it.');
      d.type = 'none';
      return;
    }
    if (d.alt) {
      // Alt + drag: leave the originals and drag copies.
      const copies = objs.map(o => this.cloneObj(o));
      state.objects.push(...copies);
      M.setSelection(copies.map(c => c.id));
      this.syncMeshes();
    }
    const moving = M.selectedObjects();
    d.type = 'move';
    d.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.wpNormal(), d.point);
    d.start = d.point.clone();
    d.originals = new Map(moving.map(o => [o.id, { pos: [...o.pos], quat: [...o.quat], scale: [...o.scale] }]));
    d.objs = moving;
  }
  updateMove(e) {
    const d = this.drag;
    const p = this.planeHit(e, d.plane);
    if (!p) return;
    const local = p.clone().sub(d.start).applyQuaternion(this.wp.q.clone().invert());
    let dx = local.x, dz = local.z;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dz)) dz = 0; else dx = 0; }
    dx = M.snapValue(dx); dz = M.snapValue(dz);
    const move = V(dx, 0, dz).applyQuaternion(this.wp.q);
    for (const o of d.objs) {
      const o0 = d.originals.get(o.id);
      o.pos = V(...o0.pos).add(move).toArray();
    }
    this.moveMeshes(d.objs);
    this.showLabel(e, `X ${M.fmt(dx)}  Y ${M.fmt(-dz)} ${M.unitLabel()}`);
  }

  // ---------- handles ----------
  startHandleDrag(e, handle) {
    const frame = this.frame;
    const info = handle.obj.userData.handle;
    const objs = frame.objs;
    const d = {
      type: info.kind, info, frame, keepFrame: info.kind === 'rotate', objs,
      originals: new Map(objs.map(o => [o.id, { pos: [...o.pos], quat: [...o.quat], scale: [...o.scale] }])),
    };
    const up = AXES[1].clone().applyQuaternion(frame.q);
    const hp = handle.obj.getWorldPosition(V());
    if (info.kind === 'resize') {
      if (info.axes.length === 1 && info.axes[0] === 1) d.plane = this.facingPlane(up, hp);
      else d.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(up, hp);
    } else if (info.kind === 'lift') {
      d.plane = this.facingPlane(this.wpNormal(), hp);
    } else if (info.kind === 'rotate') {
      d.axisWorld = AXES[info.axis].clone().applyQuaternion(frame.q);
      d.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(d.axisWorld, frame.center);
    }
    const start = this.planeHit(e, d.plane);
    if (!start) return;
    d.start = start;
    this.beginDrag(e, d);
    this.drag = d; // beginDrag spreads; keep references intact
    this.drag.pointerId = e.pointerId;
    if (info.kind === 'resize') this.setShowDims(true);
  }
  facingPlane(axis, through) {
    const camDir = this.vp.camera.getWorldDirection(V());
    const n = camDir.sub(axis.clone().multiplyScalar(camDir.dot(axis)));
    if (n.lengthSq() < 1e-8) n.set(1, 0, 0).cross(axis);
    return new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), through);
  }
  toFrame(p, frame) {
    return p.clone().sub(frame.center).applyQuaternion(frame.q.clone().invert());
  }

  updateResize(e) {
    const d = this.drag, f = d.frame;
    const p = this.planeHit(e, d.plane);
    if (!p) return;
    const cur = this.toFrame(p, f), start = this.toFrame(d.start, f);
    const fac = V(1, 1, 1), anchor = V(0, -f.half.y, 0);
    d.info.axes.forEach((a, i) => {
      const s = d.info.signs[i];
      const h = f.half.getComponent(a);
      const delta = cur.getComponent(a) - start.getComponent(a);
      let len = M.snapValue(2 * h + s * delta);
      len = Math.max(len, Math.max(0.1, state.snap || 0.1));
      fac.setComponent(a, len / (2 * h));
      anchor.setComponent(a, -s * h);
    });
    if (e.shiftKey) {
      let k = 1;
      for (const a of d.info.axes) if (Math.abs(fac.getComponent(a) - 1) >= Math.abs(k - 1)) k = fac.getComponent(a);
      fac.set(k, k, k);
    }
    this.applyFrameScale(f, d.originals, fac, anchor);
    this.moveMeshes(d.objs);
  }

  applyFrameScale(frame, originals, fac, anchor) {
    const qInv = frame.q.clone().invert();
    for (const [id, o0] of originals) {
      const o = M.byId(id);
      if (!o) continue;
      const lp = V(...o0.pos).sub(frame.center).applyQuaternion(qInv);
      for (let i = 0; i < 3; i++) {
        const a = anchor.getComponent(i);
        lp.setComponent(i, a + fac.getComponent(i) * (lp.getComponent(i) - a));
      }
      o.pos = lp.applyQuaternion(frame.q).add(frame.center).toArray();
      if (frame.single) {
        o.scale = o0.scale.map((v, i) => v * fac.getComponent(i));
      } else {
        const R = new THREE.Matrix4().makeRotationFromQuaternion(qInv.clone().multiply(new THREE.Quaternion(...o0.quat)));
        const cols = [V(), V(), V()];
        R.extractBasis(cols[0], cols[1], cols[2]);
        o.scale = o0.scale.map((v, k) => {
          const c = cols[k];
          return v * Math.hypot(fac.x * c.x, fac.y * c.y, fac.z * c.z);
        });
      }
    }
  }

  updateRotate(e) {
    const d = this.drag, f = d.frame;
    const p = this.planeHit(e, d.plane);
    if (!p) return;
    const v0 = d.start.clone().sub(f.center), v = p.clone().sub(f.center);
    let ang = Math.atan2(v0.clone().cross(v).dot(d.axisWorld), v0.dot(v));
    let deg = THREE.MathUtils.radToDeg(ang);
    const step = e.shiftKey ? 45 : (v.length() < d.info.radius * 1.12 ? 22.5 : 1);
    deg = Math.round(deg / step) * step;
    ang = THREE.MathUtils.degToRad(deg);
    const qd = new THREE.Quaternion().setFromAxisAngle(d.axisWorld, ang);
    for (const [id, o0] of d.originals) {
      const o = M.byId(id);
      o.pos = V(...o0.pos).sub(f.center).applyQuaternion(qd).add(f.center).toArray();
      o.quat = qd.clone().multiply(new THREE.Quaternion(...o0.quat)).toArray();
    }
    this.moveMeshes(d.objs);
    this.showLabel(e, `${deg > 0 ? '+' : ''}${deg}°`);
  }

  updateLift(e) {
    const d = this.drag;
    const p = this.planeHit(e, d.plane);
    if (!p) return;
    const n = this.wpNormal();
    const dy = M.snapValue(p.clone().sub(d.start).dot(n));
    for (const [id, o0] of d.originals) {
      const o = M.byId(id);
      o.pos = V(...o0.pos).addScaledVector(n, dy).toArray();
    }
    this.moveMeshes(d.objs);
    const h = this.minAlong(d.objs, n, this.wp.origin);
    this.showLabel(e, `Height above the ${this.wp.custom ? 'workplane' : 'plate'}: ${M.fmt(h)} ${M.unitLabel()}`);
  }

  // ---------- box select ----------
  updateBox(e) {
    const d = this.drag;
    const rect = this.vp.canvas.getBoundingClientRect();
    const x1 = Math.min(d.startX, e.clientX) - rect.left, y1 = Math.min(d.startY, e.clientY) - rect.top;
    const x2 = Math.max(d.startX, e.clientX) - rect.left, y2 = Math.max(d.startY, e.clientY) - rect.top;
    d.rect = { x1, y1, x2, y2 };
    const el = this.ui.selectRect;
    if (x2 - x1 < 3 && y2 - y1 < 3) { el.hidden = true; return; }
    el.hidden = false;
    Object.assign(el.style, { left: x1 + 'px', top: y1 + 'px', width: x2 - x1 + 'px', height: y2 - y1 + 'px' });
  }
  finishBox(e, d) {
    this.ui.selectRect.hidden = true;
    const r = d.rect;
    if (!r || (r.x2 - r.x1 < 3 && r.y2 - r.y1 < 3)) {
      if (!d.shift) M.setSelection([]);
      return;
    }
    const picked = state.objects.filter(o => {
      if (o.hidden) return false;
      const c = M.worldBox(o).getCenter(V());
      const s = this.vp.toScreen(c);
      return !s.behind && s.x >= r.x1 && s.x <= r.x2 && s.y >= r.y1 && s.y <= r.y2;
    }).map(o => o.id);
    M.setSelection(d.shift ? [...new Set([...state.selection, ...picked])] : picked);
  }

  // ---------- floating label near the pointer ----------
  showLabel(e, text) {
    const el = this.ui.dragLabel;
    const rect = this.vp.canvas.getBoundingClientRect();
    el.hidden = false;
    el.textContent = text;
    el.style.left = e.clientX - rect.left + 'px';
    el.style.top = e.clientY - rect.top - 28 + 'px';
  }
  hideLabel() { this.ui.dragLabel.hidden = true; }

  // =====================================================================
  // Size labels you can click and type into (W, L, H)
  // =====================================================================
  setupDims() {
    this.dims = {};
    for (const [key, axis] of [['w', 0], ['l', 2], ['h', 1]]) {
      const wrap = document.createElement('div');
      wrap.className = 'dim';
      wrap.hidden = true;
      const input = document.createElement('input');
      input.inputMode = 'decimal';
      input.setAttribute('aria-label', { w: 'Width', l: 'Length', h: 'Height' }[key]);
      input.addEventListener('pointerdown', ev => ev.stopPropagation());
      input.addEventListener('keydown', ev => {
        ev.stopPropagation();
        if (ev.key === 'Enter') { this.typeDim(axis, input.value); input.blur(); }
        if (ev.key === 'Escape') input.blur();
      });
      input.addEventListener('change', () => this.typeDim(axis, input.value));
      input.addEventListener('blur', () => this.placeDims());
      wrap.appendChild(input);
      this.ui.dimLayer.appendChild(wrap);
      this.dims[key] = { wrap, input, axis };
    }
  }
  // Turn editing off while looking at the sliced layers (the camera still moves).
  setDisabled(on) {
    this.disabled = on;
    if (on) { this.setMode('normal'); this.hideWpPreview(); }
    this.gizmo.visible = this.rulerGroup.visible = this.readout.visible = !on;
    this.refreshGizmo();
  }
  setShowDims(on) {
    if (this.showDims === on) return;
    this.showDims = on;
    this.vp.requestRender();
  }
  placeDims() {
    const f = this.frame;
    this.placeRulerLabels();
    const show = f && (this.showDims || this.isTouch || this.ruler) && this.mode === 'normal' && !f.objs.some(o => o.locked)
      && !(this.drag && this.drag.type !== 'resize');
    for (const dm of Object.values(this.dims)) {
      if (!show) { dm.wrap.hidden = true; continue; }
      const h = f.half;
      const local = dm.axis === 0 ? V(0, -h.y, h.z) : dm.axis === 2 ? V(h.x, -h.y, 0) : V(h.x, 0, h.z);
      const world = local.applyQuaternion(f.q).add(f.center);
      const s = this.vp.toScreen(world);
      const out = dm.axis === 1 ? 34 : 22;
      // push labels outward from the middle of the shape so they don't cover it
      const c = this.vp.toScreen(f.center);
      let dx = s.x - c.x, dy = s.y - c.y;
      const len = Math.hypot(dx, dy) || 1;
      dx = (dx / len) * out; dy = (dy / len) * out;
      dm.wrap.hidden = s.behind;
      dm.wrap.style.left = s.x + dx + 'px';
      dm.wrap.style.top = s.y + dy + 'px';
      if (document.activeElement !== dm.input) dm.input.value = M.fmt(h.getComponent(dm.axis) * 2);
    }
  }
  typeDim(axis, text) {
    const f = this.frame;
    if (!f) return;
    const n = parseFloat(String(text).replace(',', '.'));
    if (!isFinite(n) || n <= 0) { this.ui.toast('Please type a size bigger than 0.'); this.placeDims(); return; }
    const len = M.fromDisplay(n);
    const old = f.half.getComponent(axis) * 2;
    const fac = V(1, 1, 1); fac.setComponent(axis, len / old);
    const anchor = V(0, -f.half.y, 0);
    const originals = new Map(f.objs.map(o => [o.id, { pos: [...o.pos], quat: [...o.quat], scale: [...o.scale] }]));
    this.applyFrameScale(f, originals, fac, anchor);
    this.syncMeshes();
    M.commit();
  }

  // =====================================================================
  // Tool modes: align and mirror
  // =====================================================================
  setMode(mode) {
    if (mode !== 'normal') {
      const sel = M.selectedObjects();
      if (mode === 'align' && sel.length < 2) { this.ui.toast('Select two or more shapes to line them up.'); mode = 'normal'; }
      if (mode === 'mirror' && !sel.length) { this.ui.toast('Select a shape first, then pick Mirror.'); mode = 'normal'; }
      if ((mode === 'align' || mode === 'mirror') && sel.some(o => o.locked)) { this.ui.toast('A selected shape is locked. Unlock it first (Ctrl+L).'); mode = 'normal'; }
    }
    this.mode = mode;
    this.alignKey = null;
    this.setHover(null);
    this.ui.onToolMode(mode);
    if (mode === 'align') this.ui.toast('Click a dot to line shapes up. Click a shape first to keep that one still.');
    if (mode === 'mirror') this.ui.toast('Click an arrow to flip the shape that way.');
    if (mode === 'workplane') this.ui.toast('Click any side of a shape to build on it. Click empty space to go back to the plate.');
    if (mode === 'ruler') this.ui.toast('Click where the ruler should start.');
    if (mode !== 'workplane') this.hideWpPreview();
    this.refreshGizmo();
  }
  toggleMode(mode) { this.setMode(this.mode === mode ? 'normal' : mode); }

  doAlign({ axis, where }) {
    const objs = M.selectedObjects();
    const key = this.alignKey && M.byId(this.alignKey);
    const ref = key ? M.worldBox(key) : M.selectionBox(objs);
    const pick = b => where === 0 ? b.min.getComponent(axis) : where === 2 ? b.max.getComponent(axis) : b.getCenter(V()).getComponent(axis);
    const target = pick(ref);
    for (const o of objs) {
      if (key && o.id === key.id) continue;
      const shift = target - pick(M.worldBox(o));
      o.pos[axis] += shift;
    }
    this.syncMeshes();
    M.commit();
  }

  doMirror(axis) {
    const f = this.frame;
    if (!f) return;
    const T = new THREE.Matrix4().makeTranslation(f.center.x, f.center.y, f.center.z);
    const Ti = new THREE.Matrix4().makeTranslation(-f.center.x, -f.center.y, -f.center.z);
    const R = new THREE.Matrix4().makeRotationFromQuaternion(f.q);
    const Ri = R.clone().invert();
    const S = new THREE.Matrix4().makeScale(axis === 0 ? -1 : 1, axis === 1 ? -1 : 1, axis === 2 ? -1 : 1);
    const MM = T.multiply(R).multiply(S).multiply(Ri).multiply(Ti);
    for (const o of M.selectedObjects()) {
      const m = M.objMatrix(o, new THREE.Matrix4());
      M.setObjMatrix(o, MM.clone().multiply(m));
    }
    this.syncMeshes();
    M.commit();
  }

  // =====================================================================
  // Actions (toolbar, keyboard, shape panel)
  // =====================================================================
  cloneObj(o) {
    const c = JSON.parse(JSON.stringify(o));
    const renew = x => { x.id = M.newId(); x.children?.forEach(renew); };
    renew(c);
    c.locked = false;
    return c;
  }

  placementPoint(clientX, clientY) {
    const ray = this.vp.rayFrom(clientX, clientY);
    const list = [...this.meshes.values()].filter(m => m.visible);
    const hit = ray.intersectObjects(list, false)[0];
    if (hit && hit.face && this.faceNormal(hit).dot(this.wpNormal()) > 0.7) return hit.point.clone();
    return ray.ray.intersectPlane(this.wpPlane(), V());
  }
  // Where a new shape sits: snapped on the workplane grid, standing on the surface.
  placeOnWorkplane(point, height) {
    const qInv = this.wp.q.clone().invert();
    const local = point.clone().sub(this.wp.origin).applyQuaternion(qInv);
    local.x = M.snapValue(local.x); local.z = M.snapValue(local.z);
    local.y += height / 2;
    return local.applyQuaternion(this.wp.q).add(this.wp.origin);
  }

  addShape(type, point) {
    let obj;
    try {
      const p = point || this.viewCenterPoint();
      obj = M.createShape(type, V());
      obj.pos = this.placeOnWorkplane(p, obj.pos[1] * 2).toArray();
      obj.quat = this.wp.q.toArray();
    } catch (err) {
      if (String(err.message) === 'font-not-ready') this.ui.toast('The letters are still loading. Check your internet, then try again.');
      else this.ui.toast('Sorry, that shape could not be made.');
      return;
    }
    state.objects.push(obj);
    this.setMode('normal');
    M.setSelection([obj.id]);
    this.syncMeshes();
    M.commit();
  }
  // Add ready-made shapes (from the chat helper or a picture). Their positions are measured from a spot
  // on the floor; that spot is put in the middle of the view, on the current workplane.
  addPrepared(objs, { group = false } = {}) {
    if (!objs.length) return;
    const center = this.viewCenterPoint(), q = this.wp.q;
    for (const o of objs) {
      o.pos = V(...o.pos).applyQuaternion(q).add(center).toArray();
      o.quat = q.clone().multiply(new THREE.Quaternion(...o.quat)).toArray();
    }
    if (group && objs.length > 1) objs = this.cutHoles(objs);
    state.objects.push(...objs);
    this.setMode('normal');
    M.setSelection(objs.map(o => o.id));
    this.syncMeshes();
    M.commit();
  }
  // Cut the holes out of the shapes they touch. Shapes of one color become one group, so every color stays.
  cutHoles(objs) {
    const box = o => M.selectionBox([o]);
    const holes = objs.filter(o => o.hole).map(o => ({ o, box: box(o) })), teams = new Map(), out = [];
    for (const o of objs) {
      if (o.hole) continue;
      if (holes.some(h => h.box.intersectsBox(box(o)))) teams.set(o.color, [...(teams.get(o.color) || []), o]);
      else out.push(o);
    }
    for (const team of teams.values()) {
      const near = holes.filter(h => team.some(o => h.box.intersectsBox(box(o)))).map(h => h.o);
      const grp = this.makeGroup([...team, ...near]);
      try { M.geometryOf(grp); out.push(grp); } catch (err) {
        console.error(err);
        this.ui.toast("One of the holes couldn't be cut out, so I left it off.");
        out.push(...team);
      }
    }
    return out;
  }
  viewCenterPoint() {
    const q = this.wp.q, local = this.vp.controls.target.clone().sub(this.wp.origin).applyQuaternion(q.clone().invert());
    local.set(THREE.MathUtils.clamp(local.x, -90, 90), 0, THREE.MathUtils.clamp(local.z, -90, 90));
    return local.applyQuaternion(q).add(this.wp.origin);
  }

  showGhost(type, point) {
    if (!point) { this.hideGhost(); return; }
    if (!this.ghost || this.ghost.userData.type !== type) {
      this.hideGhost();
      let g;
      try { g = getShapeGeometry(type, defaultParams(type)); } catch { g = placeholder; }
      this.ghost = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: SHAPES[type].color, transparent: true, opacity: 0.55 }));
      this.ghost.userData.type = type;
      if (!g.boundingBox) g.computeBoundingBox();
      this.ghost.userData.h = g.boundingBox.max.y - g.boundingBox.min.y;
      this.vp.scene.add(this.ghost);
    }
    this.ghost.position.copy(this.placeOnWorkplane(point, this.ghost.userData.h));
    this.ghost.quaternion.copy(this.wp.q);
    this.vp.requestRender();
  }
  hideGhost() {
    if (!this.ghost) return;
    this.vp.scene.remove(this.ghost);
    this.ghost.material.dispose();
    this.ghost = null;
    this.vp.requestRender();
  }

  requireSelection(what) {
    const sel = M.selectedObjects();
    if (!sel.length) { this.ui.toast(`Select a shape first, then ${what}.`); return null; }
    return sel;
  }
  requireUnlocked(sel, what) {
    if (sel.some(o => o.locked)) { this.ui.toast(`A selected shape is locked, so it can't ${what}. Unlock it with Ctrl+L.`); return false; }
    return true;
  }

  deleteSelection() {
    const sel = this.requireSelection('press Delete');
    if (!sel || !this.requireUnlocked(sel, 'be deleted')) return;
    state.objects = state.objects.filter(o => !state.selection.has(o.id));
    M.setSelection([]);
    this.repeat = null;
    this.syncMeshes();
    M.commit();
  }

  copy() {
    const sel = this.requireSelection('copy it');
    if (!sel) return;
    this.clipboard = JSON.stringify(sel);
    this.ui.toast(sel.length === 1 ? 'Copied 1 shape.' : `Copied ${sel.length} shapes.`);
  }
  paste() {
    if (!this.clipboard) { this.ui.toast('Nothing copied yet. Select a shape and press Ctrl+C first.'); return; }
    const items = JSON.parse(this.clipboard).map(o => this.cloneObj(o));
    const step = Math.max(state.snap || 1, 5);
    items.forEach(o => { o.pos[0] += step; o.pos[2] += step; o.hidden = false; });
    this.clipboard = JSON.stringify(items);
    state.objects.push(...items);
    M.setSelection(items.map(o => o.id));
    this.syncMeshes();
    M.commit();
  }

  // Duplicate and repeat: duplicate, move the copy, then duplicate again to repeat the same move.
  duplicate() {
    const sel = this.requireSelection('duplicate it');
    if (!sel) return;
    const ids = sel.map(o => o.id).sort().join();
    const rep = this.repeat && this.repeat.ids === ids && this.repeat.delta ? this.repeat.delta : null;
    const copies = sel.map(o => this.cloneObj(o));
    if (rep) {
      for (const c of copies) M.setObjMatrix(c, rep.clone().multiply(M.objMatrix(c)));
    }
    state.objects.push(...copies);
    M.setSelection(copies.map(c => c.id));
    this.syncMeshes();
    M.commit();
    this.repeat = {
      ids: copies.map(c => c.id).sort().join(),
      before: copies.map(c => M.objMatrix(c, new THREE.Matrix4())),
      firstId: copies[0].id,
      delta: rep,
      waitingForMove: !rep,
    };
  }
  noteRepeat() {
    const r = this.repeat;
    if (!r) return;
    const ids = [...state.selection].sort().join();
    if (ids !== r.ids) { this.repeat = null; return; }
    if (r.waitingForMove) {
      const first = M.byId(r.firstId);
      if (!first) { this.repeat = null; return; }
      r.delta = M.objMatrix(first, new THREE.Matrix4()).multiply(r.before[0].clone().invert());
      r.waitingForMove = false;
    }
  }

  // Several shapes -> one group shape (not in the design yet).
  makeGroup(sel) {
    const c = M.selectionBox(sel).getCenter(V());
    const toLocal = new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z);
    const children = sel.map(o => {
      const child = JSON.parse(JSON.stringify(o));
      M.setObjMatrix(child, toLocal.clone().multiply(M.objMatrix(o)));
      child.hidden = false; child.locked = false;
      return child;
    });
    const firstSolid = sel.find(o => !o.hole);
    return {
      id: M.newId(), type: 'group', name: 'Group', color: firstSolid ? firstSolid.color : '#888888',
      hole: !firstSolid, pos: c.toArray(), quat: [0, 0, 0, 1], scale: [1, 1, 1], params: {}, children,
      locked: false, hidden: false,
    };
  }
  group() {
    const sel = M.selectedObjects();
    if (sel.length < 2) { this.ui.toast('Select two or more shapes to group them.'); return; }
    if (!this.requireUnlocked(sel, 'be grouped')) return;
    this.ui.toast('Joining shapes…');
    setTimeout(() => {
      const grp = this.makeGroup(sel);
      const firstSolid = sel.find(o => !o.hole);
      try {
        M.geometryOf(grp); // build it now so problems show up right away
      } catch (err) {
        console.error(err);
        this.ui.toast("Those shapes couldn't be joined. Try moving them a little and group again.");
        return;
      }
      state.objects = state.objects.filter(o => !state.selection.has(o.id));
      state.objects.push(grp);
      M.setSelection([grp.id]);
      this.syncMeshes();
      M.commit();
      this.ui.toast(firstSolid && sel.some(o => o.hole) ? 'Grouped! The holes were cut out.' : 'Grouped!');
    }, 30);
  }

  ungroup() {
    const sel = M.selectedObjects().filter(o => o.type === 'group');
    if (!sel.length) { this.ui.toast('Select a group first, then Ungroup.'); return; }
    if (!this.requireUnlocked(sel, 'be ungrouped')) return;
    const newIds = [];
    for (const g of sel) {
      const gm = M.objMatrix(g, new THREE.Matrix4());
      const kids = g.children.map(ch => {
        const k = this.cloneObj(ch);
        M.setObjMatrix(k, gm.clone().multiply(M.objMatrix(ch)));
        newIds.push(k.id);
        return k;
      });
      const at = state.objects.indexOf(g);
      state.objects.splice(at, 1, ...kids);
    }
    M.setSelection(newIds);
    this.syncMeshes();
    M.commit();
  }

  setHole(on) {
    const sel = this.requireSelection(on ? 'make it a hole' : 'make it solid');
    if (!sel || !this.requireUnlocked(sel, 'change')) return;
    sel.forEach(o => { o.hole = on; });
    this.syncMeshes();
    M.commit();
  }
  setColor(color) {
    const sel = M.selectedObjects();
    if (!sel.length || !this.requireUnlocked(sel, 'change color')) return;
    sel.forEach(o => { o.color = color; o.hole = false; });
    this.syncMeshes();
    M.commit();
  }
  setParam(key, value, final) {
    const sel = M.selectedObjects();
    if (sel.length !== 1 || sel[0].type === 'group') return;
    const o = sel[0];
    if (o.locked) { if (final) this.ui.toast('This shape is locked. Unlock it with Ctrl+L.'); return; }
    const before = o.params[key];
    o.params[key] = value;
    try {
      M.geometryOf(o);
    } catch (err) {
      o.params[key] = before;
      this.ui.toast(String(err.message) === 'font-not-ready' ? 'The letters are still loading. Check your internet.' : 'That setting would break the shape, so it was undone.');
      return;
    }
    this.syncMeshes();
    if (final) M.commit();
  }

  hideSelection() {
    const sel = this.requireSelection('hide it');
    if (!sel) return;
    sel.forEach(o => { o.hidden = true; });
    M.setSelection([]);
    this.syncMeshes();
    M.commit();
    this.ui.toast('Hidden. Press Ctrl+Shift+H or the eye button to show everything again.');
  }
  showAll() {
    const hidden = state.objects.filter(o => o.hidden);
    if (!hidden.length) { this.ui.toast('Nothing is hidden right now.'); return; }
    hidden.forEach(o => { o.hidden = false; });
    this.syncMeshes();
    M.commit();
  }
  toggleLock() {
    const sel = this.requireSelection('lock it');
    if (!sel) return;
    const lock = sel.some(o => !o.locked);
    sel.forEach(o => { o.locked = lock; });
    this.syncMeshes();
    M.commit();
    this.ui.toast(lock ? 'Locked. It can\'t be moved or changed until you unlock it.' : 'Unlocked.');
  }
  dropToPlate() {
    const sel = this.requireSelection('drop it');
    if (!sel || !this.requireUnlocked(sel, 'move')) return;
    const n = this.wpNormal();
    for (const o of sel) o.pos = V(...o.pos).addScaledVector(n, -this.minAlong([o], n, this.wp.origin)).toArray();
    this.syncMeshes();
    M.commit();
  }
  nudge(screenX, screenY, big) {
    const sel = this.requireSelection('use the arrow keys');
    if (!sel || !this.requireUnlocked(sel, 'move')) return;
    const step = (state.snap || 0.1) * (big ? 10 : 1);
    // pick the build-plate direction that matches "right" and "up" on the screen
    const cam = this.vp.camera;
    const qInv = this.wp.q.clone().invert();
    const right = V().setFromMatrixColumn(cam.matrixWorld, 0).applyQuaternion(qInv);
    const fwd = cam.getWorldDirection(V()).applyQuaternion(qInv);
    if (Math.abs(fwd.y) > 0.95) fwd.copy(V().setFromMatrixColumn(cam.matrixWorld, 1).applyQuaternion(qInv)); // looking straight down
    const snapAxis = v => Math.abs(v.x) >= Math.abs(v.z) ? V(Math.sign(v.x), 0, 0) : V(0, 0, Math.sign(v.z));
    const move = snapAxis(right).multiplyScalar(screenX * step).add(snapAxis(fwd).multiplyScalar(screenY * step)).applyQuaternion(this.wp.q);
    for (const o of sel) o.pos = V(...o.pos).add(move).toArray();
    this.syncMeshes();
    M.commit();
    this.noteRepeat();
  }
  liftBy(dir, big) {
    const sel = this.requireSelection('lift it');
    if (!sel || !this.requireUnlocked(sel, 'move')) return;
    const step = (state.snap || 0.1) * (big ? 10 : 1);
    const n = this.wpNormal();
    for (const o of sel) o.pos = V(...o.pos).addScaledVector(n, dir * step).toArray();
    this.syncMeshes();
    M.commit();
  }
  selectAll() {
    M.setSelection(state.objects.filter(o => !o.hidden).map(o => o.id));
  }

  // =====================================================================
  // Measuring helpers
  // =====================================================================
  forEachWorldVertex(o, fn) {
    let g;
    try { g = M.geometryOf(o); } catch { g = placeholder; }
    const m = M.objMatrix(o, new THREE.Matrix4());
    const pos = g.attributes.position, v = V();
    const step = Math.max(1, Math.floor(pos.count / 20000));
    for (let i = 0; i < pos.count; i += step) fn(v.fromBufferAttribute(pos, i).applyMatrix4(m));
  }
  // A box around shapes, measured in a turned frame (q) starting at origin.
  localBox(objs, q, origin) {
    const qInv = q.clone().invert(), box = new THREE.Box3(), t = V();
    for (const o of objs) this.forEachWorldVertex(o, v => box.expandByPoint(t.copy(v).sub(origin).applyQuaternion(qInv)));
    return box;
  }
  minAlong(objs, n, origin) {
    let min = Infinity;
    for (const o of objs) this.forEachWorldVertex(o, v => { const d = (v.x - origin.x) * n.x + (v.y - origin.y) * n.y + (v.z - origin.z) * n.z; if (d < min) min = d; });
    return min === Infinity ? 0 : min;
  }
  faceNormal(hit) {
    return hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
  }

  // =====================================================================
  // Workplane tool: build on any side of a shape
  // =====================================================================
  wpNormal() { return V(0, 1, 0).applyQuaternion(this.wp.q); }
  wpPlane() { return new THREE.Plane().setFromNormalAndCoplanarPoint(this.wpNormal(), this.wp.origin); }
  hitSurface(e) {
    const ray = this.vp.rayFrom(e.clientX, e.clientY);
    const hit = ray.intersectObjects([...this.meshes.values()].filter(m => m.visible), false)[0];
    if (!hit || !hit.face) return null;
    const n = this.faceNormal(hit);
    // Keep the workplane's "right" pointing the same way as the plate's, when it can.
    let x = V(1, 0, 0).applyQuaternion(this.wp.q);
    x.addScaledVector(n, -x.dot(n));
    if (x.lengthSq() < 1e-4) { x = V(0, 0, 1); x.addScaledVector(n, -x.dot(n)); }
    x.normalize();
    const z = x.clone().cross(n);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, n, z));
    return { point: hit.point.clone(), q };
  }
  pickWorkplane(e) {
    const s = this.hitSurface(e);
    if (s) {
      this.setWorkplane(s.point, s.q, true);
      this.ui.toast('New workplane! New shapes and moves now follow this surface. Press W, then click empty space, to go back.');
    } else {
      this.setWorkplane(V(), new THREE.Quaternion(), false);
      this.ui.toast('The workplane is back on the build plate.');
    }
    this.setMode('normal');
  }
  setWorkplane(origin, q, custom) {
    this.wp = { origin: origin.clone(), q: q.clone(), custom };
    this.vp.setWorkplane(origin, q, custom);
    this.refreshGizmo();
  }
  updateWpPreview(e) {
    const s = this.hitSurface(e);
    if (!s) { this.hideWpPreview(); this.vp.canvas.style.cursor = 'crosshair'; return; }
    if (!this.wpPreview) {
      const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
      this.wpPreview = new THREE.Mesh(geo, overlayMat(0xff8a1f, 0.45));
      this.wpPreview.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), lineMat(0xff6a00)));
      this.wpPreview.renderOrder = 10;
      this.vp.overlay.add(this.wpPreview);
    }
    this.wpPreview.position.copy(s.point);
    this.wpPreview.quaternion.copy(s.q);
    this.wpPreview.scale.setScalar(this.vp.pixelSize(s.point) * 70);
    this.vp.canvas.style.cursor = 'crosshair';
    this.vp.requestRender();
  }
  hideWpPreview() {
    if (!this.wpPreview) return;
    this.vp.overlay.remove(this.wpPreview);
    this.wpPreview.geometry.dispose();
    this.wpPreview = null;
    this.vp.requestRender();
  }

  // =====================================================================
  // Ruler tool: measure how far shapes are from a starting point
  // =====================================================================
  placeRuler(e) {
    const ray = this.vp.rayFrom(e.clientX, e.clientY);
    const list = [...this.meshes.values()].filter(m => m.visible);
    const hit = ray.intersectObjects(list, false)[0];
    let p = hit && hit.face && this.faceNormal(hit).dot(this.wpNormal()) > 0.7 ? hit.point : ray.ray.intersectPlane(this.wpPlane(), V());
    if (!p) { this.ui.toast('Click on the build plate or on top of a shape to place the ruler.'); return; }
    p = this.placeOnWorkplane(p, 0);
    this.ruler = { origin: p, q: this.wp.q.clone() };
    this.rebuildRuler();
    this.setMode('normal');
    this.ui.onRuler?.(true);
    this.ui.toast('Ruler placed. Select a shape to see how far away it is. Type in a number to move it.');
  }
  removeRuler() {
    this.ruler = null;
    this.rebuildRuler();
    this.ui.onRuler?.(false);
    this.refreshGizmo();
  }
  toggleRuler() {
    if (this.ruler) { this.removeRuler(); this.ui.toast('Ruler removed.'); }
    else this.toggleMode('ruler');
  }
  rebuildRuler() {
    const g = this.rulerGroup;
    g.traverse(o => { if (o !== g) { o.geometry?.dispose(); o.material?.dispose(); } });
    g.clear();
    if (this.ruler) {
      const major = state.units === 'in' ? 25.4 : 10;
      const len = major * (state.units === 'in' ? 4 : 10);
      const pts = [0, 0, 0, len, 0, 0, 0, 0, 0, 0, 0, -len];
      for (let t = major; t <= len + 1e-6; t += major) {
        const k = Math.round(t / major) % 5 === 0 ? 4 : 2;
        pts.push(t, 0, 0, t, 0, k, -k, 0, -t, 0, 0, -t);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const lines = new THREE.LineSegments(geo, lineMat(0x1565c0));
      lines.renderOrder = 8;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(1.2, 16, 12), overlayMat(0x1565c0));
      g.add(lines, dot);
      g.position.copy(this.ruler.origin);
      g.quaternion.copy(this.ruler.q);
    }
    this.refreshGizmo();
  }
  // The measuring lines from the ruler to the selected shapes.
  buildRulerReadout() {
    const g = this.readout;
    g.traverse(o => { if (o !== g) { o.geometry?.dispose(); o.material?.dispose(); } });
    g.clear();
    this.rulerInfo = null;
    const objs = M.selectedObjects().filter(o => !o.hidden);
    if (!this.ruler || !objs.length) return;
    const lb = this.localBox(objs, this.ruler.q, this.ruler.origin);
    const xEdge = lb.min.x >= 0 ? lb.min.x : lb.max.x <= 0 ? lb.max.x : lb.min.x;
    const zEdge = lb.max.z <= 0 ? lb.max.z : lb.min.z >= 0 ? lb.min.z : lb.max.z;
    const cz = (lb.min.z + lb.max.z) / 2, cx = (lb.min.x + lb.max.x) / 2;
    const pts = [0, 0, cz, xEdge, 0, cz, cx, 0, 0, cx, 0, zEdge];
    if (Math.abs(lb.min.y) > 0.01) pts.push(lb.max.x, 0, lb.max.z, lb.max.x, lb.min.y, lb.max.z);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const lines = new THREE.LineSegments(geo, new THREE.LineDashedMaterial({ color: 0x1565c0, dashSize: 2, gapSize: 1.5, depthTest: false, transparent: true }));
    lines.computeLineDistances();
    lines.renderOrder = 8;
    g.add(lines);
    g.position.copy(this.ruler.origin);
    g.quaternion.copy(this.ruler.q);
    this.rulerInfo = {
      x: { value: xEdge, at: V(xEdge / 2, 0, cz), dir: V(1, 0, 0) },
      y: { value: -zEdge, at: V(cx, 0, zEdge / 2), dir: V(0, 0, -1) },
      z: { value: lb.min.y, at: V(lb.max.x, lb.min.y / 2, lb.max.z), dir: V(0, 1, 0), hide: Math.abs(lb.min.y) <= 0.01 },
    };
    this.vp.requestRender();
  }
  setupRulerLabels() {
    this.rulerEls = {};
    for (const key of ['x', 'y', 'z']) {
      const wrap = document.createElement('div');
      wrap.className = 'dim ruler-dim';
      wrap.hidden = true;
      const input = document.createElement('input');
      input.inputMode = 'decimal';
      input.setAttribute('aria-label', { x: 'Distance across from the ruler', y: 'Distance back from the ruler', z: 'Height above the ruler' }[key]);
      input.addEventListener('pointerdown', ev => ev.stopPropagation());
      input.addEventListener('keydown', ev => {
        ev.stopPropagation();
        if (ev.key === 'Enter') { this.typeRuler(key, input.value); input.blur(); }
        if (ev.key === 'Escape') input.blur();
      });
      input.addEventListener('change', () => this.typeRuler(key, input.value));
      wrap.appendChild(input);
      this.ui.dimLayer.appendChild(wrap);
      this.rulerEls[key] = { wrap, input };
    }
    const close = document.createElement('button');
    close.className = 'ruler-close';
    close.textContent = '✕';
    close.title = 'Remove the ruler';
    close.hidden = true;
    close.addEventListener('pointerdown', ev => ev.stopPropagation());
    close.addEventListener('click', () => this.removeRuler());
    this.ui.dimLayer.appendChild(close);
    this.rulerClose = close;
  }
  placeRulerLabels() {
    const r = this.disabled ? null : this.ruler;
    if (!r) { this.rulerClose.hidden = true; Object.values(this.rulerEls).forEach(el => { el.wrap.hidden = true; }); return; }
    const o = this.vp.toScreen(r.origin);
    this.rulerClose.hidden = o.behind;
    this.rulerClose.style.left = o.x - 22 + 'px';
    this.rulerClose.style.top = o.y + 14 + 'px';
    const info = this.rulerInfo;
    for (const [key, el] of Object.entries(this.rulerEls)) {
      const it = info?.[key];
      if (!it || it.hide || (this.drag && this.drag.type !== 'resize')) { el.wrap.hidden = true; continue; }
      const s = this.vp.toScreen(it.at.clone().applyQuaternion(r.q).add(r.origin));
      el.wrap.hidden = s.behind;
      el.wrap.style.left = s.x + 'px';
      el.wrap.style.top = s.y + 'px';
      if (document.activeElement !== el.input) el.input.value = M.fmt(it.value);
    }
  }
  typeRuler(key, text) {
    const it = this.rulerInfo?.[key];
    if (!it) return;
    const n = parseFloat(String(text).replace(',', '.'));
    if (!isFinite(n)) { this.ui.toast('Please type a number.'); return; }
    const sel = M.selectedObjects();
    if (!this.requireUnlocked(sel, 'move')) return;
    const delta = M.fromDisplay(n) - it.value;
    const move = it.dir.clone().multiplyScalar(delta).applyQuaternion(this.ruler.q);
    for (const o of sel) o.pos = V(...o.pos).add(move).toArray();
    this.syncMeshes();
    M.commit();
  }
}
