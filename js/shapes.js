// The "recipe book" for every basic shape.
// Each recipe builds a 3D shape centered on its own middle point, in millimeters.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { decodePaths, area, inside } from './imagetrace.js';
import { getMesh } from './meshstore.js';

const FONT_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/fonts/helvetiker_bold.typeface.json';
let font = null;
let fontPromise = null;

export function loadFont() {
  if (!fontPromise) {
    fontPromise = new FontLoader().loadAsync(FONT_URL).then(f => (font = f)).catch(err => {
      fontPromise = null; // allow another try later
      throw err;
    });
  }
  return fontPromise;
}
export const fontReady = () => !!font;

// ---- helpers ----
function finish(g) {
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (g.attributes.uv1) g.deleteAttribute('uv1');
  if (!g.attributes.normal) g.computeVertexNormals();
  g.computeBoundingBox();
  const c = new THREE.Vector3();
  g.boundingBox.getCenter(c);
  g.translate(-c.x, -c.y, -c.z);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

// Scale a flat shape so its footprint is exactly w (x) by d (z).
function fitFootprint(g, w, d) {
  g.computeBoundingBox();
  const s = new THREE.Vector3();
  g.boundingBox.getSize(s);
  g.scale(w / s.x, 1, d / s.z);
  return g;
}

// Lay a 2D outline flat on the build plate and pull it upward by `height`.
function flatExtrude(shape, height, curveSegments = 12) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments });
  g.rotateX(-Math.PI / 2); // outline lies flat, thickness points up
  return g;
}

