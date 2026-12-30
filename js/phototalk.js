// Talking to the photo-to-3D helper: what the shape is like right now, and how each change is made.
// A "state" is one version of the shape, so going back is just picking the version before:
//   { positions, index, color, parts, q }   made by the photo-to-3D AI ("q" is how far it has been turned)
import * as THREE from 'three';
import { recipeToObjects } from './sculpt.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const deg = THREE.MathUtils.degToRad, r1 = v => Math.round(v * 10) / 10;

export function sizeOf(positions) {
  return new THREE.Box3().setFromArray(positions).getSize(V()).toArray();
}

// A brand-new shape from the photo AI, standing on the floor.
export function newState({ positions, index }, color) {
  positions = positions.slice();
  settle(positions, []);
  return { positions, index, color, parts: [], q: new THREE.Quaternion() };
}

// Tell the helper about the shape in words and numbers, so it knows where the head or the top is.
export function describe(state, notes = []) {
  const said = notes.length ? `\nEarlier in this talk:\n${notes.join('\n')}` : '';
  if (!state) {
    return `Nothing is made yet. If they want it made now, answer with "make": true. If they also ask for changes, put those in "then" in words. Don't use "size", "turn" or "parts" yet.${said}`;
  }
  const { positions: p } = state, [w, h, d] = sizeOf(p);
  const cols = 9, rows = 8;
  const top = Array.from({ length: cols }, () => [-Infinity, 0]);
  const band = Array.from({ length: rows }, () => [Infinity, -Infinity, Infinity, -Infinity]);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const c = Math.min(cols - 1, Math.max(0, Math.floor((x / w + 0.5) * cols)));
    if (y > top[c][0]) top[c] = [y, z];
    const b = band[Math.min(rows - 1, Math.max(0, Math.floor(y / h * rows)))];
    b[0] = Math.min(b[0], x); b[1] = Math.max(b[1], x); b[2] = Math.min(b[2], z); b[3] = Math.max(b[3], z);
  }
  const tops = top.map(([y, z], i) => (y > -Infinity ? `x ${r1(((i + 0.5) / cols - 0.5) * w)}: y ${r1(y)}, z ${r1(z)}` : '')).filter(Boolean).join(' | ');
  const bands = band.map((b, i) => (b[0] < Infinity ? `y ${r1((i + 0.5) * h / rows)}: x ${r1(b[0])} to ${r1(b[1])}, z ${r1(b[2])} to ${r1(b[3])}` : '')).filter(Boolean).join(' | ');
  const turned = Math.abs(state.q.w) < 0.999 ? '\nIt has been turned since the photo, so trust these numbers and not the photo.' : '';
  return `Main shape: ${r1(w)} wide (x), ${r1(h)} high (y), ${r1(d)} deep (z) mm, color ${state.color}.${turned}
Its highest spots from left to right: ${tops}
How wide it is at each height: ${bands}
Extra pieces now: ${JSON.stringify(state.parts)}${said}`;
}

// Stand the shape on the floor in the middle again, and move the extra pieces along with it.
function settle(positions, parts) {
  const box = new THREE.Box3().setFromArray(positions), c = box.getCenter(V());
  const by = [-c.x, -box.min.y, -c.z];
  for (let i = 0; i < positions.length; i++) positions[i] += by[i % 3];
  const move = q => q.map((v, k) => v + by[k]);
  return parts.map(p => ({ ...p, ...(p.points ? { points: p.points.map(move) } : { position: move(p.position) }) }));
}

// state + what the helper wants changed -> the new state (the old one stays as it was)
export function applyChange(state, change) {
  let { positions, parts, q } = state;
  if (change.size) {
    const now = sizeOf(positions), k = change.size.map((v, i) => v / (now[i] || 1));
    positions = positions.map((v, i) => v * k[i % 3]);
    const even = Math.cbrt(k[0] * k[1] * k[2]), move = p => p.map((v, i) => v * k[i]);
    parts = parts.map(p => (p.points ? { ...p, points: p.points.map(move), radii: p.radii.map(r => r * even) }
      : { ...p, position: move(p.position), size: p.size.map(v => v * even) }));
  }
  if (change.parts) parts = change.parts;
  if (change.turn) {
    const t = new THREE.Quaternion().setFromEuler(new THREE.Euler(...change.turn.map(deg)));
    const move = p => V(...p).applyQuaternion(t).toArray();
    positions = positions.slice();
    const v = V();
    for (let i = 0; i < positions.length; i += 3) v.fromArray(positions, i).applyQuaternion(t).toArray(positions, i);
    parts = parts.map(p => {
      if (p.points) return { ...p, points: p.points.map(move) };
      const own = new THREE.Quaternion().setFromEuler(new THREE.Euler(...p.rotation.map(deg))).premultiply(t);
      const e = new THREE.Euler().setFromQuaternion(own);
      return { ...p, position: move(p.position), rotation: [e.x, e.y, e.z].map(THREE.MathUtils.radToDeg) };
    });
    parts = settle(positions, parts);
    q = t.multiply(q);
  }
  return { ...state, positions, parts, q, color: change.color || state.color };
}

