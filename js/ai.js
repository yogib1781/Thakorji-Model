// Talking to the free AI helpers.
// - Chat: free helpers that need no account, or Google Gemini if an adult adds a free key (saved only on this device).
// - Photo to 3D: Hunyuan3D on Hugging Face (free). Works without an account; a free token gives more turns.
import * as THREE from 'three';
import { inLinkPage, linkTool } from './linkpage.js';
import { cutOutMain } from './cutout.js';
import { carve, mainColor } from './carve.js';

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
export const AI_SHAPES = ['box', 'cylinder', 'sphere', 'cone', 'pyramid', 'roof', 'wedge', 'tube', 'torus', 'star', 'heart', 'text', 'curve'];
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    plan: { type: 'STRING', description: 'Think first: the most recognizable features, true proportions, and how parts connect.' },
    find_photo: { type: 'STRING', description: 'Only when asked to find or use a photo: words to search for' },
    smooth: { type: 'BOOLEAN', description: 'true for animals, plants and rounded things' },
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
          points: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'NUMBER' } }, description: 'Only for shape "curve": the [x, y, z] points it passes through' },
          radii: { type: 'ARRAY', items: { type: 'NUMBER' }, description: 'Only for shape "curve": thickness radius at each point' },
          mirror: { type: 'BOOLEAN', description: 'true = also make a twin at -z' },
        },
        required: ['shape'],
      },
    },
  },
  required: ['reply', 'name', 'parts'],
};

const SYSTEM = `You are the expert 3D sculptor inside "Thakorji Model", a design app for kids aged 10 to 16. People must recognize your model at once from its outline.

Space: millimeters, y is up, the floor is y = 0. Animals, people-like figures and vehicles face +x (their nose points to +x). Their left and right sides are +z and -z. Models are about 60 to 100 mm long.

Parts you can use:
- sphere: an egg or ball. "size" [x, y, z] can stretch it into bodies, heads, ears, petals, flat wings.
- curve: a smooth bendy tube. "points" is a list of [x, y, z] it passes through and "radii" is its thickness radius at each point, so it can taper. Best for necks, trunks, tails, legs, arms, horns, stems, handles, beaks, horns.
- box, cylinder (stands up along y), cone (point up), pyramid (point up), roof (triangle bar running front to back along z, peak up), wedge (ramp: tall at -x, low at +x), tube (hollow pipe standing up), torus (donut lying flat), star, heart (both lying flat), text (raised letters lying flat; "text" holds the words).
For all except curve: "size" is the final [width x, height y, depth z], "position" is the CENTER, "rotation" is [x, y, z] degrees. For beaks, horns, snouts, thorns and ears, use a curve that tapers instead of a turned cone.

How to make it good:
1. Think first. In "plan", write the real thing's most recognizable features, its true proportions, and where each part starts and ends, so parts overlap.
2. Set "smooth": true for animals, plants, food, and anything rounded: spheres and curves of the same color then melt together like clay. Set "smooth": false for buildings, furniture, machines, and blocky things.
3. Every part must sink 20 to 40% into its neighbor. Nothing floats. A leg starts inside the body and ends at the floor. A neck starts inside the chest and ends inside the head.
4. Use "mirror": true on a part at +z to get its twin at -z (legs, wings, eyes, ears, wheels). Don't write the twin yourself.
5. Use 8 to 30 parts. Include the details that make it recognizable: eyes (small dark spheres half sunk into the head), beak, ears, tail, feet, windows.
6. Use the real thing's colors. Keep one body color on all parts that should melt together, and other colors for details.
7. Use "hole": true for parts that cut away (the inside of a cup, a hole for a string).
8. Everything must suit kids aged 10 to 16: no weapons, violence, scary or gross things, or romance. If asked for that, kindly make the closest friendly version instead and say so in "reply", without lecturing.
9. If the request changes the last model, return the WHOLE new model.
10. Write "reply" in simple words a 10-year-old understands.

Finding photos: if the person asks you to find, look up, search for, or use a photo or picture, don't make parts. Answer with "find_photo": 1 to 4 English words naming ONE thing to search for (never a person), "parts": [], and a short "reply". The app shows photos to choose from. For normal requests, leave "find_photo" out.

Example, "a cat": {"plan":"Sitting cat: pear body, round head, two pointy ears, long tail curling around, front legs straight to the floor.","reply":"Here is a sitting cat with a curly tail!","name":"Sitting cat","smooth":true,"parts":[{"shape":"sphere","color":"#f29b38","size":[38,36,32],"position":[-6,17,0]},{"shape":"sphere","color":"#f29b38","size":[26,38,26],"position":[4,30,0]},{"shape":"sphere","color":"#f29b38","size":[26,23,27],"position":[11,54,0]},{"shape":"curve","color":"#f29b38","points":[[9,34,7],[14,18,7],[15,4,7]],"radii":[6,4.5,4],"mirror":true},{"shape":"sphere","color":"#f29b38","size":[14,8,10],"position":[18,4,7],"mirror":true},{"shape":"sphere","color":"#f29b38","size":[26,20,14],"position":[-4,11,12],"mirror":true},{"shape":"curve","color":"#f29b38","points":[[8,60,8],[8,68,10],[8,73,11]],"radii":[5,3,0.8],"mirror":true},{"shape":"curve","color":"#f29b38","points":[[-20,8,0],[-32,5,10],[-26,5,24],[-8,5,27]],"radii":[4.5,4,3.5,3]},{"shape":"sphere","color":"#ffffff","size":[12,9,14],"position":[21,50,0]},{"shape":"sphere","color":"#222222","size":[4,6,4],"position":[22,58,6],"mirror":true},{"shape":"sphere","color":"#e2738a","size":[4,3,5],"position":[26.5,53,0]}]}`;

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
  { name: 'Kilo', url: 'https://api.kilo.ai/api/gateway/chat/completions', models: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'kilo-auto/free', 'openrouter/free'] }, // strongest builder first
  { name: 'Pollinations', url: 'https://text.pollinations.ai/openai', models: ['openai-fast'] },
  { name: 'LLM7', url: 'https://api.llm7.io/v1/chat/completions', models: ['gpt-oss:20b', 'gemma4:31b'] },
];
const FREE_FORMAT = `
Answer with ONLY one JSON object (no other words, no code fences), with the keys in this order: "plan", "reply", "name", "smooth", "parts" (and "find_photo" only when asked for a photo). Write plain numbers, not sums.`;
const SECONDS = 120; // the strong helpers think before they build

