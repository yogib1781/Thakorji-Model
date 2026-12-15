// When the app runs inside a claude.ai link page, a few things work differently:
// files are saved through the page's "save file" permission, and the chat asks Claude.
// Everywhere else (your own website, this computer) none of this is used.

export const inLinkPage = () => typeof window.claude?.use === 'function';

const ready = new Map();
export function linkTool(name) {
  if (!inLinkPage()) return Promise.resolve(null);
  if (!ready.has(name)) ready.set(name, window.claude.use(name).catch(() => null));
  return ready.get(name);
}

// File kinds a link page may save. Others (like a printer's .gcode) go inside a .zip.
const ALLOWED = ['stl', 'txt', 'json', 'zip', 'png', 'jpg', 'svg', 'csv', 'pdf'];

export async function saveFile(blob, name, toast) {
  if (!inLinkPage()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  }
  const dl = await linkTool('downloads');
  if (!dl) { toast("Saving files isn't allowed in this view. Open the link in a web browser on a computer."); return false; }
  let filename = name, data = blob;
  const ext = name.split('.').pop().toLowerCase();
  if (!ALLOWED.includes(ext)) {
    data = await zipOne(name, blob);
    filename = name.replace(/\.[^.]+$/, '') + '.zip';
  }
  try {
    await dl.save({ filename, data });
    return true;
  } catch (err) {
    if (err?.code === 'declined') return false;
    if (err?.code === 'rate_limited') { toast('A save box is already open. Finish that one first.'); return false; }
    if (err?.code === 'host_unavailable') { toast("This app can't save files here. Open the link in a web browser on a computer."); return false; }
    toast("The file couldn't be saved here. Try the link in a web browser on a computer.");
    return false;
  }
}

// A tiny .zip maker (one file, not squeezed), like putting one sheet in an envelope.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export async function zipOne(name, blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  const fname = new TextEncoder().encode(name);
  const crc = crc32(data), size = data.length;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const local = new DataView(new ArrayBuffer(30));
  [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, size, 4], [22, size, 4], [26, fname.length, 2], [28, 0, 2]]
    .forEach(([o, v, n]) => (n === 4 ? local.setUint32(o, v, true) : local.setUint16(o, v, true)));
  const central = new DataView(new ArrayBuffer(46));
  [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, size, 4], [24, size, 4],
    [28, fname.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, 0, 4]]
    .forEach(([o, v, n]) => (n === 4 ? central.setUint32(o, v, true) : central.setUint16(o, v, true)));
  const centralStart = 30 + fname.length + size;
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, 1, 2], [10, 1, 2], [12, 46 + fname.length, 4], [16, centralStart, 4], [20, 0, 2]]
    .forEach(([o, v, n]) => (n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true)));
  return new Blob([local, fname, data, central, fname, end], { type: 'application/zip' });
}
