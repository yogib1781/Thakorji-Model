// Turns the chat helper's recipe into shapes that look right:
// - "mirror" parts get a twin on the other side (legs, wings, eyes),
// - loose parts are pulled in until everything touches,
// - round and bendy parts of the same color melt together like clay into one smooth shape.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import * as M from './model.js';
import { SHAPES, getShapeGeometry, defaultParams, fontReady } from './shapes.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const tmp = V(), tmp2 = V();

// ---------- how far is a point from a part? (negative = inside) ----------
function ellipsoid(p, r) {
  const a = p.x / r.x, b = p.y / r.y, c = p.z / r.z;
  const k0 = Math.hypot(a, b, c), k1 = Math.hypot(a / r.x, b / r.y, c / r.z);
  return k1 < 1e-9 ? -Math.min(r.x, r.y, r.z) : k0 * (k0 - 1) / k1;
}
function boxDist(p, r) {
  const x = Math.abs(p.x) - r.x, y = Math.abs(p.y) - r.y, z = Math.abs(p.z) - r.z;
  return Math.hypot(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) + Math.min(Math.max(x, y, z), 0);
}
function curveDist(p, pts, rad) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / (dx * dx + dy * dy + dz * dz || 1)));
    const d = Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t, p.z - a.z - dz * t) - (rad[i] + (rad[i + 1] - rad[i]) * t);
    if (d < best) best = d;
  }
  return best;
}