// A fresh try at the same thing keeps the size, color, turn and extra pieces you already chose.
export function freshTry(old, made) {
  if (!old?.positions) return made;
  const now = sizeOf(made.positions);
  const v = V(), positions = made.positions.slice();
  for (let i = 0; i < positions.length; i += 3) v.fromArray(positions, i).applyQuaternion(old.q).toArray(positions, i);
  const k = Math.max(...sizeOf(old.positions)) / Math.max(...now);
  for (let i = 0; i < positions.length; i++) positions[i] *= k;
  settle(positions, []);
  return { ...made, positions, color: old.color, parts: old.parts, q: old.q };
}

// state -> shapes for the build plate. toMesh(data, color) makes the main shape's object.
export function stateToObjects(state, name, toMesh) {
  const half = sizeOf(state.positions)[1] / 2;
  const main = toMesh({ positions: state.positions.map((v, i) => (i % 3 === 1 ? v - half : v)), index: state.index }, name); // shapes turn around their own middle
  main.color = state.color;
  if (!state.parts.length) return [main];
  const { objs, lift } = recipeToObjects({ name: 'Extra piece', smooth: true, parts: state.parts }, state);
  main.pos[1] += lift;
  return [main, ...objs];
}

// ---------- easy requests the app understands by itself: instant, and no internet needed ----------
const COLORS = {
  red: '#e53935', orange: '#fb8c00', yellow: '#fdd835', green: '#43a047', blue: '#1e88e5', purple: '#8e24aa', violet: '#8e24aa', pink: '#ec407a',
  brown: '#795548', black: '#212121', white: '#fafafa', gray: '#9e9e9e', grey: '#9e9e9e', gold: '#ffc107', golden: '#ffc107', silver: '#c0c7ce',
  bronze: '#b08d57', tan: '#d2b48c', beige: '#e8dcc0', cream: '#fff3d6', turquoise: '#26c6da', teal: '#00897b', cyan: '#00bcd4', navy: '#1a237e',
  maroon: '#7b1f2b', lime: '#c0ca33', saffron: '#f4a024', 'light blue': '#81d4fa', 'sky blue': '#64b5f6', 'dark blue': '#0d47a1',
  'light green': '#aed581', 'dark green': '#1b5e20', 'light pink': '#f8bbd0', 'hot pink': '#ff4081', 'dark red': '#b71c1c', 'bright red': '#f44336',
};
const TIMES = { twice: 2, double: 2, 'two times': 2, '2 times': 2, '2x': 2, 'three times': 3, '3 times': 3, '3x': 3, triple: 3, half: 0.5 };
const STRETCH = { bigger: [1, 1, 1], larger: [1, 1, 1], smaller: [-1, -1, -1], tinier: [-1, -1, -1], taller: [0, 1, 0], higher: [0, 1, 0], shorter: [0, -1, 0], flatter: [0, -1, 0], wider: [1, 0, 0], narrower: [-1, 0, 0], thicker: [0, 0, 1], thinner: [0, 0, -1] };

