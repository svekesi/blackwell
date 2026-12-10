// Oberfläche um das Buch aus der Konfiguration (manifest.player): Logo (weiß) oder Name oben links, Burger-Menü oben rechts, PDF-Download
// unten rechts; bei einer .book-Datei auch das Vorschaubild. Links öffnen im ganzen Fenster (target _top), auch eingebettet.
import { configOnce, url, isBook, has } from './book-source.js';
const $ = (id) => document.getElementById(id);
const m = await configOnce();
const p = m?.player ?? {};
if (p.title) document.title = p.title;

if (isBook) {   // Vorschaubild aus der .book-Datei: gerendert (quer/hoch), sonst der flache Deckel
  const img = $('poster'), src = $('poster-p');
  if (await has('pages/poster-l.jpg')) { src.srcset = await url('pages/poster-p.jpg') ?? ''; img.src = await url('pages/poster-l.jpg'); }
  else { src.remove(); img.className = 'flat'; img.src = (await url('cover.jpg')) ?? ''; }
}

const home = $('home');
if (p.logo) { const img = new Image(); img.src = (await url(p.logo)) ?? ''; img.alt = p.brand || p.title || ''; home.append(img); }
else if (p.brand || p.title) { const s = document.createElement('span'); s.textContent = p.brand || p.title; home.append(s); }
if (p.home) home.href = p.home; else { home.removeAttribute('href'); home.style.cursor = 'default'; }

const menu = $('menu'), burger = $('burger');
const items = p.menu ?? [];
if (items.length) {
  for (const it of items) { const a = document.createElement('a'); a.href = it.href; a.textContent = it.label; a.target = '_top'; menu.append(a); }
  burger.hidden = false;
  const toggle = (on) => { document.documentElement.classList.toggle('menu-open', on); burger.setAttribute('aria-expanded', String(on)); };
  burger.addEventListener('click', () => toggle(!document.documentElement.classList.contains('menu-open')));
  menu.addEventListener('click', (e) => { if (e.target === menu) toggle(false); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
}

if (p.pdf?.href) {
  const d = $('download'); d.setAttribute('download', p.pdf.name ?? ''); d.hidden = false;
  if (!isBook) d.href = await url(p.pdf.href);
  else d.addEventListener('click', async (e) => {   // .book: die PDF erst beim Klick aus der Datei holen
    if (d.dataset.ready) return;
    e.preventDefault(); d.href = await url(p.pdf.href); d.dataset.ready = '1'; d.click();
  });
}
