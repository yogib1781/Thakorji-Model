// The slicer. It runs in the background so the app never freezes.
// Steps: cut the design into flat layers -> trace walls -> fill the inside -> add supports
//        -> write the printer instructions (G-code).
// All sizes are millimeters. The slicer's "up" is z. The bed's middle is (0, 0).
// Clipper (version 1) is a well-tested library for growing, shrinking, and combining flat outlines.
import * as ClipperModule from 'https://cdn.jsdelivr.net/npm/clipper-lib@6.4.2/+esm';
const CL = ClipperModule.default || ClipperModule;
const JoinType = { Miter: CL.JoinType.jtMiter, Round: CL.JoinType.jtRound };

const SC = 1000; // outlines are stored in thousandths of a millimeter
export const T = { OUTER: 1, INNER: 2, SOLID: 3, SPARSE: 4, SUPPORT: 5, SKIRT: 6 };

self.onmessage = e => {
  try {
    const r = slice(e.data);
    self.postMessage({ type: 'done', ...r }, [r.segs.buffer, r.segTypes.buffer, r.layerStarts.buffer, r.layerZ.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
const progress = (p, stage) => self.postMessage({ type: 'progress', p, stage });

// ---------- outline math (Clipper does the hard parts) ----------
function area(path) {
  let a = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) a += (path[j].X + path[i].X) * (path[j].Y - path[i].Y);
  return a / 2;
}
// Tiny crumbs (smaller than a speck of dust) are swept away.
const MIN_AREA = 0.004 * SC * SC;
const clean = paths => paths.filter(p => p.length >= 3 && Math.abs(area(p)) > MIN_AREA);
function clip(type, a, b, fill = CL.PolyFillType.pftNonZero) {
  const c = new CL.Clipper();
  c.AddPaths(a, CL.PolyType.ptSubject, true);
  if (b) c.AddPaths(b, CL.PolyType.ptClip, true);
  const sol = new CL.Paths();
  c.Execute(type, sol, fill, fill);
  return clean(sol);
}
const offset = (paths, d, join = JoinType.Miter) => {
  const src = clean(paths);
  if (!src.length) return [];
  const co = new CL.ClipperOffset(2, 0.02 * SC);
  co.AddPaths(src, join, CL.EndType.etClosedPolygon);
  const sol = new CL.Paths();
  co.Execute(sol, d * SC);
  return clean(sol);
};
const union = paths => (paths.length ? clip(CL.ClipType.ctUnion, paths) : []);
const unionEvenOdd = paths => (paths.length ? clip(CL.ClipType.ctUnion, paths, null, CL.PolyFillType.pftEvenOdd) : []);
const diff = (a, b) => (!a.length ? [] : !b.length ? a : clip(CL.ClipType.ctDifference, a, b));
const inter = (a, b) => (!a.length || !b.length ? [] : clip(CL.ClipType.ctIntersection, a, b));
const openUp = (p, r) => offset(offset(p, -r), r); // removes slivers thinner than 2r
const outerOnly = paths => {
  if (!paths.length) return paths;
  let big = paths[0], bigA = 0;
  for (const p of paths) { const a = Math.abs(area(p)); if (a > bigA) { bigA = a; big = p; } }
  const sign = Math.sign(area(big));
  return paths.filter(p => Math.sign(area(p)) === sign);
};
const simplify = paths => clean(CL.Clipper.CleanPolygons(paths, 0.01 * SC));

// ---------- 1. cutting the shape into layers ----------
function cutEdge(ax, ay, az, bx, by, bz, z) {
  // Always measure from the lower point so both triangles sharing an edge get the same answer.
  if (az > bz || (az === bz && (ax > bx || (ax === bx && ay > by)))) {
    let t = ax; ax = bx; bx = t; t = ay; ay = by; by = t; t = az; az = bz; bz = t;
  }
  const k = (z - az) / (bz - az);
  return [ax + k * (bx - ax), ay + k * (by - ay)];
}

function sliceMesh(tri, zs, buckets) {
  const n = tri.length / 9;
  for (let t = 0; t < n; t++) {
    const o = t * 9;
    const z0 = tri[o + 2], z1 = tri[o + 5], z2 = tri[o + 8];
    const zmin = Math.min(z0, z1, z2), zmax = Math.max(z0, z1, z2);
    if (zmax - zmin < 1e-9) continue;
    // first layer at or above zmin (binary search)
    let lo = 0, hi = zs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (zs[m] < zmin) lo = m + 1; else hi = m; }
    for (let li = lo; li < zs.length && zs[li] <= zmax; li++) {
      const z = zs[li];
      let enter = null, exit = null;
      for (let e = 0; e < 3; e++) {
        const a = o + e * 3, b = o + ((e + 1) % 3) * 3;
        const za = tri[a + 2], zb = tri[b + 2];
        const aBelow = za < z, bBelow = zb < z;
        if (aBelow === bBelow) continue;
        const p = cutEdge(tri[a], tri[a + 1], za, tri[b], tri[b + 1], zb, z);
        if (aBelow) enter = p; else exit = p;
      }
      if (enter && exit) buckets[li].push(enter[0], enter[1], exit[0], exit[1]);
    }
  }
}

const key = (x, y) => Math.round(x * SC) + ',' + Math.round(y * SC);
function chainLoops(segs) {
  const n = segs.length / 4;
  const starts = new Map();
  for (let i = 0; i < n; i++) {
    const k = key(segs[i * 4], segs[i * 4 + 1]);
    const arr = starts.get(k);
    if (arr) arr.push(i); else starts.set(k, [i]);
  }
  const used = new Uint8Array(n);
  const loops = [];
  for (let s0 = 0; s0 < n; s0++) {
    if (used[s0]) continue;
    const startKey = key(segs[s0 * 4], segs[s0 * 4 + 1]);
    const path = [];
    let s = s0;
    for (;;) {
      used[s] = 1;
      path.push({ X: Math.round(segs[s * 4] * SC), Y: Math.round(segs[s * 4 + 1] * SC) });
      const k = key(segs[s * 4 + 2], segs[s * 4 + 3]);
      if (k === startKey) break;
      const cand = starts.get(k);
      let next = -1;
      if (cand) for (const c of cand) if (!used[c]) { next = c; break; }
      if (next < 0) break; // an open edge: Clipper closes it
      s = next;
    }
    if (path.length >= 3) loops.push(path);
  }
  return loops;
}

// ---------- 2. filling: straight lines across an outline ----------
function hatch(paths, angle, spacing, phase = 0) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const edges = [];
  for (const p of paths) {
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      const ax = a.X / SC, ay = a.Y / SC, bx = b.X / SC, by = b.Y / SC;
      const x1 = ax * c + ay * s, y1 = -ax * s + ay * c;
      const x2 = bx * c + by * s, y2 = -bx * s + by * c;
      if (y1 === y2) continue;
      edges.push(y1 < y2 ? [x1, y1, x2, y2] : [x2, y2, x1, y1]);
    }
  }
  if (!edges.length) return [];
  edges.sort((a, b) => a[1] - b[1]);
  const ymin = edges[0][1];
  let ymax = -Infinity;
  for (const e of edges) if (e[3] > ymax) ymax = e[3];
  const rows = [];
  let next = 0;
  let active = [];
  for (let y = Math.ceil((ymin - phase) / spacing) * spacing + phase; y < ymax; y += spacing) {
    while (next < edges.length && edges[next][1] <= y) active.push(edges[next++]);
    active = active.filter(e => e[3] > y);
    const xs = [];
    for (const e of active) xs.push(e[0] + ((y - e[1]) * (e[2] - e[0])) / (e[3] - e[1]));
    xs.sort((a, b) => a - b);
    const row = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] < 0.3) continue;
      row.push([xs[i] * c - y * s, xs[i] * s + y * c, xs[i + 1] * c - y * s, xs[i + 1] * s + y * c]);
    }
    if (row.length) rows.push(row);
  }
  // zig-zag: every other row runs backwards so the nozzle travels less
  const out = [];
  rows.forEach((row, r) => {
    const list = r % 2 ? row.slice().reverse() : row;
    for (const [x1, y1, x2, y2] of list) out.push(r % 2 ? [x2, y2, x1, y1] : [x1, y1, x2, y2]);
  });
  return out;
}

