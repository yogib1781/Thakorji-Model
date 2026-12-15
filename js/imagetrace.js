// Turns a flat picture into outlines that can be pulled up into a 3D shape (no AI).
// Like tracing a drawing with a pencil: we find where dark meets light and follow that edge all the way around.

// Grayness of every pixel (0 = black, 255 = white). See-through pixels count as white.
export function grayOf(imageData) {
  const { data, width, height } = imageData;
  const g = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    const a = data[p + 3] / 255;
    const v = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    g[i] = Math.round(v * a + 255 * (1 - a));
  }
  return { g, width, height };
}

// Picks a good light/dark cut automatically (Otsu's method: the split that best separates two groups).
export function autoThreshold(gray) {
  const hist = new Array(256).fill(0);
  for (const v of gray.g) hist[v]++;
  const total = gray.g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, cut = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; cut = t; }
  }
  return Math.min(250, Math.max(5, cut + 1));
}

// Finds the edges. Returns closed loops in pixel units (y pointing down).
// Loops around filled areas go one way, loops around holes go the other way.
export function traceLoops(gray, threshold, invert) {
  const { g, width: W, height: H } = gray;
  // "How filled" each pixel is: above 0 means it sticks up. A ring of empty pixels goes around the edge.
  const GW = W + 2, GH = H + 2;
  const f = new Float32Array(GW * GH).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = g[y * W + x];
    let s = invert ? v - threshold : threshold - v;
    if (s === 0) s = -0.01; // never exactly on the line
    f[(y + 1) * GW + x + 1] = s;
  }
  const at = (x, y) => f[y * GW + x];

  // Each little square between 4 pixel centers: walk its border clockwise and connect where it crosses the edge.
  const segs = [];
  const cross = (key, ax, ay, bx, by, fa, fb) => {
    const t = fa / (fa - fb);
    return { key, x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
  };
  for (let y = 0; y < GH - 1; y++) {
    for (let x = 0; x < GW - 1; x++) {
      const a = at(x, y), b = at(x + 1, y), c = at(x + 1, y + 1), d = at(x, y + 1);
      const ins = (a > 0) | ((b > 0) << 1) | ((c > 0) << 2) | ((d > 0) << 3);
      if (ins === 0 || ins === 15) continue;
      // corners in clockwise order (y down): top-left, top-right, bottom-right, bottom-left
      const corners = [[x, y, a], [x + 1, y, b], [x + 1, y + 1, c], [x, y + 1, d]];
      const keys = [`h${x},${y}`, `v${x + 1},${y}`, `h${x},${y + 1}`, `v${x},${y}`];
      const list = []; // crossings in clockwise order, marked "in" (empty -> filled) or "out"
      for (let k = 0; k < 4; k++) {
        const [ax, ay, fa] = corners[k], [bx, by, fb] = corners[(k + 1) % 4];
        if ((fa > 0) !== (fb > 0)) list.push({ ...cross(keys[k], ax, ay, bx, by, fa, fb), into: fb > 0 });
      }
      // Each filled stretch runs from an "in" crossing to the next "out" crossing; the edge line closes it from out back to in.
      for (let k = 0; k < list.length; k++) {
        if (!list[k].into) continue;
        const inC = list[k], outC = list[(k + 1) % list.length];
        const seg = { from: outC, to: inC, used: false };
        segs.push(seg);
      }
    }
  }
  // Join the little pieces into whole loops.
  const byStart = new Map();
  for (const s of segs) {
    const list = byStart.get(s.from.key);
    list ? list.push(s) : byStart.set(s.from.key, [s]);
  }
  const loops = [];
  for (const s0 of segs) {
    if (s0.used) continue;
    const loop = [];
    let s = s0;
    while (s && !s.used) {
      s.used = true;
      loop.push([s.from.x - 1, s.from.y - 1]); // undo the empty ring
      const next = byStart.get(s.to.key);
      s = next ? next.find(n => !n.used) : null;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

export function area(loop) {
  let s = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) s += (loop[j][0] + loop[i][0]) * (loop[j][1] - loop[i][1]);
  return s / 2;
}

// Fewer points, same shape (Douglas-Peucker: keep only corners that matter).
export function simplifyLoop(loop, tol) {
  if (loop.length < 8) return loop;
  // split the closed loop at its two farthest-apart points
  let far = 0, fd = -1;
  for (let i = 1; i < loop.length; i++) {
    const d = (loop[i][0] - loop[0][0]) ** 2 + (loop[i][1] - loop[0][1]) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const half = (pts) => {
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [i0, i1] = stack.pop();
      const [x0, y0] = pts[i0], [x1, y1] = pts[i1];
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
      let worst = -1, wd = 0;
      for (let i = i0 + 1; i < i1; i++) {
        const d = Math.abs((pts[i][0] - x0) * dy - (pts[i][1] - y0) * dx) / len;
        if (d > wd) { wd = d; worst = i; }
      }
      if (wd > tol && worst > 0) { keep[worst] = 1; stack.push([i0, worst], [worst, i1]); }
    }
    return pts.filter((_, i) => keep[i]);
  };
  const a = half(loop.slice(0, far + 1));
  const b = half(loop.slice(far).concat([loop[0]]));
  return a.slice(0, -1).concat(b.slice(0, -1));
}

// The whole job: picture -> outlines in millimeters, centered, with "up" in the picture pointing to the back.
export function pictureToPaths(gray, { threshold, invert, sizeMM }) {
  let loops = traceLoops(gray, threshold, invert);
  loops = loops.filter(l => Math.abs(area(l)) >= 3); // ignore specks
  if (!loops.length) return null;
  // Keep the outline small enough to save: simplify more if there are too many points.
  let tol = 0.45, simple;
  for (let tries = 0; tries < 6; tries++) {
    simple = loops.map(l => simplifyLoop(l, tol)).filter(l => l.length >= 3 && Math.abs(area(l)) >= 3);
    if (simple.reduce((n, l) => n + l.length, 0) <= 6000) break;
    tol *= 1.7;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of simple) for (const [x, y] of l) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const s = sizeMM / Math.max(maxX - minX, maxY - minY, 1e-6);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const paths = simple.map(l => l.map(([x, y]) => [+((x - cx) * s).toFixed(2), +(-(y - cy) * s).toFixed(2)]));
  return { paths, width: (maxX - minX) * s, depth: (maxY - minY) * s, points: paths.reduce((n, l) => n + l.length, 0) };
}

// Short text form for saving inside the design: "x,y x,y ...|x,y ..."
export const encodePaths = paths => paths.map(l => l.map(p => p.join(',')).join(' ')).join('|');
export const decodePaths = str => (str || '').split('|').filter(Boolean).map(l => l.split(' ').map(p => p.split(',').map(Number)));

// Is point p inside loop?
export function inside(loop, [px, py]) {
  let c = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
