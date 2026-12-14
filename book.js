// <book> – ein gedrucktes Buch als 3D-Objekt in jeder Website. Eine Zeile lädt es:
//
//   <script type="module" src="https://svekesi.github.io/blackwell/book.js"></script>
//   <book src="katalog.book" title="Katalog 2026" controls nav autoplay full></book>
//
// html67-kompatibel: <book> ist der bare Name, <wl-book> das Element dahinter (wie <model> → <wl-model-viewer>). Mit der html67-Runtime
// registriert man es dort per defineBare({ book: 'wl-book' }); ohne sie wertet dieses Modul <book> selbst auf, mit derselben Konvention
// (data-h67="book", damit der html67-Editor beim Speichern wieder <book> schreibt). Kinder von <book> (z. B. ein <img> vom Deckel) sind der
// Ersatz ohne JavaScript und bleiben sichtbar, bis das Buch geladen ist.
//
// Attribute (wie bei <video>):
//   src            .book-Datei oder Ordner eines exportierten Buchs (…/player/)
//   title          Titel des Werks (Beschriftung für Screenreader)
//   controls       Pfeile, Zoom, Download zeigen; controlslist="noarrows nozoom nodownload" nimmt einzelne weg
//   nav            Logo oben links und Menü oben rechts aus der Buchdatei zeigen (weiß, schwebend)
//   intro          Kamerafahrt zum Auftakt: flach über den Deckel (Prägung im Streiflicht), am Rücken entlang, zurück nach oben
//   autoplay       blättert von selbst, wenn niemand etwas tut
//   wheel          das Mausrad blättert (sonst scrollt die Seite weiter)
//   page="12"      aufgeschlagen bei Seite 12
//   background     Farbe des Tischs, z. B. "#1a1a1a"
//   full           volle Fensterbreite, randlos (bricht aus dem Inhaltsrahmen aus); Höhe dann 100svh
//   height / ratio Höhe ("80vh", "640px") oder Seitenverhältnis ("16/9"); Standard 16/9, mit full der ganze Bildschirm
//   caption, credit, license, cite   Zeile unter dem Buch (html67-Konvention für Medien-Nachweise; creator / work-url als Aliasse)
// Der Player ist eine HTML-Seite und muss als text/html ausgeliefert werden. jsDelivr und raw.githubusercontent liefern HTML als Text aus:
// von dort geladen, kommt der Player von GitHub Pages. Wer Blackwell selbst hostet, bekommt den Player neben book.js.
const HERE = new URL(import.meta.url);
const PLAYER = /(^|\.)jsdelivr\.net$|(^|\.)githubusercontent\.com$|(^|\.)unpkg\.com$/.test(HERE.hostname) ? 'https://svekesi.github.io/blackwell/player/index.html' : new URL('./player/index.html', HERE).href;
const css = `
  :host { display: block; position: relative; width: 100%; aspect-ratio: var(--book-ratio, 16 / 9); min-height: 320px; contain: layout; }
  :host([full]) { width: 100vw; margin-left: calc(50% - 50vw) !important; margin-right: 0 !important; max-width: none; aspect-ratio: auto; height: var(--book-height, 100vh); height: var(--book-height, 100svh); }
  :host([height]) { aspect-ratio: auto; height: var(--book-height); }
  iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; display: block; background: var(--book-bg, #2a2a2c); }
  .fallback { position: absolute; inset: 0; display: grid; place-items: center; overflow: hidden; }
  .fallback ::slotted(img) { max-width: 70%; max-height: 80%; object-fit: contain; }
  :host([data-ready]) .fallback { display: none; }
  .cap { position: absolute; left: 0; right: 0; top: 100%; margin: .5em 0 0; font: 0.8125rem/1.4 system-ui, sans-serif; color: #6b6b6b; }
  .cap:empty { display: none; }
  .cap a { color: inherit; }`;

class WlBook extends HTMLElement {
  static observedAttributes = ['src', 'title', 'controls', 'controlslist', 'nav', 'autoplay', 'wheel', 'page', 'background', 'full', 'height', 'ratio', 'intro', 'caption', 'credit', 'creator', 'license', 'cite', 'work-url'];

  constructor() {
    super();
    const r = this.attachShadow({ mode: 'open' });
    r.innerHTML = `<style>${css}</style><div class="fallback"><slot></slot></div><iframe part="frame" allow="fullscreen" loading="lazy"></iframe><p class="cap" part="caption"></p>`;
    this.frame = r.querySelector('iframe');
    this.frame.addEventListener('load', () => { if (this.frame.src) this.setAttribute('data-ready', ''); });
    this.onMessage = this.onMessage.bind(this);
  }

  connectedCallback() { window.addEventListener('message', this.onMessage); this.render(); }
  disconnectedCallback() { window.removeEventListener('message', this.onMessage); }
  attributeChangedCallback() { if (this.isConnected) this.render(); }

  get bookUrl() { const s = this.getAttribute('src'); return s ? new URL(s, document.baseURI).href : null; }