// Pull the JSON object out, even if the AI wrapped it in other words.
function findJSON(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

// Like fetch, but a short hiccup in the internet (or a helper saying "too busy right now") gets another go.
async function steadyFetch(url, options) {
  for (let go = 0; ; go++) {
    let res = null, problem = null;
    try { res = await fetch(url, options); } catch (err) { problem = err; }
    const hiccup = problem ? problem.name !== 'AbortError' : res.status >= 500;
    if (!hiccup || go >= (problem ? 3 : 1) || options.signal?.aborted) { if (problem) throw problem; return res; }
    await new Promise(done => setTimeout(done, 1500 * (go + 1)));
  }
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
        const res = await steadyFetch(helper.url, {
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

// Look at a found photo and build its main item from shapes (used when the photo-to-3D AI is out of free turns).
const SPARE_EYES = 'gemma4:31b'; // can see photos too, and lives at another company, so both are rarely down together
const PHOTO_HELPERS = ['nvidia/nemotron-3.5-super-vl:free', 'openrouter/free', SPARE_EYES];
const homeOf = model => (model === SPARE_EYES ? FREE_HELPERS[2].url : FREE_HELPERS[0].url);
// name: what it is, if we know ('' = we don't).
export async function shapesFromPhoto(file, name) {
  const s = loadAISettings();
  const url = await smallPicture(file, 448);
  const text = `Build the main item in this photo${name ? ` (${name})` : ''}. Ignore the background. Match its pose, proportions and colors.`;
  if (s.geminiKey) {
    try {
      const model = s.model || await pickModel(s.geminiKey);
      return readRecipe(await gfetch(`${model}:generateContent`, s.geminiKey, {
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text }, { inlineData: { mimeType: 'image/jpeg', data: url.split(',')[1] } }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.6 },
      }));
    } catch (err) { console.warn('Gemini could not use the photo:', err); }
  }
  for (const model of PHOTO_HELPERS) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), SECONDS * 1000);
    try {
      const res = await steadyFetch(homeOf(model), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: stop.signal,
        body: JSON.stringify({ model, temperature: 0.6, messages: [
          { role: 'system', content: SYSTEM + '\n' + FREE_FORMAT },
          { role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url } }] },
        ] }),
      });
      if (!res.ok) throw new Error(`${model} ${res.status}`);
      const recipe = cleanRecipe(findJSON((await res.json())?.choices?.[0]?.message?.content));
      if (recipe.parts.length) return recipe;
    } catch (err) { console.warn('Photo helper:', err); }
    finally { clearTimeout(timer); }
  }
  // Nobody could see the photo: build it from its name.
  if (!name) throw new AIError('busy', 'The free photo helpers are very busy right now. Try again in a few minutes.');
  return askForModel([{ role: 'user', text: `Build this: ${name}` }]);
}