// A part that knows its own place, its outside points, and how to measure distance to it.
class Piece {
  constructor(part) {
    this.part = part;
    this.move = V();
    if (part.shape === 'curve') {
      const path = new THREE.CatmullRomCurve3(part.points.map(q => V(...q)), false, 'centripetal');
      const n = Math.min(48, (part.points.length - 1) * 5);
      this.pts = []; this.rad = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, s = t * (part.radii.length - 1), k = Math.min(part.radii.length - 2, Math.floor(s));
        this.pts.push(path.getPoint(t));
        this.rad.push(part.radii[k] + (part.radii[k + 1] - part.radii[k]) * (s - k));
      }
      this.thick = this.rad.reduce((a, b) => a + b, 0) / this.rad.length;
    } else {
      this.pos = V(...part.position);
      this.q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...part.rotation.map(THREE.MathUtils.degToRad), 'XYZ'));
      this.inv = this.q.clone().invert();
      this.half = V(...part.size).multiplyScalar(0.5);
      this.thick = Math.min(...part.size) / 2;
    }
    this.outside = this.makeOutside();
    this.bounds = new THREE.Box3().setFromPoints(this.outside);
    const s = this.bounds.getSize(V());
    this.volume = s.x * s.y * s.z;
  }
  dist(p) { // p: where the point is now
    tmp.copy(p).sub(this.move);
    if (this.pts) return curveDist(tmp, this.pts, this.rad);
    tmp.sub(this.pos).applyQuaternion(this.inv);
    return this.part.shape === 'sphere' ? ellipsoid(tmp, this.half) : boxDist(tmp, this.half);
  }
  makeOutside() {
    const out = [], dirs = [];
    for (let i = 0; i < 90; i++) { // evenly spread directions
      const y = 1 - 2 * (i + 0.5) / 90, r = Math.sqrt(1 - y * y), a = i * 2.39996;
      dirs.push(V(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    if (this.pts) this.pts.forEach((c, i) => { for (let k = i % 3; k < 90; k += 3) out.push(c.clone().addScaledVector(dirs[k], this.rad[i])); });
    else if (this.part.shape === 'sphere') for (const d of dirs) out.push(d.clone().multiply(this.half).applyQuaternion(this.q).add(this.pos));
    else {
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (const s of [-1, 1]) {
        for (const c of [[s, a / 2, b / 2], [a / 2, s, b / 2], [a / 2, b / 2, s]]) out.push(V(...c).multiply(this.half).applyQuaternion(this.q).add(this.pos));
      }
    }
    return out;
  }
  // nearest gap from my outside to the other piece: { gap, at }
  gapTo(other) {
    let gap = Infinity, at = null;
    for (const p of this.outside) {
      const d = other.dist(tmp2.copy(p).add(this.move));
      if (d < gap) { gap = d; at = p; }
    }
    return { gap, at: at.clone().add(this.move) };
  }
}

// A whole finished shape (from a photo) that other pieces get attached to. It never moves.
class SolidPiece extends Piece {
  constructor({ positions, index }) {
    super({ shape: 'box', size: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(index.slice(), 1)); // the finder sorts this list, so give it a copy
    this.geo = geo;
    this.finder = new MeshBVH(geo);
    this.near = {};
    this.bounds = new THREE.Box3().setFromArray(positions);
    const s = this.bounds.getSize(V());
    this.thick = Math.min(s.x, s.y, s.z) / 2;
    this.volume = 1e12; // always the main body
    this.outside = [];
    const skip = Math.max(1, Math.floor(positions.length / 3 / 500));
    for (let i = 0; i < positions.length / 3; i += skip) this.outside.push(V().fromArray(positions, i * 3));
  }
  nearest(p) { return this.finder.closestPointToPoint(p, this.near); }
  dist(p) {
    const n = this.nearest(p), { index, attributes: { position } } = this.geo;
    const [a, b, c] = [0, 1, 2].map(k => V().fromBufferAttribute(position, index.getX(n.faceIndex * 3 + k)));
    const out = b.sub(a).cross(c.sub(a)).dot(tmp.copy(p).sub(a)); // which side of the skin are we on?
    return out < 0 ? -n.distance : n.distance;
  }
  // A piece hidden completely inside can't be seen: bring its middle out to the skin.
  showHidden(piece) {
    if (piece.outside.some(p => this.dist(p) > 0.2)) return;
    const c = piece.bounds.getCenter(V());
    piece.move.add(this.nearest(c).point.clone().sub(c));
  }
}

function boxGap(a, b) {
  let sum = 0;
  for (const k of ['x', 'y', 'z']) {
    const d = Math.max(a.bounds.min[k] + a.move[k] - b.bounds.max[k] - b.move[k], b.bounds.min[k] + b.move[k] - a.bounds.max[k] - a.move[k], 0);
    sum += d * d;
  }
  return Math.sqrt(sum);
}

// Pull loose parts in until the whole model is one piece. Returns how many had to move.
function joinUp(pieces) {
  const solid = pieces.filter(p => !p.part.hole);
  let moved = 0;
  for (let round = 0; round < solid.length; round++) {
    // which parts already hang together?
    const team = solid.map((_, i) => i);
    const boss = i => (team[i] === i ? i : (team[i] = boss(team[i])));
    const gaps = [];
    for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
      // boxes far apart can't touch: no need to measure closely
      const A = solid[i], B = solid[j], apart = boxGap(A, B);
      const g = apart > 0.5 ? apart : Math.min(A.gapTo(B).gap, B.gapTo(A).gap);
      if (g <= -0.05) team[boss(i)] = boss(j);
      else gaps.push({ i, j, g });
    }
    const size = new Map();
    solid.forEach((p, i) => size.set(boss(i), (size.get(boss(i)) || 0) + p.volume));
    if (size.size <= 1) break;
    const main = [...size].sort((a, b) => b[1] - a[1])[0][0];
    // the loose team closest to the main body moves in
    const next = gaps.filter(x => (boss(x.i) === main) !== (boss(x.j) === main)).sort((a, b) => a.g - b.g)[0];
    if (!next) break;
    const [looseI, bodyI] = boss(next.i) === main ? [next.j, next.i] : [next.i, next.j];
    const loose = solid[looseI], body = solid[bodyI], crew = solid.filter((_, i) => boss(i) === boss(looseI));
    const push = V();
    for (let step = 0; step < 12; step++) {
      const { gap, at } = loose.gapTo(body);
      const sink = Math.min(loose.thick, body.thick) * 0.35;
      if (gap <= -sink * 0.5) break;
      const e = 0.05, d0 = body.dist(at); // which way is "away from the body"?
      push.set(body.dist(at.clone().add(V(e, 0, 0))) - d0, body.dist(at.clone().add(V(0, e, 0))) - d0, body.dist(at.clone().add(V(0, 0, e))) - d0);
      if (push.lengthSq() < 1e-12) break;
      push.normalize().multiplyScalar(-(gap + sink));
      for (const c of crew) c.move.add(push);
    }
    moved++;
  }
  return moved;
}

// ---------- melting: blend pieces and wrap a smooth skin around them ("surface nets") ----------
function melt(pieces) {
  const box = new THREE.Box3();
  for (const p of pieces) box.union(p.bounds.clone().translate(p.move));
  const span = box.getSize(V());
  const cell = Math.max(Math.max(span.x, span.y, span.z) / 100, 0.35);
  box.expandByScalar(cell * 3);
  const n = box.getSize(V()).divideScalar(cell).ceil().addScalar(1);
  const [nx, ny, nz] = n.toArray(), o = box.min;
  const field = new Float32Array(nx * ny * nz).fill(1e3);
  const at = V();
  for (const p of [...pieces].sort((a, b) => b.thick - a.thick)) {
    const k = THREE.MathUtils.clamp(p.thick * 0.6, cell, 8); // how softly it melts in
    const b = p.bounds.clone().translate(p.move).expandByScalar(k + cell * 2);
    const lo = [0, 1, 2].map(i => Math.max(0, Math.floor((b.min.getComponent(i) - o.getComponent(i)) / cell)));
    const hi = [0, 1, 2].map(i => Math.min([nx, ny, nz][i] - 1, Math.ceil((b.max.getComponent(i) - o.getComponent(i)) / cell)));
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) {
      const i = x + nx * (y + ny * z);
      const d = p.dist(at.set(o.x + x * cell, o.y + y * cell, o.z + z * cell)), f = field[i];
      const h = Math.max(k - Math.abs(d - f), 0) / k;
      field[i] = Math.min(d, f) - h * h * k * 0.25;
    }
  }
  return skin(field, [nx, ny, nz], cell, o);
}

// Wrap a smooth skin around every spot of a 3D grid where the number is below zero ("surface nets").
export function skin(field, [nx, ny, nz], cell, o) {
  const pos = [], idx = [], vert = new Int32Array(nx * ny * nz).fill(-1);
  const step = [1, nx, nx * ny];
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    const i = x + nx * (y + ny * z);
    let sx = 0, sy = 0, sz = 0, hits = 0;
    const edge = (ax, ay, az, axis) => {
      const a = field[i + ax + ay * nx + az * nx * ny], b = field[i + ax + ay * nx + az * nx * ny + step[axis]];
      if ((a < 0) === (b < 0)) return;
      const t = a / (a - b);
      sx += ax + (axis === 0 ? t : 0); sy += ay + (axis === 1 ? t : 0); sz += az + (axis === 2 ? t : 0); hits++;
    };
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) { edge(0, a, b, 0); edge(a, 0, b, 1); edge(a, b, 0, 2); }
    if (!hits) continue;
    vert[i] = pos.length / 3;
    pos.push(o.x + (x + sx / hits) * cell, o.y + (y + sy / hits) * cell, o.z + (z + sz / hits) * cell);
  }
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
    const i = x + nx * (y + ny * z), inside = field[i] < 0;
    for (let axis = 0; axis < 3; axis++) {
      if (inside === (field[i + step[axis]] < 0)) continue;
      const u = step[(axis + 1) % 3], v = step[(axis + 2) % 3];
      const a = vert[i - u - v], b = vert[i - v], c = vert[i], d = vert[i - u];
      if (inside) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c);
    }
  }
  return { positions: new Float32Array(pos), index: new Uint32Array(idx) };
}

