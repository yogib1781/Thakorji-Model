// Carves a real 3D shape out of photos of one thing (just the front, or its other sides too), right here in the browser:
// no daily limit, and the photos stay on the device.
// A small AI (Depth Anything V2 Small, free Apache-2.0 license, 27 MB) guesses how near every spot of the photo is.
// The outline gives the shape its roundness, the nearness gives it its real surface, and any side without a photo is a smooth guess.
import * as THREE from 'three';
import { startAI, canvas } from './cutout.js';
import { skin } from './sculpt.js';

const MODEL = 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_int8.onnx';
const N = 518;      // the AI looks at 518 x 518 pictures
const LONG = 170;   // how many little cells the longest side gets
const EDGE = 4;     // empty cells around the item

// How near each spot is (bigger = nearer), as an N x N list.
async function nearness(paint) {
  const { ort, session } = await startAI(MODEL);
  const [, g] = canvas(N, N);
  g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, N, N);
  g.imageSmoothingQuality = 'high';
  paint(g);
  const px = g.getImageData(0, 0, N, N).data, input = new Float32Array(3 * N * N);
  const mean = [0.485, 0.456, 0.406], dev = [0.229, 0.224, 0.225];
  for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) input[c * N * N + i] = (px[i * 4 + c] / 255 - mean[c]) / dev[c];
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, N, N]) });
  return out[session.outputNames[0]].data;
}

// Soft blur that only looks at spots inside the item.
function blur(map, inside, w, h, r) {
  const one = (src, dx, dy) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = x + y * w;
      if (!inside[i]) continue;
      let sum = 0, n = 0;
      for (let k = -r; k <= r; k++) {
        const X = x + k * dx, Y = y + k * dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = X + Y * w;
        if (inside[j]) { const t = r + 1 - Math.abs(k); sum += src[j] * t; n += t; }
      }
      out[i] = sum / n;
    }
    return out;
  };
  return one(one(map, 1, 0), 0, 1);
}

// The smallest box around the item in a cut-out picture.
async function open(cut) {
  const img = await createImageBitmap(cut), k = Math.min(1, 400 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k)), [, g] = canvas(w, h);
  g.drawImage(img, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < w * h; i++) if (px[i * 4 + 3] >= 128) {
    const x = i % w, y = (i / w) | 0;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (x1 < x0) throw new Error('nothing to carve');
  return { img, x: x0 / k, y: y0 / k, w: (x1 + 1 - x0) / k, h: (y1 + 1 - y0) / k };
}

// Study one photo on a grid of iw x ih cells (plus the empty edge): which cells are inside the item, and how near each one is (0 to 1).
async function study(view, iw, ih) {
  const { img } = view, w = iw + EDGE * 2, h = ih + EDGE * 2;
  // the outline
  const [, g] = canvas(w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, view.x, view.y, view.w, view.h, EDGE, EDGE, iw, ih);
  const px = g.getImageData(0, 0, w, h).data;
  const alpha = new Float32Array(w * h), inside = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < w * h; i++) { alpha[i] = px[i * 4 + 3] / 255; inside[i] = alpha[i] >= 0.5 ? 1 : 0; count += inside[i]; }
  if (count < 60) throw new Error('nothing to carve');

  // the nearness, read at the same spots
  const s = N * 0.86 / Math.max(view.w, view.h), dw = view.w * s, dh = view.h * s, ox = (N - dw) / 2, oy = (N - dh) / 2;
  const far = await nearness(c => c.drawImage(img, view.x, view.y, view.w, view.h, ox, oy, dw, dh));
  let near = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = Math.min(N - 2, Math.max(0, ox + (x - EDGE + 0.5) / iw * dw - 0.5)), Y = Math.min(N - 2, Math.max(0, oy + (y - EDGE + 0.5) / ih * dh - 0.5));
    const a = Math.floor(X), b = Math.floor(Y), u = X - a, v = Y - b, i = a + b * N;
    near[x + y * w] = (far[i] * (1 - u) + far[i + 1] * u) * (1 - v) + (far[i + N] * (1 - u) + far[i + N + 1] * u) * v;
  }
  // Right at the edge the AI mixes the item with what's behind it: use the values a little further in instead.
  let sure = inside.slice();
  for (let t = 0; t < 2; t++) sure = sure.map((v, i) => (v && sure[i - 1] && sure[i + 1] && sure[i - w] && sure[i + w] ? 1 : 0));
  if (sure.some(Boolean)) spread(near, sure, inside, w, h);

  // Nearness from 0 (farthest part) to 1 (nearest part).
  const sorted = Float32Array.from(near.filter((_, i) => inside[i])).sort();
  const lo = sorted[Math.floor(count * 0.02)], hi = sorted[Math.floor(count * 0.98)];
  near = near.map((v, i) => (inside[i] ? Math.min(1.1, Math.max(-0.1, (v - lo) / (hi - lo || 1))) : 0));
  near = blur(near, inside, w, h, 1); // the AI's guess is a little grainy
  // A photo taken from above makes the bottom look nearer than the top. Take most of that tilt out, so the shape stands up straight.
  let my = 0, ny = 0, yy = 0, yn = 0;
  for (let i = 0; i < w * h; i++) if (inside[i]) { my += Math.floor(i / w) / count; ny += near[i] / count; }
  for (let i = 0; i < w * h; i++) if (inside[i]) { const y = Math.floor(i / w) - my; yy += y * y; yn += y * (near[i] - ny); }
  const tilt = Math.max(0, yn / (yy || 1)) * 0.75;
  near = near.map((v, i) => (inside[i] ? v - tilt * (Math.floor(i / w) - my) : 0));
  return { w, h, alpha, inside, near };
}