const toLoop = p => {
  const pts = [];
  for (const q of p) pts.push(q.X / SC, q.Y / SC);
  return pts;
};

// Put closed loops in a sensible order, each starting at the point nearest the nozzle.
function orderLoops(loops, pos) {
  const left = loops.slice(), out = [];
  while (left.length) {
    let best = 0, bestI = 0, bestD = Infinity;
    left.forEach((pts, li) => {
      for (let i = 0; i < pts.length; i += 2) {
        const d = (pts[i] - pos[0]) ** 2 + (pts[i + 1] - pos[1]) ** 2;
        if (d < bestD) { bestD = d; best = li; bestI = i; }
      }
    });
    const pts = left.splice(best, 1)[0];
    const rot = pts.slice(bestI).concat(pts.slice(0, bestI));
    rot.push(rot[0], rot[1]); // close the loop
    out.push(rot);
    pos = [rot[0], rot[1]];
  }
  return { out, pos };
}

// ---------- the whole job ----------
function slice({ meshes, set, maxZ }) {
  const lw = set.lineWidth;
  const zs = [], tops = [];
  let top = set.firstLayerHeight;
  while (top <= maxZ + 1e-6 || zs.length === 0) {
    const h = zs.length === 0 ? set.firstLayerHeight : set.layerHeight;
    zs.push(top - h / 2 + 1.234e-5);
    tops.push(top);
    if (top >= maxZ - 1e-6) break;
    top += set.layerHeight;
  }
  const n = zs.length;

  progress(0.02, 'Cutting into layers');
  const perMesh = meshes.map(tri => {
    const buckets = zs.map(() => []);
    sliceMesh(tri, zs, buckets);
    return buckets;
  });
  const regions = new Array(n);
  for (let i = 0; i < n; i++) {
    const parts = [];
    for (const buckets of perMesh) {
      const loops = chainLoops(buckets[i]);
      if (loops.length) parts.push(...unionEvenOdd(loops));
    }
    regions[i] = simplify(union(parts));
    if (i % 20 === 0) progress(0.02 + 0.18 * (i / n), 'Cutting into layers');
  }

  // walls and inside area for each layer
  const walls = new Array(n), inner = new Array(n);
  for (let i = 0; i < n; i++) {
    const list = [];
    let cur = regions[i];
    let ok = true;
    for (let w = 0; w < set.walls; w++) {
      cur = offset(cur, w === 0 ? -lw / 2 : -lw);
      if (!cur.length) { ok = false; break; }
      list.push({ type: w === 0 ? T.OUTER : T.INNER, paths: cur });
    }
    walls[i] = list;
    inner[i] = ok ? offset(cur, -lw / 2 + lw * 0.15) : [];
    if (i % 20 === 0) progress(0.2 + 0.2 * (i / n), 'Making walls');
  }

  // solid top/bottom skins vs. light inside filling
  const solid = new Array(n), sparse = new Array(n);
  const density = Math.max(0, Math.min(1, set.infill / 100));
  for (let i = 0; i < n; i++) {
    if (!inner[i].length) { solid[i] = []; sparse[i] = []; continue; }
    let covered = null;
    if (i + set.topLayers >= n || i - set.bottomLayers < 0 || density >= 0.99) covered = [];
    else {
      covered = regions[i + 1];
      for (let k = 2; k <= set.topLayers && covered.length; k++) covered = inter(covered, regions[i + k]);
      for (let k = 1; k <= set.bottomLayers && covered.length; k++) covered = inter(covered, regions[i - k]);
    }
    const sol = openUp(diff(inner[i], covered), lw / 2);
    solid[i] = sol;
    sparse[i] = density > 0 ? diff(inner[i], sol) : [];
    if (i % 20 === 0) progress(0.4 + 0.2 * (i / n), 'Filling the inside');
  }

  // supports: columns under parts that hang in the air
  const support = new Array(n).fill(null).map(() => []);
  if (set.supports) {
    let carry = [];
    const gap = 0.7;
    for (let i = n - 1; i >= 0; i--) {
      if (i + 2 < n) {
        const over = openUp(diff(regions[i + 2], offset(regions[i + 1], set.layerHeight * 1.2)), 0.5);
        if (over.length) carry = union(carry.concat(over));
      }
      if (!carry.length) continue;
      carry = diff(carry, offset(regions[i], gap));
      support[i] = openUp(carry, 0.4);
      if (i % 20 === 0) progress(0.6 + 0.1 * ((n - i) / n), 'Adding supports');
    }
  }

  // first-layer helpers: skirt (a loop around) or brim (a wide flat edge)
  let adhesion = [];
  const base = union(regions[0].concat(support[0]));
  if (base.length && set.adhesion === 'skirt') {
    for (let k = 0; k < 2; k++) adhesion.push(...outerOnly(offset(base, 3 + lw * (k + 0.5), JoinType.Round)));
  } else if (base.length && set.adhesion === 'brim') {
    const count = Math.max(1, Math.round(set.brimWidth / lw));
    for (let k = count; k >= 1; k--) adhesion.push(...outerOnly(offset(base, lw * (k - 0.5), JoinType.Round)));
  }

  // ---------- 3. put every layer's paths in printing order ----------
  progress(0.72, 'Planning the nozzle path');
  const layers = [];
  let pos = [0, 0];
  for (let i = 0; i < n; i++) {
    const paths = [];
    const addLoops = (list, type) => {
      const r = orderLoops(list.map(toLoop), pos);
      pos = r.pos;
      for (const pts of r.out) paths.push({ type, pts });
    };
    const addLines = (segs, type) => {
      for (const s of segs) { paths.push({ type, pts: s }); pos = [s[2], s[3]]; }
    };
    if (i === 0 && adhesion.length) addLoops(adhesion, T.SKIRT);
    for (let w = walls[i].length - 1; w >= 0; w--) addLoops(walls[i][w].paths, walls[i][w].type); // inside walls first
    const flip = i % 2 ? Math.PI / 4 : -Math.PI / 4;
    if (solid[i].length) addLines(hatch(solid[i], flip, lw), T.SOLID);
    if (sparse[i].length) {
      if (set.pattern === 'grid') {
        const sp = (2 * lw) / density;
        addLines(hatch(sparse[i], Math.PI / 4, sp), T.SPARSE);
        addLines(hatch(sparse[i], -Math.PI / 4, sp), T.SPARSE);
      } else {
        addLines(hatch(sparse[i], flip, lw / density), T.SPARSE);
      }
    }
    if (support[i].length) addLines(hatch(support[i], i % 2 ? 0 : Math.PI / 2, 2.5), T.SUPPORT);
    layers.push(paths);
    if (i % 20 === 0) progress(0.72 + 0.12 * (i / n), 'Planning the nozzle path');
  }

  // ---------- 4. printer instructions + preview lines ----------
  progress(0.85, 'Writing the printer file');
  const g = set.flavor === 'bambu' ? null : [];
  const fil = Math.PI * (set.filamentDiameter / 2) ** 2;
  const bx = set.bedW / 2, by = set.bedD / 2;
  const f = v => Number(v.toFixed(3));
  let time = 0, eTotal = 0, retracted = false, x = 0, y = 0;
  const segList = [], typeList = [];
  const layerStarts = new Uint32Array(n + 1);

  if (g) g.push(...startGcode(set));
  for (let i = 0; i < n; i++) {
    const z = tops[i];
    const lh = i === 0 ? set.firstLayerHeight : set.layerHeight;
    const ePerMm = (((lw - lh) * lh + Math.PI * (lh / 2) ** 2) / fil) * (i === 0 ? 1.05 : 1);
    layerStarts[i] = typeList.length;
    if (g) {
      g.push(`;LAYER:${i}`, `;Z:${f(z)}`);
      if (!retracted) { g.push(`G1 E-${set.retractLength} F${set.retractSpeed * 60}`); retracted = true; }
      g.push(`G1 Z${f(z)} F600`);
      if (i === 1 && set.fan > 0) g.push(`M106 S${Math.round(set.fan * 2.55)}`);
    }
    for (const p of layers[i]) {
      const pts = p.pts;
      const speed = i === 0 ? set.firstLayerSpeed : p.type === T.OUTER ? set.outerWallSpeed : p.type === T.SPARSE ? Math.min(set.speed * 1.3, 200) : set.speed;
      // travel to the start
      const d = Math.hypot(pts[0] - x, pts[1] - y);
      if (d > 0.01) {
        if (d > 1.5 && !retracted) { g?.push(`G1 E-${set.retractLength} F${set.retractSpeed * 60}`); retracted = true; }
        g?.push(`G0 X${f(pts[0] + bx)} Y${f(pts[1] + by)} F${set.travelSpeed * 60}`);
        time += d / set.travelSpeed;
        x = pts[0]; y = pts[1];
      }
      if (retracted) { g?.push(`G1 E${set.retractLength} F${set.retractSpeed * 60}`); retracted = false; }
      g?.push(`;TYPE:${p.type}`);
      let first = true;
      for (let k = 2; k < pts.length; k += 2) {
        const nx = pts[k], ny = pts[k + 1];
        const len = Math.hypot(nx - x, ny - y);
        if (len < 1e-4) continue;
        const e = len * ePerMm;
        eTotal += e;
        time += len / speed;
        if (g) g.push(`G1 X${f(nx + bx)} Y${f(ny + by)} E${e.toFixed(5)}${first ? ` F${speed * 60}` : ''}`);
        first = false;
        if (len >= 0.05) { // tiny specks would draw as long streaks in the preview
          segList.push(x, y, z, nx, ny, z);
          typeList.push(p.type);
        }
        x = nx; y = ny;
      }
    }
    if (i % 20 === 0) progress(0.85 + 0.14 * (i / n), 'Writing the printer file');
  }
  layerStarts[n] = typeList.length;
  if (g) g.push(...endGcode(set, tops[n - 1]));

  time *= 1.15; // speeding up and slowing down at corners takes extra time
  const grams = (eTotal * fil / 1000) * set.density;
  const header = g ? [
    '; Made with Thakorji Model',
    `; printer: ${set.printerName}`,
    `; layer height: ${set.layerHeight} mm, walls: ${set.walls}, infill: ${set.infill}% ${set.pattern}`,
    `; filament: ${set.filamentName}, nozzle ${set.nozzleTemp} C, bed ${set.bedTemp} C`,
    `; estimated time: ${Math.round(time / 60)} min, filament: ${(eTotal / 1000).toFixed(2)} m (${grams.toFixed(1)} g)`,
    `;LAYER_COUNT:${n}`,
  ] : null;
  return {
    gcode: g ? header.concat(g).join('\n') + '\n' : null,
    segs: new Float32Array(segList),
    segTypes: new Uint8Array(typeList),
    layerStarts,
    layerZ: new Float32Array(tops),
    stats: { time, meters: eTotal / 1000, grams, layers: n },
  };
}

