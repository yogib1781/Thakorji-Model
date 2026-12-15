// Talking to the free AI helpers.
// - Chat: Google Gemini (free plan). An adult makes a free key; it is saved only on this device.
// - Photo to 3D: Hunyuan3D on Hugging Face (free). Works without an account; a free token gives more turns.
import * as THREE from 'three';
import { inLinkPage, linkTool } from './linkpage.js';

const KEY = 'thakorji.ai.v1';
export function loadAISettings() {
  try { return { geminiKey: '', hfToken: '', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { geminiKey: '', hfToken: '' }; }
}
export function saveAISettings(s) {
  localStorage.setItem(KEY, JSON.stringify({ geminiKey: (s.geminiKey || '').trim(), hfToken: (s.hfToken || '').trim(), model: s.model || '' }));
}

// A problem with a friendly message for kids.
export class AIError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
export const RESTING = 'The AI helper is resting. It used up its free turns for now. Free turns come back later (usually by tomorrow), so try again then.';

// ---------- the shape recipe the chat AI must answer with ----------
export const AI_SHAPES = ['box', 'cylinder', 'sphere', 'cone', 'pyramid', 'roof', 'wedge', 'tube', 'torus', 'star', 'heart', 'text'];
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING', description: 'One or two friendly sentences for a kid, about what you made.' },
    name: { type: 'STRING', description: 'Short name of the model, like "Pencil holder".' },
    parts: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          shape: { type: 'STRING', enum: AI_SHAPES },
          hole: { type: 'BOOLEAN' },
          color: { type: 'STRING', description: 'Hex color like #e53935' },
          size: { type: 'ARRAY', items: { type: 'NUMBER' }, description: '[width x, height y, depth z] in mm' },
          position: { type: 'ARRAY', items: { type: 'NUMBER' }, description: '[x, y, z] center of the part in mm; y is up; the floor is y = 0' },
          rotation: { type: 'ARRAY', items: { type: 'NUMBER' }, description: '[x, y, z] turn in degrees' },
          text: { type: 'STRING', description: 'Only for shape "text": the words' },
        },
        required: ['shape', 'size', 'position'],
      },
    },
  },
  required: ['reply', 'name', 'parts'],
};

const SYSTEM = `You are the friendly design helper inside "Thakorji Model", a 3D design app for kids aged 10 to 16.
You build models ONLY by stacking these basic shapes. Every basic shape is 20 x 20 x 20 mm before sizing, centered on its middle:
- box: a cube.
- cylinder: round when seen from above; its height goes up (y).
- sphere: a ball.
- cone: round base on the bottom, point on top.
- pyramid: square base on the bottom, point on top.
- roof: a long triangle bar; the triangle is seen from the front (z) and the peak points up; it runs front to back.
- wedge: a ramp; tall on the left (-x), sloping down to the right (+x); it runs front to back.
- tube: a hollow cylinder (a pipe) standing up.
- torus: a donut lying flat.
- star: a flat 5-point star lying flat, thickness goes up.
- heart: a flat heart lying flat, point toward the front (+z), thickness goes up.
- text: raised letters lying flat, readable from above; size[0] is the length of the words.
Rules:
- Units are millimeters. y is up. The floor is y = 0, so nothing should go below y = 0, and parts should touch each other so the model is one piece.
- "size" is the final [width, height, depth]. "position" is the CENTER of the part. "rotation" is in degrees.
- Keep the model about 20 to 120 mm across and use 1 to 25 parts.
- Use "hole": true for parts that should cut away (like the inside of a cup or a hole for a string).
- Pick cheerful colors.
- Everything must suit kids aged 10 to 16: no weapons, violence, scary or gross things, romance, or anything unkind. If asked for something like that, kindly make the closest friendly version instead (for example, if asked for a sword, make a magic wand or a trophy) and say so in "reply" without lecturing.
- If the request is to change the last model, change it and return the WHOLE new model.
- Write "reply" in simple words, like you are talking to a 10-year-old.`;

// ---------- Gemini ----------
const API = 'https://generativelanguage.googleapis.com/v1beta';