// Fill the cells that are inside but not "sure" with the values of their nearest sure neighbors.
function spread(near, sure, inside, w, h) {
  for (let t = 0; t < 400; t++) {
    const next = sure.slice();
    let left = 0;
    for (let i = w; i < w * h - w; i++) {
      if (sure[i] || !inside[i]) continue;
      let sum = 0, n = 0;
      for (const j of [i - 1, i + 1, i - w, i + w]) if (sure[j]) { sum += near[j]; n++; }
      if (n) { near[i] = sum / n; next[i] = 1; } else left++;
    }
    sure = next;
    if (!left) return;
  }
}

// The same photo seen in a mirror.
function flip({ w, h, alpha, inside, near }) {
  const turn = map => map.map((_, i) => map[i - (i % w) + w - 1 - (i % w)]);
  return { w, h, alpha: turn(alpha), inside: turn(inside), near: turn(near) };
}
// Two photos that show the same outline (like front and mirrored back): use the middle of both outlines.
function agree(a, b) {
  if (!a || !b) return a || b;
  const alpha = a.alpha.map((v, i) => (v + b.alpha[i]) / 2);
  return { w: a.w, h: a.h, alpha, inside: Uint8Array.from(alpha, v => (v >= 0.5 ? 1 : 0)) };
}
// The nearness of one photo inside the agreed outline.
function nearIn(view, inside, w, h) {
  const near = view.near.slice();
  spread(near, view.inside.map((v, i) => v && inside[i]), inside, w, h);
  return near;
}

// One outline and its nearness -> where the front and the back of the shape are, for every spot.
function puffUp({ w, h, inside }, near, nearBack, plump) {
  let count = 0;
  for (const v of inside) count += v;
  if (count < 60) throw new Error('the photos do not match');
  // Blow the outline up like a balloon: thin parts stay thin, wide parts get thick.
  const puff = new Float32Array(w * h);
  for (let t = 0; t < 420; t++) for (let odd = 0; odd < 2; odd++) for (let y = 1; y < h - 1; y++) for (let x = 1 + ((y + odd) & 1); x < w - 1; x += 2) {
    const i = x + y * w;
    if (inside[i]) puff[i] += 1.9 * ((puff[i - 1] + puff[i + 1] + puff[i - w] + puff[i + w] + 4) / 4 - puff[i]);
  }
  const round = puff.map(v => 0.8 * plump * Math.sqrt(Math.max(0, v)));
  const deep = Math.min(w, h) * 0.42 - EDGE * 0.84;
  const surface = near => {
    // Part of the nearness is just "the middle bulges toward you", which the balloon already has. Find how much, and take it out.
    let mr = 0, mn = 0, rr = 0, rn = 0;
    for (let i = 0; i < w * h; i++) if (inside[i]) { mr += round[i] / count; mn += near[i] / count; }
    for (let i = 0; i < w * h; i++) if (inside[i]) { rr += (round[i] - mr) ** 2; rn += (round[i] - mr) * (near[i] - mn); }
    const bulge = Math.max(0, rn / (rr || 1));
    const smooth = blur(near, inside, w, h, 5);
    return {
      lean: blur(near.map((v, i) => (inside[i] ? (v - mn - bulge * (round[i] - mr)) * deep : 0)), inside, w, h, 6), // where each part sits, front to back
      detail: near.map((v, i) => (v - smooth[i]) * deep * 1.4), // small shapes on the surface
    };
  };
  const a = surface(near), b = nearBack && surface(nearBack);
  const front = new Float32Array(w * h), back = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!inside[i]) continue;
    const lean = b ? (a.lean[i] - b.lean[i]) / 2 : a.lean[i];
    front[i] = lean + round[i] + Math.max(-round[i] * 0.7, a.detail[i]);
    back[i] = b ? lean - round[i] - Math.max(-round[i] * 0.7, b.detail[i]) : lean - round[i] * 0.85;
  }
  return { front, back };
}