function starShape(points, inner) {
  const s = new THREE.Shape();
  const R = 10, r = R * inner;
  for (let i = 0; i < points * 2; i++) {
    const rad = i % 2 === 0 ? R : r;
    const a = Math.PI / 2 + (i * Math.PI) / points;
    const x = Math.cos(a) * rad, y = Math.sin(a) * rad;
    i === 0 ? s.moveTo(x, y) : s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

function heartShape() {
  // A classic heart made of smooth curves (point at the bottom).
  const s = new THREE.Shape();
  s.moveTo(0, -9);
  s.bezierCurveTo(-3, -6, -10, -1.5, -10, 3.5);
  s.bezierCurveTo(-10, 7.5, -7, 10, -4.8, 10);
  s.bezierCurveTo(-2.5, 10, -0.8, 8.6, 0, 6.8);
  s.bezierCurveTo(0.8, 8.6, 2.5, 10, 4.8, 10);
  s.bezierCurveTo(7, 10, 10, 7.5, 10, 3.5);
  s.bezierCurveTo(10, -1.5, 3, -6, 0, -9);
  return s;
}

// A traced picture: outlines (in mm) with holes, pulled up 10 mm.
function raisedFromPaths(str) {
  const loops = decodePaths(str);
  const outers = loops.filter(l => area(l) > 0), holes = loops.filter(l => area(l) < 0);
  if (!outers.length) return new THREE.BoxGeometry(20, 10, 20);
  const shapes = outers.map(l => ({ loop: l, a: area(l), shape: new THREE.Shape(l.map(([x, y]) => new THREE.Vector2(x, y))) }));
  for (const h of holes) {
    // the hole belongs to the smallest outline around it
    let best = null;
    for (const s of shapes) if (s.a > -area(h) && inside(s.loop, h[0]) && (!best || s.a < best.a)) best = s;
    if (best) best.shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  }
  return flatExtrude(shapes.map(s => s.shape), 10, 1);
}

// A shape made by the AI from a photo (its triangles are kept in the storage box).
function meshFromStore(id) {
  const m = getMesh(id);
  if (!m) return new THREE.BoxGeometry(20, 20, 20); // missing: a stand-in box so nothing breaks
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setIndex(new THREE.BufferAttribute(m.index, 1));
  g.computeVertexNormals();
  return g;
}

// ---- the recipe book ----
// params: each has label, min, max, step, value (the default).
export const SHAPES = {
  box: {
    label: 'Box', color: '#e53935',
    params: {
      radius: { label: 'Corner roundness', min: 0, max: 9.5, step: 0.5, value: 0 },
      steps: { label: 'Roundness smoothness', min: 1, max: 10, step: 1, value: 4 },
    },
    build: p => p.radius > 0
      ? new RoundedBoxGeometry(20, 20, 20, p.steps, p.radius)
      : new THREE.BoxGeometry(20, 20, 20),
  },
  cylinder: {
    label: 'Cylinder', color: '#fb8c00',
    params: { sides: { label: 'Sides', min: 3, max: 64, step: 1, value: 32 } },
    build: p => new THREE.CylinderGeometry(10, 10, 20, p.sides),
  },
  sphere: {
    label: 'Sphere', color: '#1e88e5',
    params: { steps: { label: 'Smoothness', min: 4, max: 48, step: 1, value: 24 } },
    build: p => new THREE.SphereGeometry(10, p.steps * 2, p.steps),
  },
  cone: {
    label: 'Cone', color: '#8e24aa',
    params: {
      top: { label: 'Top radius', min: 0, max: 10, step: 0.5, value: 0 },
      sides: { label: 'Sides', min: 3, max: 64, step: 1, value: 32 },
    },
    build: p => new THREE.CylinderGeometry(p.top, 10, 20, p.sides),
  },
  pyramid: {
    label: 'Pyramid', color: '#fdd835',
    params: { sides: { label: 'Sides', min: 3, max: 10, step: 1, value: 4 } },
    build: p => {
      const g = new THREE.CylinderGeometry(0, 10, 20, p.sides);
      if (p.sides === 4) { g.rotateY(Math.PI / 4); g.scale(Math.SQRT2, 1, Math.SQRT2); }
      return g;
    },
  },
  roof: {
    label: 'Roof', color: '#43a047',
    params: {},
    build: () => {
      const s = new THREE.Shape();
      s.moveTo(-10, -10); s.lineTo(10, -10); s.lineTo(0, 10); s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 20, bevelEnabled: false });
      return g;
    },
  },
  wedge: {
    label: 'Wedge', color: '#00897b',
    params: {},
    build: () => {
      const s = new THREE.Shape();
      s.moveTo(-10, -10); s.lineTo(10, -10); s.lineTo(-10, 10); s.closePath();
      return new THREE.ExtrudeGeometry(s, { depth: 20, bevelEnabled: false });
    },
  },
  tube: {
    label: 'Tube', color: '#f4511e',
    params: {
      wall: { label: 'Wall thickness', min: 0.5, max: 9.5, step: 0.5, value: 2 },
      sides: { label: 'Sides', min: 3, max: 64, step: 1, value: 32 },
    },
    build: p => {
      const s = new THREE.Shape();
      s.absarc(0, 0, 10, 0, Math.PI * 2, false);
      const hole = new THREE.Path();
      hole.absarc(0, 0, 10 - p.wall, 0, Math.PI * 2, true);
      s.holes.push(hole);
      return flatExtrude(s, 20, Math.max(3, Math.round(p.sides / 4)));
    },
  },
  torus: {
    label: 'Torus', color: '#3949ab',
    params: {
      thick: { label: 'Tube thickness', min: 1, max: 9, step: 0.5, value: 3 },
      sides: { label: 'Smoothness', min: 6, max: 64, step: 1, value: 32 },
    },
    build: p => {
      const g = new THREE.TorusGeometry(10 - p.thick / 2, p.thick / 2, Math.max(6, Math.round(p.sides / 2)), p.sides);
      g.rotateX(Math.PI / 2);
      return g;
    },
  },
  star: {
    label: 'Star', color: '#ffb300',
    params: {
      points: { label: 'Points', min: 3, max: 12, step: 1, value: 5 },
      inner: { label: 'Inner size', min: 0.2, max: 0.9, step: 0.05, value: 0.5 },
    },
    build: p => fitFootprint(flatExtrude(starShape(p.points, p.inner), 10), 20, 20),
  },
  heart: {
    label: 'Heart', color: '#d81b60',
    params: {},
    build: () => fitFootprint(flatExtrude(heartShape(), 10, 16), 20, 18),
  },
  text: {
    label: 'Text', color: '#c62828',
    params: { text: { label: 'Words', type: 'text', value: 'TEXT' } },
    build: p => {
      if (!font) throw new Error('font-not-ready');
      const words = (p.text || '').trim() || ' ';
      const g = new TextGeometry(words, { font, size: 10, depth: 10, curveSegments: 6, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      return g;
    },
  },
};

// Made from pictures (not in the shapes panel).
SHAPES.raised = { label: 'Picture shape', color: '#3949ab', params: {}, build: p => raisedFromPaths(p.paths) };
SHAPES.mesh = { label: 'Photo shape', color: '#8e24aa', params: {}, build: p => meshFromStore(p.meshId) };

export const SHAPE_ORDER = ['box', 'cylinder', 'sphere', 'cone', 'pyramid', 'roof', 'wedge', 'tube', 'torus', 'star', 'heart', 'text'];

export function defaultParams(type) {
  const out = {};
  for (const [k, d] of Object.entries(SHAPES[type].params)) out[k] = d.value;
  return out;
}

// Shapes are cached: the same recipe with the same settings is only cooked once.
const cache = new Map();
export function getShapeGeometry(type, params) {
  const key = type + JSON.stringify(params);
  let g = cache.get(key);
  if (!g) {
    g = finish(SHAPES[type].build(params));
    // A photo shape that hasn't arrived yet shows a stand-in box: don't keep that box.
    if (!(type === 'mesh' && !getMesh(params.meshId))) cache.set(key, g);
  }
  return g;
}

// Small pictures of each shape for the shapes panel.
export function makeThumbnails(size = 112) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(size, size, false);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x667788, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(30, 50, 40);
  scene.add(sun);
  const cam = new THREE.PerspectiveCamera(30, 1, 1, 500);
  const out = {};
  for (const type of SHAPE_ORDER) {
    let geom;
    if (type === 'text' && !font) {
      geom = new THREE.BoxGeometry(20, 6, 8); // placeholder until the letters load
    } else {
      geom = getShapeGeometry(type, defaultParams(type));
    }
    const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: SHAPES[type].color, roughness: 0.55 }));
    scene.add(mesh);
    geom.computeBoundingSphere();
    const r = geom.boundingSphere.radius;
    cam.position.set(r * 2.4, r * 2.0, r * 3.0);
    cam.lookAt(0, 0, 0);
    renderer.render(scene, cam);
    out[type] = renderer.domElement.toDataURL('image/png');
    scene.remove(mesh);
    mesh.material.dispose();
  }
  renderer.dispose();
  renderer.forceContextLoss();
  return out;
}