const twin = p => ({
  ...p,
  points: p.points?.map(([x, y, z]) => [x, y, -z]),
  position: p.position && [p.position[0], p.position[1], -p.position[2]],
  rotation: p.rotation && [-p.rotation[0], -p.rotation[1], p.rotation[2]],
});

// recipe -> objects for the build plate (standing on the floor, centered)
// onto: a finished shape { positions, index } to attach the parts to. Then nothing is re-centered, and "lift" says
// how far that shape must go up too (when something was added under it).
export function recipeToObjects(recipe, onto = null) {
  let skipped = 0;
  const parts = [];
  for (const p of recipe.parts) {
    if (p.shape === 'text' && !fontReady()) { skipped++; continue; }
    parts.push(p);
    if (p.mirror) parts.push(twin(p));
  }
  const pieces = parts.map(p => new Piece(p));
  const body = onto && new SolidPiece(onto);
  if (body) for (const p of pieces) if (!p.part.hole) body.showHidden(p);
  joinUp(body ? [body, ...pieces] : pieces);
  const all = body ? body.bounds.clone() : new THREE.Box3();
  for (const p of pieces) if (!p.part.hole) all.union(p.bounds.clone().translate(p.move));
  if (!all.isEmpty()) {
    const c = body ? V() : all.getCenter(V());
    for (const p of pieces) p.move.add(V(-c.x, -all.min.y, -c.z));
  }

  const objs = [], clay = new Map();
  for (const p of pieces) {
    const { part } = p;
    if (part.shape === 'curve' || (part.shape === 'sphere' && recipe.smooth && !part.hole)) {
      const key = (part.hole ? 'hole' : '') + (part.color || SHAPES.sphere.color).toLowerCase();
      if (!clay.has(key)) clay.set(key, []);
      clay.get(key).push(p);
      continue;
    }
    const params = defaultParams(part.shape);
    if (part.shape === 'text') params.text = (part.text || 'HI').trim() || 'HI';
    let geo;
    try { geo = getShapeGeometry(part.shape, params); } catch { skipped++; continue; }
    if (!geo.boundingBox) geo.computeBoundingBox();
    const base = geo.boundingBox.getSize(V());
    objs.push({
      id: M.newId(), type: part.shape, name: SHAPES[part.shape].label, color: part.color || SHAPES[part.shape].color, hole: part.hole,
      pos: p.pos.clone().add(p.move).toArray(), quat: p.q.toArray(),
      scale: [part.size[0] / (base.x || 1), part.size[1] / (base.y || 1), part.size[2] / (base.z || 1)], params, locked: false, hidden: false,
    });
  }
  for (const group of clay.values()) {
    const data = melt(group);
    if (!data.index.length) { skipped++; continue; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(data.index, 1));
    geo.computeBoundingBox();
    const c = geo.boundingBox.getCenter(V());
    geo.translate(-c.x, -c.y, -c.z); // shapes turn around their own middle
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    const { part } = group[0];
    objs.push({
      id: M.newId(), type: 'mesh', name: recipe.name || 'Smooth shape', color: part.color || SHAPES.sphere.color, hole: !!part.hole,
      pos: c.toArray(), quat: [0, 0, 0, 1], scale: [1, 1, 1], params: { meshId: 'm' + M.newId() }, locked: false, hidden: false,
      previewGeometry: geo, meshData: data, // kept only until it's added
    });
  }
  return { objs, skipped, lift: all.isEmpty() ? 0 : -all.min.y };
}
