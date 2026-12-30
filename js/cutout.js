// Finds the main item in a photo and cuts everything else away.
// A small AI model (U-2-Net "p", free Apache-2.0 license, 4.5 MB) runs right here in the browser,
// so the photo doesn't go anywhere for this step.
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const MODEL = 'https://huggingface.co/BritishWerewolf/U-2-Netp/resolve/main/onnx/model.onnx';
const N = 320; // the model looks at 320 x 320 pictures

async function modelFile(url) {
  let box = null;
  try {
    box = await caches.open('cutout-model-v1'); // keep it, so it downloads only once
    const saved = await box.match(url);
    if (saved) return await saved.arrayBuffer();
  } catch { /* no storage here: just download it */ }
  const res = await fetch(url);
  if (!res.ok) throw new Error('AI model ' + res.status);
  const data = await res.arrayBuffer();
  try { await box?.put(url, new Response(data.slice(0))); } catch { /* storage full: fine */ }
  return data;
}
// Start a small AI model right here in the browser (each one only once).
const started = new Map();
export function startAI(url) {
  if (!started.has(url)) {
    started.set(url, (async () => {
      const ort = await import(ORT + 'ort.wasm.min.mjs');
      ort.env.wasm.wasmPaths = ORT;
      ort.env.wasm.numThreads = 1;
      return { ort, session: await ort.InferenceSession.create(await modelFile(url), { executionProviders: ['wasm'] }) };
    })().catch(e => { started.delete(url); throw e; }));
  }
  return started.get(url);
}

export function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}

// How much each spot of this part of the picture looks like the main item (0 to 1, N x N).
async function look(img, x, y, w, h) {
  const { ort, session } = await startAI(MODEL);
  const [, g] = canvas(N, N);
  g.fillStyle = '#fff'; g.fillRect(0, 0, N, N);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, x, y, w, h, 0, 0, N, N);
  const px = g.getImageData(0, 0, N, N).data, input = new Float32Array(3 * N * N);
  let top = 1;
  for (let i = 0; i < px.length; i++) if (i % 4 !== 3 && px[i] > top) top = px[i];
  const mean = [0.485, 0.456, 0.406], dev = [0.229, 0.224, 0.225];
  for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) input[c * N * N + i] = (px[i * 4 + c] / top - mean[c]) / dev[c];
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, N, N]) });
  const raw = out[session.outputNames[0]].data.slice(0, N * N);
  let lo = Infinity, hi = -Infinity;
  for (const v of raw) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return raw.map(v => (v - lo) / (hi - lo || 1));
}

// Keep just one item: the biggest blob, with a bonus for being near the middle.
function mainBlob(mask, middle = true) {
  const label = new Int32Array(N * N), todo = [];
  let best = null, count = 0;
  for (let s = 0; s < N * N; s++) {
    if (label[s] || mask[s] < 0.5) continue;
    const blob = { id: ++count, area: 0, score: 0, x0: N, y0: N, x1: 0, y1: 0 };
    label[s] = count; todo.push(s);
    while (todo.length) {
      const i = todo.pop(), x = i % N, y = (i / N) | 0;
      blob.area++;
      const dx = (x - N / 2) / N, dy = (y - N / 2) / N;
      blob.score += middle ? Math.exp(-(dx * dx + dy * dy) * 5) : 1;
      blob.x0 = Math.min(blob.x0, x); blob.x1 = Math.max(blob.x1, x);
      blob.y0 = Math.min(blob.y0, y); blob.y1 = Math.max(blob.y1, y);
      for (const j of [x > 0 && i - 1, x < N - 1 && i + 1, y > 0 && i - N, y < N - 1 && i + N]) {
        if (j !== false && !label[j] && mask[j] >= 0.5) { label[j] = count; todo.push(j); }
      }
    }
    if (!best || blob.score > best.score) best = blob;
  }
  if (!best || best.area < N * N * 0.0015) return null;
  // soft edge: also keep half-sure spots that touch this item (but never another item)
  const soft = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) {
    if (label[i] === best.id) { soft[i] = mask[i]; continue; }
    if (label[i] || mask[i] < 0.1) continue;
    const x = i % N, y = (i / N) | 0;
    near: for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
      const X = x + a, Y = y + b;
      if (X >= 0 && Y >= 0 && X < N && Y < N && label[X + Y * N] === best.id) { soft[i] = mask[i]; break near; }
    }
  }
  return { ...best, soft };
}

// photo file -> a PNG with only the main item (the rest see-through), or null if no clear item was found
export async function cutOutMain(file) {
  const img = await createImageBitmap(file);
  const W = img.width, H = img.height;
  let view = { x: 0, y: 0, w: W, h: H };
  let blob = mainBlob(await look(img, 0, 0, W, H));
  if (!blob) return null;
  const clipped = blob.x0 < 2 || blob.y0 < 2 || blob.x1 > N - 3 || blob.y1 > N - 3; // part of it is outside the photo
  // Look again, closer up, for cleaner edges.
  const pad = 0.12 * Math.max((blob.x1 - blob.x0) * W / N, (blob.y1 - blob.y0) * H / N) + 4;
  const x0 = Math.max(0, blob.x0 * W / N - pad), y0 = Math.max(0, blob.y0 * H / N - pad);
  const close = { x: x0, y: y0, w: Math.min(W, (blob.x1 + 1) * W / N + pad) - x0, h: Math.min(H, (blob.y1 + 1) * H / N + pad) - y0 };
  const second = mainBlob(await look(img, close.x, close.y, close.w, close.h), false);
  const size = (b, v) => b.area * v.w * v.h;
  if (second) { // only trust it if it found the same item
    const ratio = size(second, close) / size(blob, view);
    if (ratio > 0.7 && ratio < 1.4) { blob = second; view = close; }
  }
  // Paint the item with its mask, trimmed to fit.
  const [m, mg] = canvas(N, N), md = mg.createImageData(N, N);
  for (let i = 0; i < N * N; i++) md.data[i * 4 + 3] = Math.min(1, Math.max(0, (blob.soft[i] - 0.2) / 0.5)) * 255;
  mg.putImageData(md, 0, 0);
  const sx = view.w / N, sy = view.h / N;
  const cut = { x: view.x + Math.max(0, blob.x0 - 4) * sx, y: view.y + Math.max(0, blob.y0 - 4) * sy };
  cut.w = view.x + Math.min(N, blob.x1 + 5) * sx - cut.x; cut.h = view.y + Math.min(N, blob.y1 + 5) * sy - cut.y;
  const s = Math.min(1, 1024 / Math.max(cut.w, cut.h));
  const [c, g] = canvas(Math.max(1, Math.round(cut.w * s)), Math.max(1, Math.round(cut.h * s)));
  g.imageSmoothingQuality = 'high';
  g.drawImage(m, (view.x - cut.x) * s, (view.y - cut.y) * s, view.w * s, view.h * s);
  g.globalCompositeOperation = 'source-in';
  g.drawImage(img, -cut.x * s, -cut.y * s, W * s, H * s);
  img.close?.();
  const cutOut = await new Promise(done => c.toBlob(done, 'image/png'));
  return Object.assign(cutOut, { clipped });
}
