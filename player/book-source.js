// Woher das Buch kommt: ein entpackter Ordner (./pages/…, wie tools/export.py ihn schreibt) oder eine .book-Datei (?src=…/katalog.book).
// .book = ZIP mit unkomprimierten Einträgen (mimetype, book.json, cover.jpg, pages/…, assets/…, siehe docs/book-format.md). Gelesen per
// HTTP-Range: erst das Inhaltsverzeichnis am Dateiende, dann jede Seite erst, wenn der Player sie braucht. Kann der Server kein Range,
// kommt die ganze Datei auf einmal und wird im Speicher gelesen.
const QS = new URLSearchParams(location.search);
export const SRC = QS.get('src');
export const isBook = !!SRC;

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp', json: 'application/json', pdf: 'application/pdf' };
const mime = (name) => MIME[name.split('.').pop().toLowerCase()] ?? 'application/octet-stream';

let zipP = null, version = 0;

// Eingebettet über <book> (book.js): die Seite holt die Bytes und reicht sie herein (?via=parent) – so braucht die .book-Datei kein CORS,
// auch wenn der Player von einem anderen Ort (CDN) kommt. Antwort wie fetch: { status, range, buf }
const VIA = QS.get('via') === 'parent' && window.parent !== window;
let rpcId = 0;
const rpcWait = new Map();
if (VIA) window.addEventListener('message', (e) => {
  if (e.source !== window.parent || e.data?.type !== 'blackwell:bytes') return;
  const w = rpcWait.get(e.data.id); if (!w) return;
  rpcWait.delete(e.data.id);
  e.data.error ? w.j(new Error(e.data.error)) : w.r(e.data);
});
async function get(u, range) {
  if (!VIA) {
    const tail = /^bytes=-(\d+)$/.exec(range || '');   // Dateiende: erst die Größe, dann ein fester Bereich (kein CORS-Preflight bei fremden Servern)
    if (tail) { const n = Number((await fetch(u, { method: 'HEAD' })).headers.get('Content-Length')) || 0; if (n) range = `bytes=${Math.max(0, n - Number(tail[1]))}-${n - 1}`; }
    const r = await fetch(u, range ? { headers: { Range: range } } : {});
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return { status: r.status, range: r.headers.get('Content-Range'), buf: await r.arrayBuffer() };
  }
  const id = ++rpcId;
  return new Promise((r, j) => { rpcWait.set(id, { r, j }); window.parent.postMessage({ type: 'blackwell:get', id, url: u, range }, '*'); });
}
const urls = new Map();

async function openZip(src) {
  const u = VIA ? src : new URL(src, location.href).href;
  const r = await get(u, 'bytes=-65558');   // Ende der Datei: Verzeichnisende (22 Byte + höchstens 64 KB Kommentar)
  let full = null, tail;
  if (r.status === 206) tail = new Uint8Array(r.buf);
  else { full = new Uint8Array(r.buf); tail = full; }   // Server ohne Range: alles
  const total = full ? full.length : parseInt((r.range || '').split('/')[1], 10);
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let e = -1;
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 65558); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error(`${src}: keine .book-Datei (ZIP-Verzeichnis fehlt)`);
  const cdSize = dv.getUint32(e + 12, true), cdOff = dv.getUint32(e + 16, true), tailStart = total - tail.length;
  let cd;
  if (full) cd = full.subarray(cdOff, cdOff + cdSize);
  else if (cdOff >= tailStart) cd = tail.subarray(cdOff - tailStart, cdOff - tailStart + cdSize);
  else cd = new Uint8Array((await get(u, `bytes=${cdOff}-${cdOff + cdSize - 1}`)).buf);
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength), dec = new TextDecoder();
  const entries = new Map();
  for (let p = 0; p + 46 <= cd.length && cv.getUint32(p, true) === 0x02014b50;) {
    const method = cv.getUint16(p + 10, true), csize = cv.getUint32(p + 20, true), n = cv.getUint16(p + 28, true), x = cv.getUint16(p + 30, true), c = cv.getUint16(p + 32, true), off = cv.getUint32(p + 42, true);
    entries.set(dec.decode(cd.subarray(p + 46, p + 46 + n)), { method, csize, off, n });
    p += 46 + n + x + c;
  }
  async function bytes(name) {
    const en = entries.get(name);
    if (!en) return null;
    let buf, start;
    if (full) { buf = full; start = en.off; }
    else {   // lokaler Kopf (30 Byte + Name + Extra) und Daten in einem Stück; Extra ist meist leer, 512 Byte Reserve
      const end = en.off + 30 + en.n + 512 + en.csize - 1;
      buf = new Uint8Array((await get(u, `bytes=${en.off}-${Math.min(total - 1, end)}`)).buf); start = 0;
    }
    const lv = new DataView(buf.buffer, buf.byteOffset + start, 30);
    if (lv.getUint32(0, true) !== 0x04034b50) throw new Error(`${name}: beschädigt`);
    const data0 = start + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
    if (!full && data0 + en.csize > buf.length) {   // Extra länger als die Reserve: genau nachladen
      const a = en.off + data0;
      buf = new Uint8Array((await get(u, `bytes=${a}-${a + en.csize - 1}`)).buf);
      return inflate(buf, en.method);
    }
    return inflate(buf.subarray(data0, data0 + en.csize), en.method);
  }
  return { entries, bytes };
}

async function inflate(b, method) {
  if (method === 0) return b;
  if (method !== 8) throw new Error(`ZIP-Methode ${method} nicht unterstützt`);
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}

const zip = () => (zipP ??= openZip(SRC));

/** Konfiguration des Buchs (Manifest): book.json in der .book-Datei, sonst pages/manifest.json. */
export async function config() {
  let m;
  if (isBook) {
    const b = await (await zip()).bytes('book.json');
    if (!b) throw new Error('book.json fehlt in der .book-Datei');
    m = JSON.parse(new TextDecoder().decode(b));
  } else {
    const r = await fetch('./pages/manifest.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    m = await r.json();
  }
  version = m.v ?? 0;
  return m;
}
const configP = config().catch((e) => ({ error: e }));
export const configOnce = () => configP;

/** URL einer Datei des Buchs (Pfad relativ zum Buch, z. B. "pages/001.jpg", "assets/logo.svg"); null, wenn es sie nicht gibt. */
export async function url(path) {
  if (!isBook) return `./${path}?v=${version}`;
  if (!urls.has(path)) urls.set(path, (async () => {
    const b = await (await zip()).bytes(path);
    return b ? URL.createObjectURL(new Blob([b], { type: mime(path) })) : null;
  })());
  return urls.get(path);
}

/** Gibt es die Datei im Buch? (Ordner: wird angenommen.) */
export async function has(path) {
  return isBook ? (await zip()).entries.has(path) : true;
}
