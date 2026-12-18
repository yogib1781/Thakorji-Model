// Finding photos for the chat: free pictures from Wikipedia and Wikimedia Commons (no account or key).
import { AIError } from './ai.js';

// A second safety net on top of the chat helper's own rules: skip results with words like these.
const SKIP = /\b(nude|naked|nudity|sex\w*|erotic\w*|porn\w*|breasts?|genital\w*|penis|vagina\w*|corpse|dead|death|kill\w*|blood\w*|gore|wound\w*|surgery|autopsy|murder\w*|massacre|war|guns?|rifles?|pistols?|revolvers?|firearms?|shotguns?|weapons?|knife|knives|daggers?|bombs?|missiles?|grenades?|ammunition|drugs?|cocaine|heroin|cannabis|marijuana|cigar\w*|tobacco|beer|wine|whisky|vodka|nazi\w*|torture|execution|skeletons?|parasit\w*|diseases?)\b/i;
// Articles about people: the photo tool is only for things.
const PERSON = /\b(born|actor|actress|singer|politician|footballer|player|writer|author|musician|president|model|rapper|king of|queen of|given name|surname|family name)\b|\(\d{4}[–-]/i;
// Articles about ideas, shows and events rather than a thing you could build.
const NOT_A_THING = /\b(ballet|song|album|band|film|movie|novel|book|series|episode|play|opera|phrase|idiom|metaphor|event|sport|racing|game|company|brand|promotion|disambiguation|list of|term|concept|school|club|team|toss|tradition|fundraiser|holiday|festival)\b/i;
const DRAWN = /\b(logo|icon|flag|map|diagram|chart|coat of arms|signature|locator|symbol|seal of)\b/i;

async function ask(site, params) {
  const url = `https://${site}/w/api.php?` + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', ...params });
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 15000);
  try {
    const res = await fetch(url, { signal: stop.signal });
    if (!res.ok) throw new Error(`${site} ${res.status}`);
    return (await res.json()).query?.pages || [];
  } finally { clearTimeout(timer); }
}
const plain = html => new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
const INFO = { prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: '960', iiextmetadatafilter: 'Artist|LicenseShortName' };

function toPhoto(page, title) {
  const i = page.imageinfo?.[0];
  if (!i || !/^image\/(jpeg|png|webp)$/.test(i.mime) || !/^https:\/\/[\w.]+\.wikimedia\.org\//.test(i.thumburl || '')) return null;
  const file = page.title.replace(/^File:/, '').replace(/\.\w+$/, '').replace(/_/g, ' ');
  if (SKIP.test(file) || DRAWN.test(file)) return null;
  const by = plain(i.extmetadata?.Artist?.value).slice(0, 40) || 'Wikimedia';
  return {
    title: (title || file).slice(0, 60), url: i.thumburl,
    page: /^https:\/\/commons\.wikimedia\.org\//.test(i.descriptionurl || '') ? i.descriptionurl : '',
    credit: `${by}, ${plain(i.extmetadata?.LicenseShortName?.value) || 'free license'}`,
  };
}

// The main photo of matching Wikipedia articles: usually one clear thing.
async function fromWikipedia(words) {
  const pages = await ask('en.wikipedia.org', {
    generator: 'search', gsrsearch: words, gsrlimit: '8', prop: 'pageimages|description', piprop: 'name', pilicense: 'free', pilimit: '8',
  });
  const good = pages.filter(p => p.pageimage && !SKIP.test(`${p.title} ${p.description || ''}`) && !PERSON.test(p.description || '') && !NOT_A_THING.test(`${p.title} ${p.description || ''}`))
    .sort((a, b) => a.index - b.index).slice(0, 5);
  if (!good.length) return [];
  const files = await ask('commons.wikimedia.org', { titles: good.map(p => 'File:' + p.pageimage).join('|'), ...INFO });
  const key = s => s.replace(/^File:/, '').replace(/_/g, ' ');
  return good.map(p => { const f = files.find(x => key(x.title) === key(p.pageimage)); return f && toPhoto(f, p.title); }).filter(Boolean);
}
// Photos on Commons that people have checked and marked as good quality.
async function fromCommons(words) {
  const pages = await ask('commons.wikimedia.org', {
    generator: 'search', gsrsearch: `${words} filetype:bitmap haswbstatement:P6731=Q63348069`, gsrnamespace: '6', gsrlimit: '8', ...INFO,
  });
  return pages.sort((a, b) => a.index - b.index).map(p => toPhoto(p)).filter(Boolean);
}

// Returns up to 6 photos: [{ title, url, page, credit }]
export async function findPhotos(words) {
  if (SKIP.test(words)) throw new AIError('blocked', "I can't look for that one. Try an animal, a vehicle, a building, or a toy!");
  const [wiki, commons] = await Promise.allSettled([fromWikipedia(words), fromCommons(words)]);
  if (wiki.status === 'rejected' && commons.status === 'rejected') {
    console.warn('Photo search:', wiki.reason, commons.reason);
    throw new AIError('offline', "Can't reach the photo search right now. Check the internet and try again.");
  }
  const seen = new Set(), out = [];
  for (const p of [...(wiki.value || []).slice(0, 2), ...(commons.value || []).slice(0, 4), ...(wiki.value || []).slice(2), ...(commons.value || []).slice(4)]) {
    if (seen.has(p.url)) continue;
    seen.add(p.url);
    out.push(p);
  }
  if (!out.length) throw new AIError('other', `I couldn't find a good photo of "${words}". Try different words, or use the Photo tab with your own photo.`);
  return out.slice(0, 6);
}

export async function getPhoto(photo) {
  try {
    const res = await fetch(photo.url);
    if (!res.ok) throw new Error(res.status);
    return new File([await res.blob()], photo.title + '.jpg', { type: res.headers.get('content-type') || 'image/jpeg' });
  } catch (err) {
    console.warn(err);
    throw new AIError('offline', "That photo didn't load. Try another one.");
  }
}