function startGcode(s) {
  const lines = [
    'M140 S' + s.bedTemp + ' ; start heating the bed',
    'M104 S' + s.nozzleTemp + ' ; start heating the nozzle',
    'G90 ; positions are measured from the corner',
    'M83 ; filament amounts are counted per move',
    'G28 ; go to the home position',
  ];
  if (s.flavor === 'marlin') lines.push('M420 S1 ; use the saved bed map, if there is one');
  if (s.flavor === 'prusa') lines.push('G29 ; measure the bed');
  lines.push(
    'M190 S' + s.bedTemp + ' ; wait for the bed',
    'M109 S' + s.nozzleTemp + ' ; wait for the nozzle',
    'M107 ; fan off for the first layer',
    'G1 Z5 F3000',
    '; clean the nozzle with a short line at the front-left',
    'G0 X5 Y10 F6000',
    'G1 Z0.3 F600',
    'G1 X5 Y80 E8 F1500',
    'G1 X5.5 Y80 F1500',
    'G1 X5.5 Y10 E8 F1500',
    'G1 Z2 F600',
  );
  return lines;
}
function endGcode(s, lastZ) {
  const lift = Math.min(lastZ + 10, s.bedH);
  return [
    '; finished',
    `G1 E-2 F${s.retractSpeed * 60}`,
    `G1 Z${lift.toFixed(2)} F600 ; lift the nozzle away from the print`,
    `G0 X5 Y${(s.bedD - 10).toFixed(0)} F6000 ; move out of the way`,
    'M104 S0 ; nozzle heater off',
    'M140 S0 ; bed heater off',
    'M107 ; fan off',
    'M84 ; motors off',
  ];
}