// Which way the other photos look, when we start from this one. "l" = in that photo our front points left, "r" = it points right.
const SIDES = {
  front: { behind: 'back', l: 'left', r: 'right' },
  left: { behind: 'right', l: 'back', r: 'front' },
  right: { behind: 'left', l: 'front', r: 'back' },
};

// cuts: cut-out pictures (see-through around the item) of one thing: { front, back, left, right }. Only "front" is a must.
//   left  = the side photo where the front of the thing points left;  right = where it points right.
// plump: how thick to make it (1 = normal); it only matters without side photos.
// Returns a THREE.Mesh.
export async function carve(cuts, { plump = 1, onStatus = () => {} } = {}) {
  if (cuts instanceof Blob) cuts = { front: cuts };
  onStatus('Looking at how near each part is… (The first time, a 27 MB helper downloads.)');
  const names = ['front', 'back', 'left', 'right'].filter(n => cuts[n]), box = {};
  for (const n of names) box[n] = await open(cuts[n]);
  // Make every photo equally tall, so they fit together.
  const wide = list => { const v = list.filter(n => box[n]).map(n => box[n].w / box[n].h); return v.length ? v.reduce((a, b) => a + b) / v.length : 0; };
  const across = wide(['front', 'back']), along = wide(['left', 'right']), k = LONG / Math.max(1, across, along);
  const cells = v => Math.max(8, Math.round(v * k)), seen = {};
  for (const n of names) {
    if (names.length > 1) onStatus(`Looking at how near each part is… (photo ${names.indexOf(n) + 1} of ${names.length})`);
    seen[n] = await study(box[n], cells(n === 'front' || n === 'back' ? across : along), cells(1));
    box[n].img.close?.();
  }
  onStatus('Carving your shape…');
  await new Promise(done => setTimeout(done, 20)); // let the message show

  // Start from the photo that shows the most of the thing (an elephant's side tells more than its front).
  const area = n => (seen[n] ? seen[n].inside.reduce((a, b) => a + b, 0) : 0);
  const side = area('left') >= area('right') ? 'left' : 'right';
  const main = area(side) > area('front') * 1.15 ? side : 'front', { behind, l, r } = SIDES[main];
  const back = seen[behind] && flip(seen[behind]), out = agree(seen[main], back), { w, h, inside, alpha } = out;
  const { front: near, back: far } = puffUp(out, nearIn(seen[main], inside, w, h), back && nearIn(back, inside, w, h), plump);

  // The side outline says how deep each row really is: stretch the rows to match.
  const L = seen[l], R = seen[r], edge = agree(R, L && flip(L));
  if (edge) {
    const span = (row, get) => { let a = Infinity, b = -Infinity; for (let x = 0; x < row.w; x++) { const v = get(x); if (v) { a = Math.min(a, v[0]); b = Math.max(b, v[1]); } } return [a, b]; };
    const want = [], have = [];
    for (let y = 0; y < h; y++) {
      want.push(span(edge, x => edge.inside[x + y * edge.w] && [x, x]));
      have.push(span(out, x => inside[x + y * w] && [far[x + y * w], near[x + y * w]]));
    }
    const calm = rows => rows.map((_, y) => [0, 1].map(e => { // neighboring rows help each other, so there are no ridges
      let s = 0, n = 0;
      for (let j = Math.max(0, y - 2); j <= Math.min(h - 1, y + 2); j++) if (Number.isFinite(rows[j][e])) { s += rows[j][e]; n++; }
      return n ? s / n : NaN;
    }));
    const to = calm(want), from = calm(have);
    for (let y = 0; y < h; y++) {
      const [a, b] = to[y], [c, d] = from[y];
      if (!Number.isFinite(a + b + c + d)) continue;
      const grow = (b - a + 1) / Math.max(1.6, d - c), mid = (a + b) / 2, was = (c + d) / 2;
      for (let x = 0; x < w; x++) { const i = x + y * w; if (inside[i]) { near[i] = mid + (near[i] - was) * grow; far[i] = mid + (far[i] - was) * grow; } }
    }
  }

  // Fill a 3D grid: below zero = inside the shape.
  let zLo = Infinity, zHi = -Infinity;
  const mid = new Float32Array(w * h), half = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!inside[i]) continue;
    mid[i] = (near[i] + far[i]) / 2; half[i] = Math.max(0.8, (near[i] - far[i]) / 2);
    zLo = Math.min(zLo, far[i]); zHi = Math.max(zHi, near[i]);
  }
  // spots just outside copy their neighbor's middle, so the edge closes neatly
  for (let i = w; i < w * h - w; i++) {
    if (inside[i]) continue;
    let sum = 0, n = 0;
    for (const j of [i - 1, i + 1, i - w, i + w, i - w - 1, i - w + 1, i + w - 1, i + w + 1]) if (inside[j]) { sum += mid[j]; n++; }
    if (n) { mid[i] = sum / n; half[i] = -0.3 - (0.5 - alpha[i]); } else half[i] = -2;
  }
  const z0 = edge ? 0 : Math.floor(zLo) - 4, nz = edge ? edge.w : Math.ceil(zHi) - z0 + 5, wh = w * h;
  const field = new Float32Array(wh * nz), cut = edge && outlineDistance(edge);
  for (let z = 0; z < nz; z++) for (let y = 0; y < h; y++) {
    const up = h - 1 - y, wall = cut ? cut[z + up * nz] : -4; // pictures count down from the top, 3D counts up from the floor
    for (let x = 0; x < w; x++) {
      const i = x + up * w;
      field[x + w * (y + h * z)] = Math.max(-4, Math.min(4, Math.max(wall, Math.abs(z + z0 - mid[i]) - half[i])));
    }
  }
  if (L) pressSide(field, w, h, nz, L, true);
  if (R) pressSide(field, w, h, nz, R, false);

  // one soft pass takes the stair steps away
  const soft = field.slice();
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = x + w * (y + h * z);
    soft[i] = field[i] * 0.4 + (field[i - 1] + field[i + 1] + field[i - w] + field[i + w] + field[i - wh] + field[i + wh]) * 0.1;
  }
  const { positions, index } = skin(soft, [w, h, nz], 1, { x: 0, y: 0, z: z0 });
  if (!index.length) throw new Error('the carving came out empty');
  polish(positions, index);
  // If we started from a side photo, turn the shape so its real front faces you.
  if (main !== 'front') {
    const s = main === 'left' ? 1 : -1;
    for (let i = 0; i < positions.length; i += 3) { const x = positions[i], z = positions[i + 2]; positions[i] = s * z; positions[i + 2] = -s * x; }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return new THREE.Mesh(geo);
}

