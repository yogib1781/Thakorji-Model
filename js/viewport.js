// The 3D build area: camera, lights, the grid "build plate", view cube, and drawing.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const PLATE = 200; // build plate size in mm

const THEMES = {
  light: { bg: 0xf4f6f9, plate: 0xdbe6f3, minor: 0xb8c9de, major: 0x7f9cc0, edge: 0x4f6f99, cube: '#ffffff', cubeText: '#33414f', cubeEdge: '#9aa8b8' },
  dark: { bg: 0x1b1e23, plate: 0x262c35, minor: 0x343c48, major: 0x4f5b6b, edge: 0x6f7d90, cube: '#2f343c', cubeText: '#e8eaed', cubeEdge: '#5b6470' },
  custom: { plate: 0xffd2a6, minor: 0xffb26b, major: 0xff8a1f, edge: 0xe06000 },
  saffron: { bg: 0xfff6ea, plate: 0xffe9cc, minor: 0xf6c992, major: 0xe8862a, edge: 0xb3261e, cube: '#fffdf8', cubeText: '#8e1b12', cubeEdge: '#f28c28' },
};

export class Viewport {
  constructor(container, cubeCanvas) {
    this.container = container;
    this.theme = 'light';
    this.units = 'mm';
    this.wpPos = new THREE.Vector3();
    this.wpQuat = new THREE.Quaternion();
    this.wpCustom = false;
    this.beforeRender = [];

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.domElement.className = 'main';
    r.domElement.tabIndex = 0;
    container.prepend(r.domElement);
    this.canvas = r.domElement;

    this.scene = new THREE.Scene();
    this.objectsRoot = new THREE.Group();
    this.overlay = new THREE.Group(); // handles drawn on top of shapes
    this.scene.add(this.objectsRoot, this.overlay);

    this.persp = new THREE.PerspectiveCamera(40, 1, 1, 6000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -6000, 6000);
    this.camera = this.persp;
    this.homePos = new THREE.Vector3(-150, 190, 260);
    this.persp.position.copy(this.homePos);
    this.scene.add(this.persp, this.ortho);

    // Light: soft light from everywhere, plus a "headlamp" that follows the camera.
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6);
    this.scene.add(this.hemi);
    this.headlamp = new THREE.DirectionalLight(0xffffff, 1.7);
    this.headlamp.position.set(-0.4, 0.8, 0.6);
    this.persp.add(this.headlamp);
    this.headlampO = this.headlamp.clone();
    this.ortho.add(this.headlampO);

    // Tinkercad-style mouse: right = spin, shift+right or middle = slide, wheel = zoom.
    const c = (this.controls = new OrbitControls(this.camera, this.canvas));
    c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    c.zoomToCursor = true;
    c.screenSpacePanning = true;
    c.minDistance = 5;
    c.maxDistance = 3000;
    c.maxPolarAngle = Math.PI - 0.001;
    c.addEventListener('change', () => this.requestRender());
    this.canvas.addEventListener('contextmenu', e => e.preventDefault());

    this.buildPlate();
    this.setupViewCube(cubeCanvas);

    this.raycaster = new THREE.Raycaster();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  // ---------- build plate ----------
  buildPlate() {
    if (this.plate) { this.scene.remove(this.plate); this.plate.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); }
    const t = this.wpCustom ? { ...THEMES[this.theme], ...THEMES.custom } : THEMES[this.theme];
    const g = (this.plate = new THREE.Group());
    g.position.copy(this.wpPos);
    g.quaternion.copy(this.wpQuat);
    const half = PLATE / 2;
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(PLATE, PLATE).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: t.plate, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    base.position.y = -0.02;
    base.renderOrder = -2;
    g.add(base);