// A small copy of a picture, as text that can be sent along with a question.
async function smallPicture(file, max) {
  const img = await createImageBitmap(file), k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  return c.toDataURL('image/jpeg', 0.85);
}

// ---------- talking about a photo ----------
const TALK = `You help a kid (age 10 to 16) change a 3D shape made from a photo, inside a 3D design app. Read what they say and answer with ONLY one JSON object. Put in only the keys you need:
- "reply": one or two short friendly sentences in simple words saying what you did. Always include it. Never say you did something these keys can't do.
- "item": a few words naming another thing in the photo, when they name a different thing to use than the one in use now ("use the cup" means "item": "the cup"). It works even if you can't see the photo.
- "again": true, only when they say the shape looks wrong or want a new try at it.
- "undo": true, only when they want to go back to how it was before.
- "then": only together with "item", "again" or "make": any other changes they asked for, in words, to do afterwards.
- "color": "#rrggbb", the new color of the main shape.
- "size": [width x, height y, depth z] in mm, the new size of the main shape. Keep the same proportions unless they ask for wider, flatter, taller and so on. "Bigger" means about 1.5 times.
- "turn": [x, y, z] degrees to turn everything. y = 90 turns it to its left, x = 90 tips it onto its face.
- "parts": extra pieces to add on, or holes to cut. If there already are extra pieces, write the WHOLE new list, with the old ones to keep. [] takes them all away.
If they only ask a question, just "reply". If what they want can't be done with these keys (like opening its mouth or moving a leg), say so kindly in "reply" and offer something close.
Everything must suit ages 10 to 16: no weapons, violence, scary or gross things, or romance. If asked, do the closest friendly version without lecturing.

Space: millimeters. x goes right and y goes up, just like in the photo. z comes out of the photo toward you. The main shape is centered at x = 0, z = 0 and stands on the floor, y = 0.
Each piece in "parts" is one of:
- {"shape":"sphere","color":"#rrggbb","size":[x,y,z],"position":[x,y,z]} an egg or ball; position is its center.
- {"shape":"curve","color":"#rrggbb","points":[[x,y,z],...],"radii":[r,...]} a bendy tube, with its thickness radius at each point.
- {"shape":"box" or "cylinder" or "cone" or "pyramid" or "tube" or "torus" or "star" or "heart" or "text","color":"#rrggbb","size":[x,y,z],"position":[x,y,z],"rotation":[x,y,z]} Cylinder, cone, pyramid and tube stand up along y. Torus, star, heart and text lie flat; rotation [90,0,0] makes them stand and face the viewer, and then "size" is still [width, thickness, height] from before turning. Text also needs "text":"the words".
- add "hole": true to any piece to cut it out of the shape instead.
Pieces must sink a little into the main shape, never float. Use the photo and the measurements to find the right spot and size. A hat sits on top of the HEAD, about as wide as the head: use the highest spots to find x, y and z there. A stand is a wide flat box or cylinder just under the shape, with its center below y = 0. A keychain hole is a thin cylinder turned [90,0,0], close to the top edge, longer than the shape is deep so it goes all the way through.
Example, a gold crown on a head whose top is at x 5, y 40, z 1 and that is 18 wide: "parts":[{"shape":"tube","color":"#ffc107","size":[16,6,16],"position":[5,41,1]},{"shape":"cone","color":"#ffc107","size":[4,6,4],"position":[12,46,1]},{"shape":"cone","color":"#ffc107","size":[4,6,4],"position":[-2,46,1]},{"shape":"cone","color":"#ffc107","size":[4,6,4],"position":[5,46,8]},{"shape":"cone","color":"#ffc107","size":[4,6,4],"position":[5,46,-6]}]`;