// How far each cell is from the outline, in cells: below zero inside, above zero outside (never more than 4 either way).
function outlineDistance({ w, h, alpha, inside }) {
  const d = new Float32Array(w * h).fill(4);
  for (let i = w; i < w * h - w; i++) if ([i - 1, i + 1, i - w, i + w].some(j => inside[j] !== inside[i])) d[i] = Math.min(1, 0.2 + Math.abs(alpha[i] - 0.5));
  for (let t = 0; t < 4; t++) for (let i = w + 1; i < w * h - w - 1; i++) {
    const j = t % 2 ? w * h - 1 - i : i;
    d[j] = Math.min(d[j], d[j - 1] + 1, d[j + 1] + 1, d[j - w] + 1, d[j + w] + 1, d[j - w - 1] + 1.4, d[j - w + 1] + 1.4, d[j + w - 1] + 1.4, d[j + w + 1] + 1.4);
  }
  return d.map((v, i) => (inside[i] ? -v : v));
}

// Press a side photo's nearness into the shape: parts it shows as farther away get pushed in.
// fromRight: this photo looks at the shape from our right (+x); otherwise from our left.
function pressSide(field, w, h, nz, view, fromRight) {
  const first = new Float32Array(nz * h).fill(-1), thick = new Float32Array(nz * h); // the first solid cell you meet, and how thick that part is
  const at = (step, up, z) => (fromRight ? w - 1 - step : step) + w * ((h - 1 - up) + h * z);
  const pic = (z, up) => (fromRight ? nz - 1 - z : z) + up * nz; // where that spot is in the photo
  let n = 0, sn = 0, ss = 0;
  for (let up = 0; up < h; up++) for (let z = 0; z < nz; z++) {
    const p = pic(z, up);
    if (!view.inside[p]) continue;
    let a = -1, b = -1;
    for (let s = 0; s < w; s++) if (field[at(s, up, z)] < 0) { if (a < 0) a = s; b = s; } else if (a >= 0) break;
    if (a < 0) continue;
    first[p] = a; thick[p] = b - a; n++; sn += view.near[p]; ss += a;
  }
  if (n < 60) return;
  let nn = 0, ns = 0;
  for (let p = 0; p < nz * h; p++) if (first[p] >= 0) { const v = view.near[p] - sn / n; nn += v * v; ns += v * (first[p] - ss / n); }
  // The AI's nearness has no real units: find the scale that fits the shape best.
  const scale = Math.max(0, -ns / (nn || 1)), slack = w * 0.04, smooth = blur(view.near, view.inside, nz, h, 5);
  for (let up = 0; up < h; up++) for (let z = 0; z < nz; z++) {
    const p = pic(z, up);
    if (first[p] < 0) continue;
    const photo = ss / n - scale * (view.near[p] - sn / n) - slack;
    const groove = Math.min(2.5, Math.max(0, smooth[p] - view.near[p]) * w * 0.4);
    const start = Math.min(first[p] + Math.max(0, thick[p] * 0.45 - 3), // thin parts, like legs, keep their thickness
      Math.max(first[p], photo) + groove);
    if (start <= first[p]) continue;
    for (let s = 0; s < start + 4 && s < w; s++) { const i = at(s, up, z); field[i] = Math.max(field[i], Math.min(4, start - s)); }
  }
}