    const minorStep = this.units === 'in' ? 25.4 / 8 : 1;
    const majorStep = this.units === 'in' ? 25.4 : 10;
    const minor = [], major = [];
    const addLines = (step, arr, skipEvery) => {
      const n = Math.floor(half / step);
      for (let i = -n; i <= n; i++) {
        if (skipEvery && Math.abs(Math.round((i * step) / skipEvery) * skipEvery - i * step) < 1e-6) continue;
        const v = i * step;
        arr.push(v, 0, -half, v, 0, half, -half, 0, v, half, 0, v);
      }
    };
    addLines(minorStep, minor, majorStep);
    addLines(majorStep, major, 0);
    const lines = (arr, color, opacity) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const m = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
      m.renderOrder = -1;
      return m;
    };
    g.add(lines(minor, t.minor, 0.7), lines(major, t.major, 0.9));
    const e = [-half, 0, -half, half, 0, -half, half, 0, -half, half, 0, half, half, 0, half, -half, 0, half, -half, 0, half, -half, 0, -half];
    g.add(lines(e, t.edge, 1));
    this.scene.add(g);
    this.requestRender();
  }

  setTheme(name) {
    this.theme = THEMES[name] ? name : 'light';
    this.scene.background = new THREE.Color(THEMES[this.theme].bg);
    this.buildPlate();
    this.paintCube();
    this.requestRender();
  }
  setUnits(units) { this.units = units; this.buildPlate(); }
  // Move the grid to a new workplane (orange) or back to the build plate.
  setWorkplane(pos, quat, custom) {
    this.wpPos.copy(pos);
    this.wpQuat.copy(quat);
    this.wpCustom = custom;
    this.buildPlate();
  }

  // ---------- view cube ----------
  setupViewCube(canvas) {
    this.cubeRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.cubeRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.cubeScene = new THREE.Scene();
    this.cubeCam = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 20);
    this.cubeScene.add(new THREE.AmbientLight(0xffffff, 2.2));
    const d = new THREE.DirectionalLight(0xffffff, 1.2); d.position.set(1, 2, 3);
    this.cubeCam.add(d); this.cubeScene.add(this.cubeCam);
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), []);
    this.cubeScene.add(this.cube);
    this.paintCube();

    const ray = new THREE.Raycaster();
    canvas.addEventListener('pointerdown', e => {
      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, this.cubeCam);
      const hit = ray.intersectObject(this.cube)[0];
      if (!hit) return;
      // Clicking near an edge or corner looks from that edge or corner.
      const p = hit.point.clone();
      const dir = new THREE.Vector3(
        Math.abs(p.x) > 0.55 ? Math.sign(p.x) : 0,
        Math.abs(p.y) > 0.55 ? Math.sign(p.y) : 0,
        Math.abs(p.z) > 0.55 ? Math.sign(p.z) : 0);
      this.lookFrom(dir.lengthSq() ? dir : hit.face.normal);
    });
  }
  paintCube() {
    if (!this.cube) return;
    const t = THEMES[this.theme];
    const labels = ['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK'];
    this.cube.material.forEach?.(m => { m.map?.dispose(); m.dispose(); });
    this.cube.material = labels.map(text => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const x = cv.getContext('2d');
      x.fillStyle = t.cube; x.fillRect(0, 0, 128, 128);
      x.strokeStyle = t.cubeEdge; x.lineWidth = 6; x.strokeRect(3, 3, 122, 122);
      x.fillStyle = t.cubeText; x.font = 'bold 24px system-ui, sans-serif';
      x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 64, 66);
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      return new THREE.MeshLambertMaterial({ map: tex });
    });
    this.requestRender();
  }

  // ---------- camera moves ----------
  lookFrom(dir) {
    const target = this.controls.target.clone();
    const dist = this.camera.position.distanceTo(target);
    const d = dir.clone().normalize();
    if (Math.abs(d.y) > 0.999) d.z += 0.0015; // straight up/down needs a tiny nudge
    this.animateTo(target.clone().addScaledVector(d.normalize(), dist), target);
  }
  home() {
    this.animateTo(this.homePos.clone(), new THREE.Vector3(0, 0, 0), 1);
  }
  fitBox(box) {
    if (box.isEmpty()) box = new THREE.Box3(new THREE.Vector3(-PLATE / 2, 0, -PLATE / 2), new THREE.Vector3(PLATE / 2, 10, PLATE / 2));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    // If a panel covers the bottom of the view (phones), fit into the part you can still see.
    const h = Math.max(1, this.container.clientHeight);
    const seen = Math.max(0.3, (h - (this.cover || 0)) / h);
    const dist = Math.max(sphere.radius, 5) / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2)) * 1.6 / seen;
    this.animateTo(sphere.center.clone().addScaledVector(dir, dist), sphere.center.clone(), 1);
  }
  zoomBy(f) {
    if (this.camera.isOrthographicCamera) {
      this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom / f, 0.05, 50);
      this.camera.updateProjectionMatrix();
      this.requestRender();
    } else {
      const t = this.controls.target;
      const p = this.camera.position.clone().sub(t).multiplyScalar(f).add(t);
      this.animateTo(p, t.clone());
    }
  }
  animateTo(pos, target, orthoZoom) {
    const fromP = this.camera.position.clone(), fromT = this.controls.target.clone();
    const fromZ = this.camera.zoom;
    const start = performance.now(), dur = 320;
    cancelAnimationFrame(this.anim);
    const step = now => {
      const k = Math.min(1, (now - start) / dur);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.camera.position.lerpVectors(fromP, pos, e);
      this.controls.target.lerpVectors(fromT, target, e);
      if (this.camera.isOrthographicCamera && orthoZoom) {
        this.camera.zoom = THREE.MathUtils.lerp(fromZ, orthoZoom, e);
        this.camera.updateProjectionMatrix();
      }
      this.controls.update();
      this.requestRender();
      if (k < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }
  setOrtho(on) {
    const from = this.camera, to = on ? this.ortho : this.persp;
    if (from === to) return;
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    to.up.copy(from.up);
    to.zoom = 1;
    this.camera = to;
    this.controls.object = to;
    this.resize();
    this.controls.update();
  }

  // ---------- helpers ----------
  // A panel is covering `px` pixels at the bottom: shift the picture up so its middle is in the part you can see.
  setBottomCover(px) {
    px = Math.max(0, Math.round(px || 0));
    if (px === (this.cover || 0)) return;
    this.cover = px;
    this.resize();
  }
  applyCover(w, h) {
    for (const cam of [this.persp, this.ortho]) {
      if (this.cover > 0) cam.setViewOffset(w, h, 0, this.cover / 2, w, h);
      else cam.clearViewOffset();
    }
  }
  resize() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.applyCover(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
    this.requestRender();
  }
  updateOrthoFrustum() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    // Make the flat view show about the same amount as the depth view at the current distance.
    const dist = this.ortho.position.distanceTo(this.controls?.target ?? new THREE.Vector3());
    const halfH = Math.max(10, dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)));
    const halfW = halfH * (w / h);
    this.ortho.left = -halfW; this.ortho.right = halfW; this.ortho.top = halfH; this.ortho.bottom = -halfH;
    this.ortho.updateProjectionMatrix();
  }
  ndc(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  }
  rayFrom(clientX, clientY) {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    return this.raycaster;
  }
  toScreen(v) {
    const p = v.clone().project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return { x: (p.x + 1) / 2 * rect.width, y: (1 - p.y) / 2 * rect.height, behind: p.z > 1 };
  }
  // How many millimeters one screen pixel covers at a point (used to keep handles a steady size).
  pixelSize(at) {
    const h = this.canvas.clientHeight || 1;
    if (this.camera.isOrthographicCamera) return (this.camera.top - this.camera.bottom) / this.camera.zoom / h;
    const dist = this.camera.position.distanceTo(at);
    return (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))) / h;
  }

  // A small picture of the model for its card on the homepage (null if it can't be taken now).
  picture(box, w = 400, h = 260) {
    const cw = this.canvas.width, ch = this.canvas.height;
    if (box.isEmpty() || cw < 50 || ch < 50) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const cam = new THREE.PerspectiveCamera(30, cw / ch, 1, 6000);
    const cropW = Math.min(cw, ch * w / h), cropH = cropW * h / w; // the middle part that fits a card
    const half = Math.tan(THREE.MathUtils.degToRad(15)) * (cropH / ch);
    const dist = Math.max(sphere.radius, 4) / Math.sin(Math.atan(half)) * 1.08;
    cam.position.copy(sphere.center).addScaledVector(this.homePos.clone().normalize(), dist);
    cam.lookAt(sphere.center);
    cam.updateMatrixWorld();
    const overlayOn = this.overlay.visible;
    this.overlay.visible = false;
    this.renderer.render(this.scene, cam);
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d').drawImage(this.canvas, (cw - cropW) / 2, (ch - cropH) / 2, cropW, cropH, 0, 0, w, h);
    this.overlay.visible = overlayOn;
    this.requestRender();
    return out.toDataURL('image/jpeg', 0.8);
  }

  requestRender() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.camera.isOrthographicCamera) this.updateOrthoFrustum();
      for (const fn of this.beforeRender) fn();
      this.renderer.render(this.scene, this.camera);
      this.renderCube();
    });
  }
  renderCube() {
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.cubeCam.position.copy(dir.multiplyScalar(6));
    this.cubeCam.up.copy(this.camera.up);
    this.cubeCam.lookAt(0, 0, 0);
    const cv = this.cubeRenderer.domElement;
    this.cubeRenderer.setSize(cv.clientWidth || 110, cv.clientHeight || 110, false);
    this.cubeRenderer.render(this.cubeScene, this.cubeCam);
  }
}