  render() {
    const src = this.bookUrl;
    this.style.setProperty('--book-height', this.getAttribute('height') || '');
    if (this.hasAttribute('ratio')) this.style.setProperty('--book-ratio', this.getAttribute('ratio'));
    if (this.hasAttribute('background')) this.style.setProperty('--book-bg', this.getAttribute('background'));
    this.frame.title = this.getAttribute('title') || 'Buch';
    this.renderCaption();
    if (!src) return;
    const q = new URLSearchParams(), has = (a) => this.hasAttribute(a);
    const list = (this.getAttribute('controlslist') || '').split(/\s+/);
    for (const k of ['arrows', 'zoom', 'download']) if (!has('controls') || list.includes('no' + k)) q.set(k, '0');
    if (!has('nav')) { q.set('logo', '0'); q.set('menu', '0'); }
    if (!has('autoplay')) q.set('autoplay', '0');
    q.set('intro', has('intro') ? '1' : '0');
    if (has('wheel')) q.set('wheel', '1');
    if (has('page')) q.set('page', this.getAttribute('page'));
    const bg = (this.getAttribute('background') || '').replace(/[^0-9a-f]/gi, '');
    if (bg.length === 6) q.set('bg', bg);
    q.set('embed', '0');
    let url;
    if (/\.book([?#]|$)/i.test(src)) { q.set('src', src); q.set('via', 'parent'); url = `${PLAYER}?${q}`; }   // .book: der Player bekommt die Bytes über diese Seite
    else url = `${src.replace(/\/?(index\.html)?([?#].*)?$/, '/')}index.html?${q}`;                       // entpackter Ordner mit eigenem Player
    if (this.frame.src !== url) { this.removeAttribute('data-ready'); this.frame.src = url; }
  }

  renderCaption() {
    const g = (a) => this.getAttribute(a), cap = this.shadowRoot.querySelector('.cap'), c = g('caption'), cr = g('credit') || g('creator'), li = g('license'), ci = g('cite') || g('work-url');
    cap.textContent = '';
    if (![c, cr, li, ci].some(Boolean)) return;
    cap.textContent = [c, [cr, li].filter(Boolean).join(' · ')].filter(Boolean).join(' — ');   // caption — credit · Lizenz · Quelle ↗
    if (ci && /^https?:/i.test(ci)) { const a = document.createElement('a'); a.href = ci; a.textContent = 'Quelle ↗'; a.target = '_blank'; a.rel = 'noopener'; cap.append(cap.textContent ? ' · ' : '', a); }
  }

  // Der Player fragt Bytes der .book-Datei an (Range); nur genau diese Datei, nur von diesem iframe
  async onMessage(e) {
    if (e.source !== this.frame.contentWindow || e.data?.type !== 'blackwell:get') return;
    const { id, url, range } = e.data, reply = (m) => this.frame.contentWindow?.postMessage({ type: 'blackwell:bytes', id, ...m }, '*', m.buf ? [m.buf] : []);
    if (url !== this.bookUrl) { reply({ error: 'nur die eigene .book-Datei' }); return; }
    try {
      // „bytes=-N" (das Dateiende) löst bei fremden Servern einen CORS-Preflight aus, den statische Hosts (GitHub Pages) nicht beantworten;
      // „bytes=A-B" ist ein einfacher Request. Darum erst die Größe (HEAD), dann der feste Bereich.
      let rng = range;
      const tail = /^bytes=-(\d+)$/.exec(rng || '');
      if (tail) { const total = await size(url); if (total) rng = `bytes=${Math.max(0, total - Number(tail[1]))}-${total - 1}`; }
      const r = await fetch(url, rng ? { headers: { Range: rng } } : {});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let cr = r.headers.get('Content-Range');
      if (r.status === 206 && !cr) {   // fremder Server gibt Content-Range nicht frei (CORS): aus der Größe rechnen
        const total = await size(url), m = /bytes=(\d*)-(\d*)/.exec(rng || '');
        if (total && m) cr = `bytes=${m[1]}-${m[2] || total - 1}/${total}`.replace('bytes=', 'bytes ');
      }
      reply({ status: r.status, range: cr, buf: await r.arrayBuffer() });
    } catch (err) { reply({ error: `${url}: ${err.message}` }); }
  }
}
const sizes = new Map();
const size = (url) => { if (!sizes.has(url)) sizes.set(url, fetch(url, { method: 'HEAD' }).then((r) => Number(r.headers.get('Content-Length')) || 0, () => 0)); return sizes.get(url); };
if (!customElements.get('wl-book')) customElements.define('wl-book', WlBook);

// Bare <book> → <wl-book> (wie die html67-Runtime: Attribute und Kinder wandern mit, Herkunft in data-h67)
function upgrade(el) {
  if (el.localName !== 'book' || el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || el.closest('svg,math')) return;
  const wl = document.createElement('wl-book');
  for (const { name, value } of el.attributes) wl.setAttribute(name, value);
  while (el.firstChild) wl.appendChild(el.firstChild);
  wl.dataset.h67 = 'book';
  el.replaceWith(wl);
}
const scan = (root) => { if (root.localName === 'book') upgrade(root); root.querySelectorAll?.('book').forEach(upgrade); };
const start = () => {
  scan(document.body || document.documentElement);
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n); }).observe(document.documentElement, { childList: true, subtree: true });
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();

export { WlBook };
