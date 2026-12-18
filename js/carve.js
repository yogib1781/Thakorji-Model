// Carves a real 3D shape out of one photo, right here in the browser: no daily limit, and the photo stays on the device.
// A small AI (Depth Anything V2 Small, free Apache-2.0 license, 27 MB) guesses how near every spot of the photo is.
// The outline gives the shape its roundness, the nearness gives it its real surface, and the back is a smooth guess.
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

// cut: the cut-out picture (see-through around the item) -> a THREE.Mesh
// plump: how thick to make it (1 = normal)
export async function carve(cut, { plump = 1, onStatus = () => {} } = {}) {
  onStatus('Looking at how near each part is… (The first time, a 27 MB helper downloads.)');
  const img = await createImageBitmap(cut);
  const k = LONG / Math.max(img.width, img.height);
  const iw = Math.max(8, Math.round(img.width * k)), ih = Math.max(8, Math.round(img.height * k));
  const w = iw + EDGE * 2, h = ih + EDGE * 2;

  // the outline
  const [, g] = canvas(w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, EDGE, EDGE, iw, ih);
  const px = g.getImageData(0, 0, w, h).data;
  const alpha = new Float32Array(w * h), inside = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < w * h; i++) { alpha[i] = px[i * 4 + 3] / 255; inside[i] = alpha[i] >= 0.5 ? 1 : 0; count += inside[i]; }
  if (count < 60) throw new Error('nothing to carve');

  // the nearness, read at the same spots
  const s = N * 0.86 / Math.max(img.width, img.height), dw = img.width * s, dh = img.height * s, ox = (N - dw) / 2, oy = (N - dh) / 2;
  const far = await nearness(c => c.drawImage(img, ox, oy, dw, dh));
  img.close?.();
  onStatus('Carving your shape…');
  await new Promise(done => setTimeout(done, 20)); // let the message show
  let near = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = Math.min(N - 2, Math.max(0, ox + (x - EDGE + 0.5) / iw * dw - 0.5)), Y = Math.min(N - 2, Math.max(0, oy + (y - EDGE + 0.5) / ih * dh - 0.5));
    const a = Math.floor(X), b = Math.floor(Y), u = X - a, v = Y - b, i = a + b * N;
    near[x + y * w] = (far[i] * (1 - u) + far[i + 1] * u) * (1 - v) + (far[i + N] * (1 - u) + far[i + N + 1] * u) * v;
  }
  // Right at the edge the AI mixes the item with what's behind it: use the values a little further in instead.
  let sure = inside.slice();
  for (let t = 0; t < 2; t++) sure = sure.map((v, i) => (v && sure[i - 1] && sure[i + 1] && sure[i - w] && sure[i + w] ? 1 : 0));
  if (sure.some(Boolean)) {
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
      if (!left) break;
    }
  }

  // Blow the outline up like a balloon: thin parts stay thin, wide parts get thick.
  const puff = new Float32Array(w * h);
  for (let t = 0; t < 420; t++) for (let odd = 0; odd < 2; odd++) for (let y = 1; y < h - 1; y++) for (let x = 1 + ((y + odd) & 1); x < w - 1; x += 2) {
    const i = x + y * w;
    if (inside[i]) puff[i] += 1.9 * ((puff[i - 1] + puff[i + 1] + puff[i - w] + puff[i + w] + 4) / 4 - puff[i]);
  }
  const round = puff.map(v => 0.8 * plump * Math.sqrt(Math.max(0, v)));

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
  // Part of that is just "the middle bulges toward you", which the balloon already has. Find how much, and take it out.
  let mr = 0, mn = 0;
  for (let i = 0; i < w * h; i++) if (inside[i]) { mr += round[i] / count; mn += near[i] / count; }
  let rr = 0, rn = 0;
  for (let i = 0; i < w * h; i++) if (inside[i]) { rr += (round[i] - mr) ** 2; rn += (round[i] - mr) * (near[i] - mn); }
  const bulge = Math.max(0, rn / (rr || 1));
  const deep = Math.min(iw, ih) * 0.42;
  const lean = blur(near.map((v, i) => (inside[i] ? (v - mn - bulge * (round[i] - mr)) * deep : 0)), inside, w, h, 6); // where each part sits, front to back
  const smooth = blur(near, inside, w, h, 5);
  const detail = near.map((v, i) => (v - smooth[i]) * deep * 1.4); // small shapes on the surface

  // Fill a 3D grid: below zero = inside the shape.
  let zLo = 0, zHi = 0;
  const mid = new Float32Array(w * h), half = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!inside[i]) continue;
    const front = lean[i] + round[i] + Math.max(-round[i] * 0.7, detail[i]), back = lean[i] - round[i] * 0.85;
    mid[i] = (front + back) / 2; half[i] = Math.max(0.8, (front - back) / 2);
    zLo = Math.min(zLo, back); zHi = Math.max(zHi, front);
  }
  // spots just outside copy their neighbor's middle, so the edge closes neatly
  for (let i = w; i < w * h - w; i++) {
    if (inside[i]) continue;
    let sum = 0, n = 0;
    for (const j of [i - 1, i + 1, i - w, i + w, i - w - 1, i - w + 1, i + w - 1, i + w + 1]) if (inside[j]) { sum += mid[j]; n++; }
    if (n) { mid[i] = sum / n; half[i] = -0.3 - (0.5 - alpha[i]); } else half[i] = -2;
  }
  const z0 = Math.floor(zLo) - 4, nz = Math.ceil(zHi) - z0 + 5;
  const field = new Float32Array(w * h * nz);
  for (let z = 0; z < nz; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = x + (h - 1 - y) * w; // pictures count down from the top, 3D counts up from the floor
    field[x + w * (y + h * z)] = Math.max(-4, Math.min(4, Math.abs(z + z0 - mid[i]) - half[i]));
  }
  // one soft pass takes the stair steps away
  const soft = field.slice(), wh = w * h;
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = x + w * (y + h * z);
    soft[i] = field[i] * 0.4 + (field[i - 1] + field[i + 1] + field[i - w] + field[i + w] + field[i - wh] + field[i + wh]) * 0.1;
  }
  const { positions, index } = skin(soft, [w, h, nz], 1, { x: 0, y: 0, z: z0 });
  if (!index.length) throw new Error('the carving came out empty');
  polish(positions, index);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return new THREE.Mesh(geo);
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