// Ask the free helpers one question. The next one joins in if the last is slow or fails; the first good answer wins.
async function firstAnswer(system, text, url, check, join = 15000) {
  const eyes = ['nvidia/nemotron-3.5-super-vl:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'openrouter/free', SPARE_EYES];
  // The others can't see pictures, but they know the shape's measurements.
  const list = system ? [eyes[0], 'kilo-auto/free', 'nvidia/nemotron-3.5-lightning:free', eyes[2], eyes[1], eyes[3]] : eyes;
  const stop = new AbortController();
  let limited = false, unplugged = true;
  const one = async model => {
    const res = await steadyFetch(homeOf(model), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: stop.signal,
      body: JSON.stringify({ model, temperature: 0.3, response_format: { type: 'json_object' }, messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: eyes.includes(model) && url ? [{ type: 'text', text }, { type: 'image_url', image_url: { url } }] : text },
      ] }),
    });
    unplugged = false;
    if (res.status === 429 || res.status === 402) limited = true;
    if (!res.ok) throw new Error(`${model} ${res.status}`);
    return check(findJSON((await res.json())?.choices?.[0]?.message?.content));
  };
  const timer = setTimeout(() => stop.abort(), SECONDS * 1000);
  try {
    return await new Promise((good, bad) => {
      let next = 0, open = 0, wait;
      const go = () => {
        clearTimeout(wait);
        if (next >= list.length) { if (!open) bad(new Error('no answer')); return; }
        open++;
        one(list[next++]).then(good, err => { open--; if (stop.signal.aborted) { bad(err); return; } console.warn('Photo talk:', err); go(); });
        wait = setTimeout(go, join);
      };
      stop.signal.addEventListener('abort', () => clearTimeout(wait));
      go();
    });
  } catch {
    if (!navigator.onLine) throw new AIError('offline', 'Talking needs the internet. Connect and try again.');
    if (limited) throw new AIError('resting', 'The AI helper is resting. The free helpers used up their turns for now. Try again in a few minutes.');
    if (unplugged) throw new AIError('offline', "I can't reach the AI helpers. Check the internet, then press Send again.");
    throw new AIError('busy', 'The free AI helpers are very busy right now. Try again in a minute.');
  } finally {
    clearTimeout(timer);
    stop.abort(); // the others can stop now
  }
}
async function askAboutPhoto(system, text, url, check) {
  const s = loadAISettings();
  if (s.geminiKey) {
    try {
      const data = await gfetch(`${s.model || await pickModel(s.geminiKey)}:generateContent`, s.geminiKey, {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: [{ role: 'user', parts: [{ text }, { inlineData: { mimeType: 'image/jpeg', data: url.split(',')[1] } }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
      });
      return check(findJSON((data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('')));
    } catch (err) { console.warn('Gemini could not help with the photo:', err); }
  }
  return firstAnswer(system, text, url, check);
}
const NOT_IN_LINK = "Photo to 3D can't work inside this claude.ai link, because it uses another AI website. It works in the full app on your own website. The Picture tab works here.";

// What does the kid want? words + how the shape is now -> a checked list of changes.
export async function talkAboutPhoto(file, about, words) {
  if (inLinkPage()) throw new AIError('link', NOT_IN_LINK);
  return askAboutPhoto(TALK, `${about}\n\nThe kid says: ${words}`, await smallPicture(file, 640), r => {
    if (!r || typeof r !== 'object') throw new Error('not an answer');
    const say = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    if (/[{}[\]]|\b(parts|shape|color)['"]?\s*:/.test(String(r.reply || ''))) throw new Error('jumbled answer'); // code ended up in the message
    const list = (v, ok) => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(+n)) && ok(v);
    const out = { reply: say(r.reply, 400), item: say(r.item, 60), then: say(r.then, 300) };
    for (const k of ['again', 'undo', 'make', 'change']) out[k] = r[k] === true;
    if (HEX.test(r.color || '')) out.color = r.color;
    if (list(r.size, v => v.every(n => +n > 0))) out.size = triple(r.size, [50, 50, 50], 1, 300);
    if (list(r.turn, v => v.some(n => +n % 360))) out.turn = triple(r.turn, [0, 0, 0], -360, 360);
    if (Array.isArray(r.parts)) {
      out.parts = cleanParts(r.parts).map(p => (p.color ? p : { ...p, color: '#ffc107' }));
      if (r.parts.length && !out.parts.length) throw new Error('mixed-up parts');
    }
    if (!out.reply) {
      if (Object.keys(out).every(k => !out[k])) throw new Error('empty answer');
      out.reply = 'Done!';
    }
    return out;
  });
}

// Find one thing in the photo by its name -> a smaller photo around it, or null if it isn't there.
export async function findInPhoto(file, words) {
  const text = `Find this in the photo: "${words.replace(/["\n]/g, ' ')}". Answer with only JSON: {"found": true, "box": [x0, y0, x1, y1]} where the box fits tightly around all of it. x goes from 0 (left edge) to 1000 (right edge), y from 0 (top) to 1000 (bottom). If it is not in the photo: {"found": false}`;
  const box = await askAboutPhoto('', text, await smallPicture(file, 800), r => {
    if (r?.found === false) return null;
    const b = (Array.isArray(r?.box) ? r.box : []).map(v => Math.min(1000, Math.max(0, +v)));
    if (b.length !== 4 || !b.every(Number.isFinite) || b[2] - b[0] < 5 || b[3] - b[1] < 5) throw new Error('no box');
    return b;
  });
  if (!box) return null;
  const img = await createImageBitmap(file);
  const [x0, y0, x1, y1] = box.map((v, i) => v / 1000 * (i % 2 ? img.height : img.width));
  const pad = 0.04 * Math.max(x1 - x0, y1 - y0);
  const x = Math.max(0, x0 - pad), y = Math.max(0, y0 - pad), w = Math.min(img.width, x1 + pad) - x, h = Math.min(img.height, y1 + pad) - y;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
  img.close?.();
  const blob = await new Promise(done => c.toBlob(done, 'image/png'));
  return new File([blob], 'item.png', { type: 'image/png' });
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
  const reply = String(r?.reply || 'Here you go!').slice(0, 400);
  const findPhoto = typeof r?.find_photo === 'string' ? r.find_photo.trim().slice(0, 60) : '';
  const parts = cleanParts(r?.parts);
  if (findPhoto && !parts.length) return { reply, name: findPhoto, findPhoto, parts };
  if (!parts.some(p => !p.hole)) throw new AIError('other', "The AI helper didn't make any shapes. Try saying it a different way.");
  return { reply, name: String(r.name || 'AI model').slice(0, 60), smooth: !!r.smooth, parts };
}
const num = (v, d, lo, hi) => (v !== null && v !== '' && Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const triple = (a, d, lo, hi) => [0, 1, 2].map(i => num(Array.isArray(a) ? a[i] : undefined, d[i], lo, hi));
const HEX = /^#[0-9a-f]{6}$/i;
function cleanParts(list) {
  const parts = [];
  for (const p of (Array.isArray(list) ? list : []).slice(0, 40)) {
    if (!AI_SHAPES.includes(p?.shape)) continue;
    const part = { shape: p.shape, hole: !!p.hole, mirror: !!p.mirror, color: HEX.test(p.color || '') ? p.color : null };
    if (p.shape === 'curve') {
      const points = (Array.isArray(p.points) ? p.points : []).slice(0, 14).map(q => triple(q, [0, 0, 0], -300, 300))
        .filter((q, i, all) => !i || q.some((v, k) => Math.abs(v - all[i - 1][k]) > 0.01));
      if (points.length < 2) continue;
      const given = Array.isArray(p.radii) && p.radii.length ? p.radii : [5];
      Object.assign(part, { points, radii: points.map((_, i) => num(given[Math.min(i, given.length - 1)], 5, 0.5, 100)) });
    } else {
      Object.assign(part, {
        size: triple(p.size, [20, 20, 20], 0.5, 300), position: triple(p.position, [0, 10, 0], -300, 300),
        rotation: triple(p.rotation, [0, 0, 0], -360, 360), text: String(p.text || '').slice(0, 40),
      });
    }
    // A cone lying on its side: helpers often give the size as it looks AFTER turning, which squashes it.
    if ((p.shape === 'cone' || p.shape === 'pyramid') && part.size) {
      const turned = a => Math.abs(Math.abs(part.rotation[a]) - 90) < 20, [w, h, d] = part.size;
      if (turned(2) && w > h * 1.3) part.size = [h, w, d];
      else if (turned(0) && d > h * 1.3) part.size = [w, d, h];
    }
    // something right in the middle has no twin
    if (part.mirror && (part.points ? part.points.every(q => Math.abs(q[2]) < 0.2) : Math.abs(part.position[2]) < 0.2)) part.mirror = false;
    parts.push(part);
  }
  return parts;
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
// Cut the main item out first, so the AI never sees the rest of the photo. Falls back to the whole photo.
export async function mainItem(file) {
  let timer;
  const tooSlow = new Promise((_, no) => { timer = setTimeout(() => no(new Error('too slow')), 45000); }); // weak internet: don't wait forever
  try { return await Promise.race([cutOutMain(file), tooSlow]); }
  catch (err) { console.warn('Could not cut out the main item:', err); return null; }
  finally { clearTimeout(timer); }
}

// cut: the cut-out from mainItem() (null: let the 3D AI remove the background itself)
export async function photoTo3D(file, { cut = null, seed = 1234, sizeMM = 50, onStatus = () => {} } = {}) {
  if (inLinkPage()) throw new AIError('link', NOT_IN_LINK);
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
        ...sp.extra, image: gradio.handle_file(cut || file),
        mv_image_front: null, mv_image_back: null, mv_image_left: null, mv_image_right: null,
        steps: 30, guidance_scale: 5, seed, octree_resolution: 256, check_box_rembg: !cut, num_chunks: 8000, randomize_seed: false,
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

// Photo -> a real 3D shape. The big photo AI goes first. It gives everyone on one internet connection just a few turns
// a day, so when it can't, our own sculptor carves the shape in the browser, which has no limit.
// Returns { positions, index, color, carved } or, only if there's no clear item to carve, { recipe }.
export async function sculptPhoto(file, { cut = null, seed = 1234, name = '', onStatus = () => {} } = {}) {
  const color = cut ? await mainColor(cut).catch(() => null) : null;
  try {
    return { ...(await photoTo3D(file, { cut, seed, onStatus })), color, carved: false };
  } catch (err) {
    if (err?.kind === 'gone' || err?.kind === 'link' || (err?.kind === 'offline' && !cut)) throw err;
    console.warn('Photo AI:', err);
  }
  if (cut) {
    try {
      const plump = seed === 1234 ? 1 : 0.7 + (seed % 100) / 130; // "Try again" makes it a little thinner or thicker
      const made = await tidyMesh(await carve(cut, { plump, onStatus }), 50);
      return { ...made, color, carved: true };
    } catch (err) {
      if (err?.kind === 'gone') throw err;
      console.warn('Carving:', err);
      if (!navigator.onLine) throw new AIError('offline', 'The sculptor needs the internet the first time. Connect and try again.');
    }
  }
  onStatus("I couldn't find one clear item to sculpt, so I'm looking at the photo and building it from shapes. This can take a minute or two…");
  return { recipe: await shapesFromPhoto(cut || file, name) };
}

// Drop little floating crumbs: keep the biggest piece and any others at least a twentieth of its size.
function mainPieces(index) {
  const team = new Map();
  const boss = i => { let r = i; while ((team.get(r) ?? r) !== r) r = team.get(r); while (i !== r) { const n = team.get(i) ?? i; team.set(i, r); i = n; } return r; };
  for (let i = 0; i < index.length; i += 3) { const a = boss(index[i]); team.set(boss(index[i + 1]), a); team.set(boss(index[i + 2]), a); }
  const count = new Map();
  for (let i = 0; i < index.length; i += 3) { const b = boss(index[i]); count.set(b, (count.get(b) || 0) + 1); }
  const big = Math.max(...count.values());
  return index.filter((_, i) => count.get(boss(index[i - (i % 3)])) * 20 >= big);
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
  index = mainPieces(index);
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