// words -> the same kind of wish the AI helper gives, or null when the words need real thinking
export function easyWish(words, state) {
  const text = ` ${words.toLowerCase().replace(/[’']/g, "'")} `.replace(/[.!?]/g, ' ').replace(/\b(please|can you|could you|now|just|ok|okay|i want you to)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(undo|undo (that|it|this)|go back|put it back|change it back)$/.test(text)) return { undo: true, reply: 'I put it back to how it was before.' };
  if (/^(try|do it) (it )?again$/.test(text)) return { again: true, reply: 'Here is a fresh try!' };
  if (!state && /^((make|build|do) (it|this)( in)?( 3d)?|make (the|a) 3d shape|yes|yeah|yep|go)$/.test(text)) return { make: true, reply: 'Here it is in 3D!' };
  // "use the cup, not the teapot", "pick the red car and make it blue", "the bear instead"
  const pick = text.match(/^(?:use|pick|choose|only use|use only|make only|no,? use) (?:the|that|this) ([a-z0-9 -]+?)(?: instead)?(?:,? (?:and )?not (?:the|that|this) [a-z0-9 -]+?)?(?:,? (?:and then|and|then) ((?:make|paint|put|add|turn|give|cut|color) .+))?$/)
    || text.match(/^(?:the|that) ([a-z0-9 -]+) instead$/);
  if (pick && !/\b(photo|picture|shape|same|colou?r|size|one|and|to)\b/.test(pick[1])) return { item: `the ${pick[1]}`, then: pick[2] || '', reply: `Here is the ${pick[1]}!` };
  if (!state?.positions) return null;
  const start = sizeOf(state.positions);
  let size = start, color = null, turn = null;
  for (let part of text.split(/\s*(?:(?:,|\band\b|\bthen\b)\s*)+/)) {
    part = part.replace(/^(make|paint|color|colour|turn|change|rotate|spin) (it|this) (to |into )?|^make (it|this)$/, (all, verb) => (/turn|rotate|spin/.test(verb || '') ? 'turn ' : '')).trim();
    let m;
    const plain = part.replace(/^turn /, '');
    if (Object.hasOwn(COLORS, plain)) color = COLORS[plain];
    else if ((m = part.match(/^turn (around|left|right)$/)) && !turn) turn = [0, { around: 180, left: -90, right: 90 }[m[1]], 0];
    else if ((m = part.match(/^(twice|double|two times|2 times|2x|three times|3 times|3x|triple|half)( as (big|large)| the size| its size| bigger)?$/))) size = size.map(v => v * TIMES[m[1]]);
    else if ((m = part.match(/^(a little|a bit|a little bit|slightly|much|a lot|way)? ?([a-z]+)$/)) && Object.hasOwn(STRETCH, m[2])) {
      const by = !m[1] ? 1.4 : /little|bit|slight/.test(m[1]) ? 1.15 : 2;
      size = size.map((v, i) => v * by ** STRETCH[m[2]][i]);
    } else if ((m = part.match(/^(\d+(?:\.\d+)?) ?(mm|millimeters?|cm|centimeters?|in|inch|inches) (tall|high|wide|long|deep|big)$/))) {
      const mm = +m[1] * (m[2][0] === 'm' ? 1 : m[2][0] === 'c' ? 10 : 25.4);
      const now = /tall|high/.test(m[3]) ? size[1] : m[3] === 'wide' ? size[0] : m[3] === 'deep' ? size[2] : Math.max(...size);
      if (!mm) return null;
      size = size.map(v => v * mm / now);
    } else return null;
  }
  const most = Math.max(...size), least = Math.min(...size);
  if (most > 300) return { reply: `That would be ${Math.round(most)} mm long, and the biggest I can make is 300 mm. Try a smaller size.` };
  if (least < 1) return { reply: "That would be too tiny to make. Try a bigger size." };
  const done = [];
  const wish = {};
  if (color) { wish.color = color; done.push('changed the color'); }
  if (size !== start) { wish.size = size; done.push(`made it ${size.map(v => Math.round(v)).join(' × ')} mm (wide × high × deep)`); }
  if (turn) { wish.turn = turn; done.push('turned it'); }
  return { ...wish, reply: `Done! I ${done.join(done.length > 2 ? ', ' : ' and ')}.` };
}

// "a swan" or "can you make me a swan?" -> "swan"; '' when it's longer than a short name
export function shortThing(words) {
  const thing = words.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/^(please )?((can|could) you )?((make|build|create|give|draw|sculpt|i want|want)( me)? )?((a|an|the|some) )?/, '').replace(/ please$/, '').trim();
  return thing && thing.split(' ').length <= 3 && !/^(it|this|that|bigger|smaller|undo)\b/.test(thing) ? thing : '';
}
// "a dog wearing a party hat" -> { thing: "dog", then: "add a party hat" }
export function withExtras(words) {
  const m = words.match(/^(.+?) (?:wearing|with) ((?:an? |the )?(?:[a-z]+ )?(?:hat|cap|crown|scarf|bow|bow tie|collar|stand|base)s?)[.!?]*$/i);
  return m ? { thing: shortThing(m[1]), then: `add ${m[2]}` } : { thing: shortThing(words), then: '' };
}
// Do these words change the shape we have ("give it a hat"), or ask for something new ("a dog")?
export function isChange(words, state) {
  const text = words.toLowerCase().replace(/^(please|now|ok|okay|can you|could you)\b[ ,]*/g, '');
  if (/\b(photo|picture|image)s?\b/.test(text)) return false;
  if (easyWish(words, state)) return true;
  return /^(add|put|remove|paint|cut|turn|spin|rotate|flip|stretch|color|colour)\b/.test(text)
    || /^(make|give|take|change|use|try)\b.*\b(it|its|this|that|them|him|her)\b/.test(text);
}