async function gfetch(path, key, body) {
  let res;
  try {
    res = await fetch(`${API}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AIError('offline', "Can't reach the AI helper. Check the internet and try again.");
  }
  if (res.ok) return res.json();
  let msg = '';
  try { msg = (await res.json())?.error?.message || ''; } catch { /* ignore */ }
  if (res.status === 429) throw new AIError('resting', RESTING);
  if (res.status === 400 && /api key/i.test(msg)) throw new AIError('key', "That AI key didn't work. Ask an adult to check it in AI settings.");
  if (res.status === 401 || res.status === 403) throw new AIError('key', "That AI key isn't allowed to do this. Ask an adult to check it in AI settings.");
  if (res.status === 404) throw new AIError('model', 'The AI model moved. Trying another one…');
  if (res.status >= 500) throw new AIError('busy', 'The AI helper is very busy right now. Try again in a minute.');
  throw new AIError('other', `The AI helper had a problem (${res.status}). Try again.`);
}

// Pick the newest free "Flash" model this key can use (names change over time, so we ask instead of guessing).
export async function pickModel(key) {
  const data = await gfetch('models?pageSize=200', key);
  const ok = (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'));
  const score = m => {
    const n = m.name.toLowerCase();
    if (!n.includes('gemini') || /image|tts|audio|live|embed|vision|thinking|exp/.test(n)) return -1;
    const ver = parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
    return ver * 10 + (n.includes('flash') ? 5 : 0) - (n.includes('lite') ? 2 : 0) - (n.includes('preview') ? 1 : 0);
  };
  const best = ok.map(m => [score(m), m.name]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0])[0];
  if (!best) throw new AIError('model', 'This key has no AI model that can make shapes.');
  return best[1]; // like "models/gemini-x-flash"
}

// Ask for a model. history: [{ role: 'user'|'model', text }]
// ---------- free helpers that need no account or key ----------
// Tried in order; if one is busy or out of free turns, the next one gets a go.
const FREE_HELPERS = [
  { name: 'Kilo', url: 'https://api.kilo.ai/api/gateway/chat/completions', models: ['kilo-auto/free'] },
  { name: 'Pollinations', url: 'https://text.pollinations.ai/openai', models: ['openai-fast'] },
  { name: 'LLM7', url: 'https://api.llm7.io/v1/chat/completions', models: ['gpt-oss:20b', 'gemma4:31b'] },
];
const FREE_FORMAT = `
Answer with ONLY one JSON object (no other words, no code fences) shaped like this:
{"reply": "one or two friendly sentences", "name": "short model name",
 "parts": [{"shape": "one of: ${AI_SHAPES.join(', ')}", "hole": false, "color": "#e53935",
            "size": [width, height, depth], "position": [x, y, z], "rotation": [0, 0, 0], "text": "only for text"}]}`;
const SECONDS = 60;

// Pull the JSON object out, even if the AI wrapped it in other words.
function findJSON(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

async function askFree(history, tryAgain) {
  const messages = [
    { role: 'system', content: SYSTEM + '\n' + FREE_FORMAT },
    ...history.slice(-8).map(h => ({ role: h.role === 'model' ? 'assistant' : 'user', content: h.text })),
  ];
  let sawLimit = false, sawOther = null;
  for (const helper of FREE_HELPERS) {
    for (const model of helper.models) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), SECONDS * 1000);
      try {
        const res = await fetch(helper.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages, temperature: tryAgain ? 1.1 : 0.6, response_format: { type: 'json_object' } }),
          signal: stop.signal,
        });
        if (res.status === 429 || res.status === 402) { sawLimit = true; continue; }
        if (!res.ok) { sawOther = `${helper.name} ${res.status}`; continue; }
        const data = await res.json();
        const recipe = findJSON(data?.choices?.[0]?.message?.content);
        if (!recipe) { sawOther = `${helper.name}: not a recipe`; continue; }
        return cleanRecipe(recipe);
      } catch (err) {
        if (err instanceof AIError) { sawOther = err.message; continue; } // made no shapes: let the next one try
        sawOther = `${helper.name}: ${err?.name === 'AbortError' ? 'too slow' : 'no answer'}`;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  console.warn('Free chat helpers:', { sawLimit, sawOther });
  if (sawLimit) throw new AIError('resting', 'The AI helper is resting. The free helpers used up their turns for now. Try again in a few minutes.');
  throw new AIError('busy', 'The free AI helpers are very busy right now. Try again in a minute.');
}

// Inside a claude.ai link page, the page may ask Claude directly (no key, no account).
async function askClaude(history, tryAgain) {
  const sample = await linkTool('sample');
  if (!sample) throw new AIError('other', "The chat isn't allowed in this view. Open the link on claude.ai in a web browser.");
  const recent = history.slice(-8);
  const input = recent.map((h, i) => ({
    role: h.role === 'model' ? 'assistant' : 'user',
    content: i === 0 ? `${SYSTEM}\n${FREE_FORMAT}${tryAgain ? '\nMake a fresh, different version this time.' : ''}\n\nThe kid says: ${h.text}` : h.text,
  }));
  if (input[0].role !== 'user') input.shift();
  let answer;
  try {
    answer = await sample(input, { cache: false, modelTier: 'quick' });
  } catch (err) {
    if (err?.code === 'rate_limited') throw new AIError('resting', 'The AI helper is resting for a little while. Try again in a few minutes.');
    if (['not_granted', 'unavailable', 'capability_disabled', 'capability_removed'].includes(err?.code)) {
      throw new AIError('other', "The chat needs permission to ask Claude. Press Send again and choose Allow.");
    }
    throw new AIError('busy', 'The AI helper is very busy right now. Try again in a minute.');
  }
  const recipe = findJSON(answer?.text);
  if (!recipe) throw new AIError('other', 'The AI helper got mixed up. Press Try again.');
  return cleanRecipe(recipe);
}

export async function askForModel(history, { tryAgain = false } = {}) {
  const s = loadAISettings();
  if (!navigator.onLine) throw new AIError('offline', 'The chat helper needs the internet. Connect and try again.');
  if (inLinkPage()) return askClaude(history, tryAgain); // inside a claude.ai link: ask Claude
  if (!s.geminiKey) return askFree(history, tryAgain); // no account needed
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: history.slice(-8).map(h => ({ role: h.role, parts: [{ text: h.text }] })),
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: tryAgain ? 1.1 : 0.6 },
    safetySettings: ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT']
      .map(category => ({ category, threshold: 'BLOCK_LOW_AND_ABOVE' })),
  };
  let model = s.model;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!model) { model = await pickModel(s.geminiKey); saveAISettings({ ...s, model }); }
    try {
      const data = await gfetch(`${model}:generateContent`, s.geminiKey, body);
      return readRecipe(data);
    } catch (err) {
      if (err.kind === 'model' && attempt === 0) { model = ''; continue; }
      throw err;
    }
  }
}

function readRecipe(data) {
  if (data.promptFeedback?.blockReason) throw new AIError('blocked', "I can't make that one. Try asking for something else, like an animal, a building, or a desk toy!");
  const cand = data.candidates?.[0];
  if (!cand) throw new AIError('other', "The AI helper didn't answer. Try again.");
  if (cand.finishReason === 'SAFETY') throw new AIError('blocked', "I can't make that one. Try asking for something else, like an animal, a building, or a desk toy!");
  const text = (cand.content?.parts || []).map(p => p.text || '').join('');
  let recipe;
  try { recipe = JSON.parse(text); } catch { throw new AIError('other', 'The AI helper got mixed up. Press Try again.'); }
  return cleanRecipe(recipe);
}

// Check every number, so a strange answer can never break the design.
export function cleanRecipe(r) {
  const num = (v, d, lo, hi) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  const triple = (a, d, lo, hi) => [0, 1, 2].map(i => num(Array.isArray(a) ? a[i] : undefined, d[i], lo, hi));
  const parts = (Array.isArray(r?.parts) ? r.parts : []).slice(0, 40).filter(p => AI_SHAPES.includes(p?.shape)).map(p => ({
    shape: p.shape,
    hole: !!p.hole,
    color: /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : null,
    size: triple(p.size, [20, 20, 20], 0.5, 300),
    position: triple(p.position, [0, 10, 0], -300, 300),
    rotation: triple(p.rotation, [0, 0, 0], -360, 360),
    text: String(p.text || '').slice(0, 40),
  }));
  if (!parts.length) throw new AIError('other', "The AI helper didn't make any shapes. Try saying it a different way.");
  return { reply: String(r.reply || 'Here you go!').slice(0, 400), name: String(r.name || 'AI model').slice(0, 60), parts };
}

// ---------- photo to 3D (Hugging Face) ----------
const GRADIO = 'https://cdn.jsdelivr.net/npm/@gradio/client@2.9.0/dist/index.min.js';
const SIMPLIFIER = 'https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/meshopt_simplifier.js';
const SPACES = [
  { id: 'tencent/Hunyuan3D-2', extra: { caption: '' } },
  { id: 'tencent/Hunyuan3D-2.1', extra: {} },
];
const looksResting = msg => /quota|exceeded|zerogpu|gpu task|too many|rate limit|429/i.test(msg);

// Returns { positions, index } in mm, centered, sitting on the floor, longest side = sizeMM.
export async function photoTo3D(file, { seed = 1234, sizeMM = 50, onStatus = () => {} } = {}) {
  if (inLinkPage()) throw new AIError('other', "Photo to 3D can't work inside this claude.ai link, because it uses another AI website. It works in the full app on your own website (see PUT-IT-ONLINE.md). The Picture tab works here.");
  if (!navigator.onLine) throw new AIError('offline', 'Photo to 3D needs the internet. Connect and try again.');
  const { hfToken } = loadAISettings();
  onStatus('Getting the AI ready…');
  let gradio;
  try { gradio = await import(GRADIO); } catch { throw new AIError('offline', "Can't reach the AI helper. Check the internet and try again."); }
  let glbUrl = null, lastErr = null;
  for (const sp of SPACES) {
    try {
      onStatus('Sending your photo…');
      const client = await gradio.Client.connect(sp.id, hfToken ? { token: hfToken } : {});
      onStatus('The AI is building your shape… This can take up to a minute, and it may wait in line.');
      const res = await client.predict('/shape_generation', {
        ...sp.extra, image: gradio.handle_file(file),
        mv_image_front: null, mv_image_back: null, mv_image_left: null, mv_image_right: null,
        steps: 30, guidance_scale: 5, seed, octree_resolution: 256, check_box_rembg: true, num_chunks: 8000, randomize_seed: false,
      });
      const out = res?.data?.[0];
      glbUrl = out?.value?.url || out?.url;
      if (glbUrl) break;
      lastErr = new AIError('other', 'The AI helper sent back nothing.');
    } catch (err) {
      const msg = String(err?.message || err?.title || JSON.stringify(err) || '');
      console.warn(`Photo AI (${sp.id}) problem:`, msg);
      if (looksResting(msg)) throw new AIError('resting', RESTING + (hfToken ? '' : ' (An adult can add a free Hugging Face token in AI settings for more turns.)'));
      lastErr = err;
    }
  }
  if (!glbUrl) throw lastErr instanceof AIError ? lastErr : new AIError('busy', "The photo AI isn't working right now. Try again later.");

  onStatus('Downloading your shape…');
  const buf = await (await fetch(glbUrl, hfToken ? { headers: { Authorization: `Bearer ${hfToken}` } } : undefined)).arrayBuffer();
  onStatus('Making it lighter so the app stays fast…');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const gltf = await new GLTFLoader().parseAsync(buf, '');
  return await tidyMesh(gltf.scene, sizeMM);
}

// Join all pieces, weld, simplify to about 40,000 triangles, then size and center it.
export async function tidyMesh(root, sizeMM, targetTris = 40000) {
  root.updateMatrixWorld(true);
  const posList = [], idxList = [];
  let base = 0;
  root.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry;
    const p = g.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); posList.push(v.x, v.y, v.z); }
    if (g.index) for (let i = 0; i < g.index.count; i++) idxList.push(g.index.getX(i) + base);
    else for (let i = 0; i < p.count; i++) idxList.push(i + base);
    base += p.count;
  });
  if (!idxList.length) throw new AIError('other', 'The AI shape was empty. Try a different photo.');
  let positions = new Float32Array(posList);
  let index = new Uint32Array(idxList);
  try {
    const { MeshoptSimplifier: S } = await import(SIMPLIFIER);
    await S.ready;
    const remap = S.generatePositionRemap(positions, 3);
    index = index.map(i => remap[i]);
    if (index.length / 3 > targetTris) [index] = S.simplify(index, positions, 3, targetTris * 3, 0.01, ['Prune']);
  } catch (err) {
    console.warn('Could not simplify; using the full shape.', err);
  }
  // keep only used points
  const used = new Int32Array(positions.length / 3).fill(-1);
  const newPos = [];
  const newIdx = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const old = index[i];
    if (used[old] < 0) { used[old] = newPos.length / 3; newPos.push(positions[old * 3], positions[old * 3 + 1], positions[old * 3 + 2]); }
    newIdx[i] = used[old];
  }
  positions = new Float32Array(newPos);
  index = newIdx;
  // size and center: longest side = sizeMM, bottom on the floor
  const box = new THREE.Box3().setFromArray(positions);
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const s = sizeMM / Math.max(size.x, size.y, size.z, 1e-9);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = (positions[i] - c.x) * s;
    positions[i + 1] = (positions[i + 1] - c.y) * s;
    positions[i + 2] = (positions[i + 2] - c.z) * s;
  }
  return { positions, index, triangles: index.length / 3 };
}
