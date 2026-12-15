// Sunlight mode: see your design in real sunshine, with real shadows.
// Two ways to aim the sun: two sliders, or a real city + date + time.
import * as THREE from 'three';

// ---------- where the sun is in the sky (astronomy math) ----------
const RAD = Math.PI / 180;
// Returns the sun's compass direction (0 = north, 90 = east) and height above the horizon, in degrees.
export function sunPosition(utcMs, lat, lon) {
  const n = utcMs / 86400000 + 2440587.5 - 2451545.0; // days since the year 2000
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const H = (gmst * 15 + lon) * RAD - ra; // how far the sun has moved past "straight south" (or north)
  const phi = lat * RAD;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H) * Math.cos(dec), Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(H));
  return { azimuth: (az / RAD + 360) % 360, elevation: el / RAD };
}

// ---------- clock time in a city ----------
const dtfCache = new Map();
function wallParts(tz, utcMs) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    dtfCache.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(utcMs))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
// How many minutes a city's clock is ahead of world time (it changes with daylight saving).
function tzOffsetMin(tz, utcMs) {
  const t = Math.floor(utcMs / 1000) * 1000;
  const p = wallParts(tz, t);
  return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - t) / 60000);
}
// City clock time → the real moment in world time.
export function cityTimeToUtc(dateStr, minutes, tz) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, 0, minutes);
  let utc = guess - tzOffsetMin(tz, guess) * 60000;
  const off2 = tzOffsetMin(tz, utc);
  utc = guess - off2 * 60000;
  return utc;
}
export function cityNow(tz) {
  const p = wallParts(tz, Date.now());
  const pad = v => String(v).padStart(2, '0');
  return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, minutes: p.h * 60 + p.mi };
}
// Sunrise and sunset (in city-clock minutes) by checking every 5 minutes of the day.
export function sunTimes(dateStr, place) {
  const step = 5, horizon = -0.833; // the sun looks risen a little early because air bends light
  let prev = null, rise = null, set = null, up = 0;
  for (let m = 0; m <= 1440; m += step) {
    const e = sunPosition(cityTimeToUtc(dateStr, m, place.tz), place.lat, place.lon).elevation - horizon;
    if (e > 0) up++;
    if (prev !== null) {
      if (prev <= 0 && e > 0 && rise === null) rise = m - step + (step * -prev) / (e - prev);
      if (prev > 0 && e <= 0 && set === null) set = m - step + (step * prev) / (prev - e);
    }
    prev = e;
  }
  return { rise, set, allDay: rise === null && set === null && up > 0, allNight: rise === null && set === null && up === 0 };
}
export function clockText(minutes) {
  const m = Math.round(minutes) % 1440;
  const h = Math.floor(m / 60), mi = m % 60;
  return `${h % 12 || 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const WORDS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const compassWord = deg => WORDS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

// ---------- cities (lat, lon, time zone) ----------
export const CITIES = [
  ['Ahmedabad, India', 23.03, 72.58, 'Asia/Kolkata'], ['Vadodara, India', 22.31, 73.18, 'Asia/Kolkata'],
  ['Surat, India', 21.17, 72.83, 'Asia/Kolkata'], ['Rajkot, India', 22.30, 70.80, 'Asia/Kolkata'],
  ['Gandhinagar, India', 23.22, 72.65, 'Asia/Kolkata'], ['Mumbai, India', 19.08, 72.88, 'Asia/Kolkata'],
  ['Delhi, India', 28.61, 77.21, 'Asia/Kolkata'], ['Bengaluru, India', 12.97, 77.59, 'Asia/Kolkata'],
  ['Chennai, India', 13.08, 80.27, 'Asia/Kolkata'], ['Kolkata, India', 22.57, 88.36, 'Asia/Kolkata'],
  ['Hyderabad, India', 17.39, 78.49, 'Asia/Kolkata'], ['Pune, India', 18.52, 73.86, 'Asia/Kolkata'],
  ['Jaipur, India', 26.91, 75.79, 'Asia/Kolkata'], ['Kathmandu, Nepal', 27.72, 85.32, 'Asia/Kathmandu'],
  ['Dubai, UAE', 25.20, 55.27, 'Asia/Dubai'], ['Singapore', 1.35, 103.82, 'Asia/Singapore'],
  ['Tokyo, Japan', 35.68, 139.69, 'Asia/Tokyo'], ['Beijing, China', 39.90, 116.40, 'Asia/Shanghai'],
  ['Sydney, Australia', -33.87, 151.21, 'Australia/Sydney'], ['Melbourne, Australia', -37.81, 144.96, 'Australia/Melbourne'],
  ['Auckland, New Zealand', -36.85, 174.76, 'Pacific/Auckland'], ['Nairobi, Kenya', -1.29, 36.82, 'Africa/Nairobi'],
  ['Johannesburg, South Africa', -26.20, 28.05, 'Africa/Johannesburg'], ['Cairo, Egypt', 30.04, 31.24, 'Africa/Cairo'],
  ['London, UK', 51.51, -0.13, 'Europe/London'], ['Leicester, UK', 52.64, -1.13, 'Europe/London'],
  ['Paris, France', 48.86, 2.35, 'Europe/Paris'], ['Berlin, Germany', 52.52, 13.40, 'Europe/Berlin'],
  ['Rome, Italy', 41.90, 12.50, 'Europe/Rome'], ['Reykjavik, Iceland', 64.15, -21.94, 'Atlantic/Reykjavik'],
  ['New York, USA', 40.71, -74.01, 'America/New_York'], ['Edison, New Jersey, USA', 40.52, -74.41, 'America/New_York'],
  ['Boston, USA', 42.36, -71.06, 'America/New_York'], ['Washington DC, USA', 38.90, -77.04, 'America/New_York'],
  ['Atlanta, USA', 33.75, -84.39, 'America/New_York'], ['Miami, USA', 25.76, -80.19, 'America/New_York'],
  ['Chicago, USA', 41.88, -87.63, 'America/Chicago'], ['Houston, USA', 29.76, -95.37, 'America/Chicago'],
  ['Dallas, USA', 32.78, -96.80, 'America/Chicago'], ['Denver, USA', 39.74, -104.99, 'America/Denver'],
  ['Phoenix, USA', 33.45, -112.07, 'America/Phoenix'], ['Los Angeles, USA', 34.05, -118.24, 'America/Los_Angeles'],
  ['San Francisco, USA', 37.77, -122.42, 'America/Los_Angeles'], ['Seattle, USA', 47.61, -122.33, 'America/Los_Angeles'],
  ['Anchorage, USA', 61.22, -149.90, 'America/Anchorage'], ['Honolulu, USA', 21.31, -157.86, 'Pacific/Honolulu'],
  ['Toronto, Canada', 43.65, -79.38, 'America/Toronto'], ['Vancouver, Canada', 49.28, -123.12, 'America/Vancouver'],
  ['Mexico City, Mexico', 19.43, -99.13, 'America/Mexico_City'], ['São Paulo, Brazil', -23.55, -46.63, 'America/Sao_Paulo'],
  ['Buenos Aires, Argentina', -34.60, -58.38, 'America/Argentina/Buenos_Aires'],
].map(([name, lat, lon, tz]) => ({ name, lat, lon, tz }));

// Look up any town with a free map service (no account needed).
export async function findPlaces(query) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=6&language=en&format=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('search failed ' + res.status);
  const data = await res.json();
  return (data.results || []).filter(r => r.timezone).map(r => ({
    name: [r.name, r.admin1, r.country].filter((v, i, a) => v && a.indexOf(v) === i).join(', '),
    lat: r.latitude, lon: r.longitude, tz: r.timezone,
  }));
}

// ---------- the sun in the 3D view ----------
const KEY = 'thakorji.sun.v1';
const LOW = new THREE.Color(0xffa860), HIGH = new THREE.Color(0xfff4e0);

export class SunMode {
  constructor(vp, toast) {
    this.vp = vp;
    this.toast = toast;
    this.active = false;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* ignore broken save */ }
    const myTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.s = {
      how: saved.how === 'real' ? 'real' : 'sliders',
      az: Number.isFinite(saved.az) ? saved.az : 135,
      el: Number.isFinite(saved.el) ? saved.el : 40,
      place: saved.place?.tz ? saved.place : CITIES.find(c => c.tz === myTz) || CITIES[0],
    };
    const now = cityNow(this.s.place.tz);
    this.date = now.date;
    this.minutes = Math.round(now.minutes / 5) * 5;

    // the sunlight itself, with shadows
    const sun = (this.light = new THREE.DirectionalLight(0xffffff, 0));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.25;
    sun.visible = false;
    vp.scene.add(sun, sun.target);

    // an invisible floor that only shows shadows
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000).rotateX(-Math.PI / 2),
      new THREE.ShadowMaterial({ opacity: 0.32, depthWrite: false }));
    this.floor.position.y = 0.03;
    this.floor.receiveShadow = true;
    this.floor.renderOrder = 0;
    this.floor.visible = false;
    vp.scene.add(this.floor);

    // a little sun in the sky, and N / E / S / W letters around the plate
    this.disc = new THREE.Mesh(new THREE.SphereGeometry(16, 24, 12), new THREE.MeshBasicMaterial({ color: 0xffc83a, fog: false }));
    this.disc.visible = false;
    vp.scene.add(this.disc);
    this.compass = new THREE.Group();
    const edge = 116;
    for (const [t, x, z] of [['N', 0, -edge], ['E', edge, 0], ['S', 0, edge], ['W', -edge, 0]]) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: letterTexture(t), depthWrite: false }));
      sp.position.set(x, 2, z);
      sp.scale.set(12, 12, 1);
      this.compass.add(sp);
    }
    this.compass.visible = false;
    vp.scene.add(this.compass);

    this.box = new THREE.Box3();
    this.sphere = new THREE.Sphere();
    vp.beforeRender.push(() => this.active && this.update());
    this.wirePanel();
  }

  // Which way the sunlight comes from right now.
  current() {
    if (this.s.how === 'sliders') return { azimuth: this.s.az, elevation: this.s.el };
    const p = this.s.place;
    return sunPosition(cityTimeToUtc(this.date, this.minutes, p.tz), p.lat, p.lon);
  }

  toggle() { this.active ? this.exit() : this.enter(); }
  enter() {
    if (this.active) return;
    this.active = true;
    const r = this.vp.renderer;
    if (!r.shadowMap.enabled) {
      r.shadowMap.enabled = true;
      r.shadowMap.type = THREE.PCFShadowMap; // soft-edged shadows in this version
      this.vp.scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => (m.needsUpdate = true)); });
    }
    this.saved = { hemi: this.vp.hemi.intensity, hemiColor: this.vp.hemi.color.getHex(), head: this.vp.headlamp.intensity };
    this.light.visible = this.floor.visible = this.disc.visible = this.compass.visible = true;
    document.body.classList.add('sun-on');
    document.getElementById('sun-panel').hidden = false;
    document.querySelector('[data-cmd="sun"]')?.classList.add('active');
    this.refreshPanel();
    this.vp.requestRender();
  }
  exit() {
    if (!this.active) return;
    this.active = false;
    this.light.visible = this.floor.visible = this.disc.visible = this.compass.visible = false;
    this.vp.hemi.intensity = this.saved.hemi;
    this.vp.hemi.color.setHex(this.saved.hemiColor);
    this.vp.headlamp.intensity = this.vp.headlampO.intensity = this.saved.head;
    document.body.classList.remove('sun-on');
    document.getElementById('sun-panel').hidden = true;
    document.querySelector('[data-cmd="sun"]')?.classList.remove('active');
    this.vp.requestRender();
  }

  // Runs just before each picture is drawn: aim the sun and fit its shadow box around the design.
  update() {
    const vp = this.vp;
    const { azimuth, elevation } = this.current();
    const up = elevation > 0;
    const dir = new THREE.Vector3(Math.sin(azimuth * RAD) * Math.cos(elevation * RAD), Math.sin(elevation * RAD), -Math.cos(azimuth * RAD) * Math.cos(elevation * RAD));

    // Shapes cast and catch shadows; see-through holes don't.
    vp.objectsRoot.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = !o.material.transparent; });

    this.box.setFromObject(vp.objectsRoot);
    if (this.box.isEmpty()) this.box.set(new THREE.Vector3(-20, 0, -20), new THREE.Vector3(20, 20, 20));
    this.box.min.y = Math.min(this.box.min.y, 0);
    this.box.getBoundingSphere(this.sphere);
    const c = this.sphere.center, rad = Math.max(this.sphere.radius, 10);

    const L = this.light, cam = L.shadow.camera;
    const back = rad + 400;
    L.target.position.copy(c);
    L.position.copy(c).addScaledVector(dir, back);
    const ext = rad * 1.05 + 2;
    cam.left = -ext; cam.right = ext; cam.top = ext; cam.bottom = -ext;
    cam.near = 1;
    cam.far = back + rad * 2 + (rad * 2) / Math.max(Math.sin(Math.max(elevation, 1) * RAD), 0.02);
    cam.updateProjectionMatrix();
    L.target.updateMatrixWorld();

    // Low sun = warm orange and weaker; high sun = bright white; night = no sun.
    const strength = up ? THREE.MathUtils.smoothstep(elevation, 0, 12) : 0;
    L.intensity = 2.8 * strength;
    L.color.copy(LOW).lerp(HIGH, THREE.MathUtils.smoothstep(elevation, 0, 35));
    vp.hemi.intensity = 0.45 + 0.75 * strength;
    vp.hemi.color.setHex(up ? 0xffffff : 0x9fb3d9);
    vp.headlamp.intensity = vp.headlampO.intensity = 0.25 + 0.15 * (1 - strength);
    this.floor.visible = up;

    this.disc.visible = elevation > -2;
    this.disc.position.copy(c).addScaledVector(dir, rad + 700); // far away, up in the sky
  }

  // ---------- the panel ----------
  wirePanel() {
    const $ = id => document.getElementById(id);
    this.el = {
      tabs: document.querySelectorAll('#sun-panel [data-how]'),
      sliders: $('sun-sliders'), real: $('sun-real'),
      az: $('sun-az'), azVal: $('sun-az-val'), el: $('sun-el'), elVal: $('sun-el-val'),
      city: $('sun-city'), date: $('sun-date'), time: $('sun-time'), timeVal: $('sun-time-val'),
      info: $('sun-info'), find: $('sun-find'), findBtn: $('sun-find-btn'), found: $('sun-found'),
    };
    const E = this.el;
    E.tabs.forEach(b => b.addEventListener('click', () => {
      if (b.dataset.how === this.s.how) return;
      if (b.dataset.how === 'sliders') { // start the sliders where the real sun is now
        const p = this.current();
        this.s.az = Math.round(p.azimuth);
        this.s.el = Math.round(Math.min(90, Math.max(0, p.elevation)));
      }
      this.s.how = b.dataset.how;
      this.changed();
    }));
    E.az.addEventListener('input', () => { this.s.az = +E.az.value; this.changed(); });
    E.el.addEventListener('input', () => { this.s.el = +E.el.value; this.changed(); });
    E.city.addEventListener('change', () => {
      const list = this.cityList();
      const p = list[+E.city.value];
      if (p) this.setPlace(p);
    });
    E.date.addEventListener('change', () => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(E.date.value)) { this.date = E.date.value; this.changed(); }
      else { E.date.value = this.date; this.toast('Please pick a whole date.'); }
    });
    E.time.addEventListener('input', () => { this.minutes = +E.time.value; this.changed(); });
    const search = () => this.search();
    E.findBtn.addEventListener('click', search);
    E.find.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') search(); });
    document.getElementById('sun-close').addEventListener('click', () => this.exit());
    document.getElementById('sun-now').addEventListener('click', () => {
      const now = cityNow(this.s.place.tz);
      this.date = now.date;
      this.minutes = Math.round(now.minutes / 5) * 5;
      this.changed();
    });
  }
  cityList() {
    const p = this.s.place;
    return CITIES.some(c => c.name === p.name) ? CITIES : [p, ...CITIES];
  }
  setPlace(p) {
    this.s.place = { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz };
    this.changed();
  }
  async search() {
    const E = this.el, q = E.find.value.trim();
    if (q.length < 2) { this.toast('Type at least 2 letters of a town name.'); return; }
    E.findBtn.disabled = true;
    E.found.innerHTML = '<p class="sp-hint">Looking…</p>';
    try {
      const places = await findPlaces(q);
      if (!places.length) { E.found.innerHTML = `<p class="sp-hint">No town called “${escapeHtml(q)}” was found. Check the spelling, or pick one from the list.</p>`; return; }
      E.found.innerHTML = '';
      for (const p of places) {
        const b = document.createElement('button');
        b.className = 'sun-place';
        b.textContent = p.name;
        b.addEventListener('click', () => { this.setPlace(p); E.found.innerHTML = ''; E.find.value = ''; this.toast(`Sunlight is now for ${p.name}.`); });
        E.found.append(b);
      }
    } catch (err) {
      console.warn(err);
      E.found.innerHTML = '<p class="sp-hint">Couldn’t search right now (no internet?). Pick a city from the list instead.</p>';
    } finally {
      E.findBtn.disabled = false;
    }
  }
  changed() {
    try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch { /* storage full: still works this visit */ }
    this.refreshPanel();
    this.vp.requestRender();
  }
  refreshPanel() {
    const E = this.el, s = this.s;
    E.tabs.forEach(b => { const on = b.dataset.how === s.how; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    E.sliders.hidden = s.how !== 'sliders';
    E.real.hidden = s.how !== 'real';
    E.az.value = s.az;
    E.azVal.textContent = `${s.az}° (${compassWord(s.az)})`;
    E.el.value = s.el;
    E.elVal.textContent = `${s.el}°`;
    const list = this.cityList();
    if (E.city.options.length !== list.length || E.city.options[0]?.textContent !== list[0].name) {
      E.city.innerHTML = list.map((c, i) => `<option value="${i}">${escapeHtml(c.name)}</option>`).join('');
    }
    E.city.value = String(list.findIndex(c => c.name === s.place.name));
    E.date.value = this.date;
    E.time.value = this.minutes;
    E.timeVal.textContent = clockText(this.minutes);

    const { azimuth, elevation } = this.current();
    let text = elevation > 0
      ? `The sun is ${Math.round(elevation)}° up, in the ${compassWord(azimuth)}.`
      : 'The sun has set, so it is night. No shadows.';
    if (s.how === 'real') {
      const t = sunTimes(this.date, s.place);
      text += t.allDay ? ' The sun stays up all day here on this date.'
        : t.allNight ? ' The sun stays down all day here on this date.'
        : ` Sunrise ${t.rise !== null ? clockText(t.rise) : '—'} · Sunset ${t.set !== null ? clockText(t.set) : '—'}.`;
    }
    E.info.textContent = text;
  }
}

function letterTexture(t) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = 'rgba(255,255,255,0.92)';
  g.beginPath(); g.arc(32, 32, 29, 0, Math.PI * 2); g.fill();
  g.lineWidth = 3; g.strokeStyle = '#b3261e'; g.stroke();
  g.fillStyle = t === 'N' ? '#b3261e' : '#33414f';
  g.font = 'bold 36px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(t, 32, 34);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