// Rub the surface smooth without shrinking it (a little in, then a little out).
function polish(p, index) {
  const n = p.length / 3, sum = new Float32Array(p.length), cnt = new Float32Array(n);
  for (const amount of [0.5, -0.52, 0.5, -0.52, 0.5, -0.52]) {
    sum.fill(0); cnt.fill(0);
    for (let t = 0; t < index.length; t += 3) for (let e = 0; e < 3; e++) {
      const a = index[t + e], b = index[t + (e + 1) % 3];
      for (let c = 0; c < 3; c++) sum[a * 3 + c] += p[b * 3 + c];
      cnt[a]++;
    }
    for (let i = 0; i < n; i++) if (cnt[i]) for (let c = 0; c < 3; c++) p[i * 3 + c] += amount * (sum[i * 3 + c] / cnt[i] - p[i * 3 + c]);
  }
}

// The item's main color: the middle value of its red, green and blue.
export async function mainColor(cut) {
  const img = await createImageBitmap(cut), [, g] = canvas(64, 64);
  g.drawImage(img, 0, 0, 64, 64);
  img.close?.();
  const px = g.getImageData(0, 0, 64, 64).data;
  return '#' + [0, 1, 2].map(c => {
    const list = [];
    for (let i = 0; i < 64 * 64; i++) if (px[i * 4 + 3] > 230) list.push(px[i * 4 + c]);
    list.sort((a, b) => a - b);
    return (list[list.length >> 1] ?? 150).toString(16).padStart(2, '0');
  }).join('');
}
