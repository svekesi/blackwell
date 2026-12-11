#!/usr/bin/env python3
# Blackwell: aus einem Ordner mit book.yaml, Logo und Bildern ein gedrucktes Buch als 3D-Objekt (Player-Ordner zum Einbetten) und als PDF.
#
#   ./blackwell neu katalog --titel "Katalog 2026" --logo ~/logo.svg --bilder ~/Bilder/katalog   Buchordner anlegen (book.yaml mit Seitenfolge)
#   ./blackwell bauen books/katalog [--schnell]                                                  Druckseiten → PDF → 3D-Buch (+ Vorschaubild)
#   ./blackwell zeigen books/katalog                                                             lokal ansehen (http://127.0.0.1:4410/)
#   ./blackwell einbetten books/katalog --url https://example.com/buch/                         iframe-Code (Einstellungen: …/embed.html)
#
# Ablauf beim Bauen: book.yaml → out/druck/buch.html, umschlag.html, ruecken.html (templates/druck.css, Styleguide) → Chrome druckt PDFs
# → tools/export.py rendert Seiten, Formen der Prägung und Schnitt → out/player/ (statischer Ordner) → Vorschaubild aus dem ersten Bild.
import argparse, html, json, os, re, shutil, subprocess, sys, tempfile, threading, time, base64, zipfile
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MM = 72 / 25.4
IMG_EXT = ('.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff')
esc = lambda t: html.escape(str(t), quote=True)


def need(mod):
    try:
        return __import__(mod)
    except ImportError:
        sys.exit(f'Python-Paket {mod} fehlt: ./setup.sh ausführen')


yaml = need('yaml')
pymupdf = need('pymupdf')
from PIL import Image, ImageOps   # noqa: E402  (Pillow, von setup.sh installiert)
import numpy as np                # noqa: E402

MAT = yaml.safe_load(open(ROOT / 'materialien.yaml', encoding='utf-8'))


def chrome():
    for c in [os.environ.get('CHROME'), '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              '/Applications/Chromium.app/Contents/MacOS/Chromium', shutil.which('google-chrome'), shutil.which('chromium'), shutil.which('chromium-browser')]:
        if c and os.path.exists(c):
            return c
    sys.exit('Chrome nicht gefunden (Google Chrome installieren oder CHROME=/pfad/zu/chrome setzen)')


def hexrgb(h):
    h = h.lstrip('#'); return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def shade(h, k):
    r, g, b = hexrgb(h); return '#%02x%02x%02x' % tuple(max(0, min(255, round(c * k))) for c in (r, g, b))


def color(v, table, what):
    if isinstance(v, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', v):
        return v.lower(), None
    if v in table:
        e = table[v]
        return (e['farbe'], e) if isinstance(e, dict) else (e, None)
    sys.exit(f'{what} „{v}“ unbekannt; möglich: {", ".join(table)} oder "#rrggbb"')


# ── Buch lesen ───────────────────────────────────────────────────
def load(book_dir):
    d = Path(book_dir).resolve()
    f = d / 'book.yaml'
    if not f.exists():
        sys.exit(f'{f} fehlt (./blackwell neu …)')
    b = yaml.safe_load(open(f, encoding='utf-8')) or {}
    b['_dir'] = d
    fm = b.get('format', 'quadrat')
    b['_mm'] = list(fm) if isinstance(fm, list) else MAT['formate'].get(fm) or sys.exit(f'Format „{fm}“ unbekannt; möglich: {", ".join(MAT["formate"])} oder [Breite, Höhe]')
    dk = b.setdefault('deckel', {})
    b['_bezug'], b['_bezugE'] = color(dk.get('bezug', 'karton-anthrazit'), MAT['bezug'], 'Bezug')
    ver = dk.get('veredelung', 'weiss-gepraegt')
    if ver not in MAT['veredelung']:
        sys.exit(f'Veredelung „{ver}“ unbekannt; möglich: {", ".join(MAT["veredelung"])}')
    b['_ver'] = ver
    inn = b.setdefault('innen', {})
    pap = inn.get('papier', 'natur-rau')
    if pap not in MAT['innenpapier']:
        sys.exit(f'Innenpapier „{pap}“ unbekannt; möglich: {", ".join(MAT["innenpapier"])}')
    b['_papier'] = MAT['innenpapier'][pap]
    if not b.get('logo'):
        sys.exit('book.yaml: logo fehlt (Datei, die auf den Deckel geprägt wird, oder "titel" für eine Wortmarke aus dem Titel)')
    if b['logo'] != 'titel' and not (d / b['logo']).exists():
        sys.exit(f'Logo {d / b["logo"]} fehlt')
    vs = inn.get('vorsatz', 'dunkel')   # dunkel · hell · "#rrggbb" · Bild · {vorne: Bild, hinten: Bild}: Bilder liegen als Doppelseite über Deckel innen und erstes/letztes Blatt
    ep = (vs.get('vorne'), vs.get('hinten') or vs.get('vorne')) if isinstance(vs, dict) else (vs, vs) if isinstance(vs, str) and not vs.startswith('#') and vs not in ('dunkel', 'hell') else None
    for e in ep or ():
        if not e or not (d / e).exists(): sys.exit(f'Vorsatz-Bild {d / str(e)} fehlt')
    b['_ep'] = ep
    ve = MAT['veredelung'][ver]
    if (b['_bezugE'] or {}).get('art') == 'karton' and ve and ve.get('art') != 'wortmarke':
        sys.exit(f'Karton-Deckel ({dk.get("bezug")}) geht mit veredelung: weiss-gepraegt oder keine; Folie und Blindprägung brauchen ein Bezugspapier (sand, orange, schwarz …)')
    sf = dk.get('schrift', 'jost')
    if sf not in MAT['schriften']:
        sys.exit(f'Schrift „{sf}“ unbekannt; möglich: {", ".join(MAT["schriften"])}')
    b['_font'] = MAT['schriften'][sf]
    return b


def font_css(b):
    # Deckelschrift (Wortmarke, Rücken, Titelseite) als CSS: @font-face aus schriften/ und Variablen für templates/druck.css
    f = b['_font']
    face = f"@font-face {{ font-family: 'Deckel'; src: url('{(ROOT / f['datei']).as_uri()}'); font-weight: 100 900; }}" if f.get('datei') else ''
    fam = "'Deckel'" if f.get('datei') else f['system']
    v = f"--deckel-font: {fam}; --deckel-weight: {f.get('gewicht', 700)}; --deckel-axes: {f.get('achsen', 'normal')}; --deckel-case: {'uppercase' if f.get('versal', True) else 'lowercase' if f.get('klein') else 'none'}; --deckel-track: {f.get('sperrung', 0)}em; --deckel-lead: {f.get('zeilen', 0.9)};"
    return face, v


FIT_JS = '''<script>
  // Wortmarke auf die Breite setzen (--fit = Anteil der Seitenbreite), Rückentitel höchstens 84 % der Höhe
  document.fonts.ready.then(() => {
    for (const w of document.querySelectorAll('.wordmark')) {
      const target = w.closest('.pg').clientWidth * parseFloat(getComputedStyle(w).getPropertyValue('--fit') || '0.8');
      w.style.fontSize = '100px'; w.style.fontSize = (100 * target / w.getBoundingClientRect().width) + 'px';
    }
    for (const t of document.querySelectorAll('.stitle')) {
      const max = t.closest('.pg').clientHeight * 0.84, h = t.getBoundingClientRect().height;
      if (h > max) t.style.fontSize = (parseFloat(getComputedStyle(t).fontSize) * max / h) + 'px';
    }
  });
</script>'''


def wordmark(b):
    dk = b['deckel']
    lines = str(dk['wortmarke']).split('\n') if dk.get('wortmarke') else (b.get('titel', '').split() if len(b.get('titel', '').split()) <= 4 else [b.get('titel', '')])
    return '<div class="wordmark">' + '<br>'.join(esc(l) for l in lines) + '</div>'   # eine Box: text-box-trim schneidet sie auf Versalhöhe und Grundlinie


def img_size(p):
    with Image.open(p) as im:
        return ImageOps.exif_transpose(im).size


def caption_from(p):
    t = re.sub(r'^\d+[\s_\-.]*', '', Path(p).stem).replace('_', ' ').strip()
    return t


def auto_pages(d, skip=()):
    # Standard-Seitenfolge aus bilder/ (Styleguide): Titel, eröffnende Doppelseite, dann je Bild: quer → Doppelseite,
    # hoch/quadratisch → Werk (links ein Ausschnitt randlos, rechts das ganze Bild mit Unterschrift); Vorwort, wenn texte/vorwort.md da ist; Impressum
    imgs = sorted(p for p in (d / 'bilder').glob('*') if p.suffix.lower() in IMG_EXT) if (d / 'bilder').exists() else []
    imgs = [p for p in imgs if p not in skip]   # Bilder des Vorsatzes kommen innen nicht noch einmal
    if not imgs:
        return ['titel', 'impressum']
    rel = lambda p: str(p.relative_to(d))
    land = [p for p in imgs if (lambda s: s[0] / s[1])(img_size(p)) >= 1.25]
    first = land[0] if land else imgs[0]
    out = ['titel', {'doppelseite': rel(first)}]
    if (d / 'texte' / 'vorwort.md').exists():
        out.append({'text': 'texte/vorwort.md'})
    for p in imgs:
        if p == first:
            continue
        w, h = img_size(p)
        out.append({'doppelseite': rel(p)} if w / h >= 1.25 else {'werk': rel(p), 'unterschrift': caption_from(p)})
    out.append('impressum')
    return out


# ── Seiten setzen ────────────────────────────────────────────────
def md(text):
    out, para = [], []
    inline = lambda t: re.sub(r'\*(.+?)\*', r'<em>\1</em>', re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', esc(t)))
    flush = lambda: (out.append(f'<p>{inline(" ".join(para))}</p>'), para.clear()) if para else None
    for line in text.splitlines():
        s = line.strip()
        if not s: flush(); continue
        m = re.match(r'^(#{1,2})\s+(.*)$', s)
        if m: flush(); out.append(f'<h{len(m.group(1))}>{inline(m.group(2))}</h{len(m.group(1))}>'); continue
        para.append(s)
    flush()
    return '\n'.join(out)


class Pages:
    def __init__(self, b, img):
        self.b, self.img, self.p = b, img, []   # p: (klassen, inhalt, seitenzahl?)

    def side(self):   # Innenteil-Seite 1 liegt rechts
        return 'r' if len(self.p) % 2 == 0 else 'l'

    def pad_to(self, s):
        if self.side() != s: self.p.append(('blank', '', False))

    def add(self, cls, inner, no=False):
        self.p.append((cls, inner, no))

    def html(self):
        out = []
        for i, (cls, inner, no) in enumerate(self.p):
            s = 'r' if i % 2 == 0 else 'l'
            num = f'<span class="no">{i + 1}</span>' if no and self.b.get('innen', {}).get('seitenzahlen', True) else ''
            out.append(f'<section class="pg {s} {cls}{" first" if i == 0 else ""}">{inner}{num}</section>')
        return '\n'.join(out)


def focus(item):
    f = str(item.get('fokus', '50% 50%')).split()
    return (f + ['50%'])[:2]


def build_pages(b):
    d, P = b['_dir'], Pages(b, None)
    ep = b.get('_ep')
    items = b.get('seiten') or auto_pages(d, [d / e for e in ep] if ep else ())
    if ep: P.add('spread r', f'<img src="{b["_img"](d / ep[0])}" alt="">')   # Vorsatz vorn: rechte Hälfte (die linke klebt im Deckel)
    for it in items:
        if isinstance(it, str):
            it = {it: True}
        kind = next(k for k in it if k not in ('unterschrift', 'fokus', 'zoom', 'detail'))
        val = it[kind]
        src = lambda v: b['_img'](d / v)
        if kind == 'titel':
            P.pad_to('r')
            P.add('title', f'<h1>{esc(b.get("titel", ""))}</h1><p>{esc(b.get("untertitel", ""))}</p>')
        elif kind == 'doppelseite':
            fx, fy = focus(it); P.pad_to('l')
            for s in ('l', 'r'):
                P.add(f'spread {s}', f'<img src="{src(val)}" style="object-position:{fx} {fy}" alt="">')
        elif kind == 'vollbild':
            fx, fy = focus(it)
            P.add('full', f'<img src="{src(val)}" style="object-position:{fx} {fy}" alt="">')
        elif kind == 'werk':
            cap = it.get('unterschrift', caption_from(val))
            if it.get('detail', True):
                fx, fy = focus(it); P.pad_to('l')
                P.add('detail', f'<img src="{src(val)}" style="--fx:{fx};--fy:{fy};--zoom:{float(it.get("zoom", 1.6))}" alt="">')
            else:
                P.pad_to('r')
            P.add('work', f'<img src="{src(val)}" alt=""><p class="cap">{esc(cap)}</p>', no=True)
        elif kind == 'text':
            t = (d / val).read_text(encoding='utf-8') if str(val).endswith('.md') and (d / val).exists() else str(val)
            if len(t) > 2600: print(f'  Hinweis: Text {val} ist lang ({len(t)} Zeichen), passt evtl. nicht auf eine Seite – teilen')
            P.add('text', f'<div class="flow">{md(t)}</div>', no=True)
        elif kind == 'impressum':
            P.pad_to('r' if ep else 'l')   # mit Bild-Vorsatz rechts: links daneben folgt die letzte Seite, das Vorsatz
            jahr = time.strftime('%Y')
            P.add('imprint', f'<p><b>{esc(b.get("titel", ""))}</b><br>{esc(b.get("untertitel", ""))}</p><p>© {jahr} {esc(b.get("autor", ""))}</p>')
        elif kind == 'leer':
            P.add('blank', '')
        else:
            sys.exit(f'Seite „{kind}“ unbekannt; möglich: titel, doppelseite, werk, vollbild, text, impressum, leer')
    if ep:   # Vorsatz hinten: linke Hälfte auf der letzten Seite
        P.pad_to('l'); P.add('spread l', f'<img src="{b["_img"](d / ep[1])}" alt="">')
    elif len(P.p) % 2: P.add('blank', '')
    return P


# ── Bilder fürs Drucken vorbereiten ──────────────────────────────
def image_cache(out):
    cache = out / 'druck' / 'bilder'; cache.mkdir(parents=True, exist_ok=True)
    def get(p):
        p = Path(p)
        if not p.exists(): sys.exit(f'Bild {p} fehlt')
        dst = cache / (re.sub(r'[^\w.-]', '_', p.stem) + '.jpg')
        if not dst.exists() or dst.stat().st_mtime < p.stat().st_mtime:
            with Image.open(p) as im:
                im = ImageOps.exif_transpose(im).convert('RGB')
                im.thumbnail((4400, 4400), Image.LANCZOS)   # eine Doppelseite braucht 2 × 2048 px: Schrift in Bildern (Folien, Pläne) bleibt scharf
                im.save(dst, quality=86, optimize=True)
        return dst.as_uri()
    return get


def logo_files(b, out):
    # Logo: SVG direkt; Rasterbilder ohne Transparenz bekommen eine (Hintergrund = Farbe der Ecken) – fürs Prägen und fürs weiße Logo im Player
    if b['logo'] == 'titel':
        return None
    src = b['_dir'] / b['logo']
    if src.suffix.lower() == '.svg':
        dst = out / 'druck' / 'logo.svg'; shutil.copy(src, dst); return dst
    im = Image.open(src); im = ImageOps.exif_transpose(im).convert('RGBA')
    a = np.asarray(im).astype(np.float32)
    if a[..., 3].min() > 250:   # keine Transparenz: Abstand zur Eckfarbe
        corners = np.concatenate([a[:8, :8, :3].reshape(-1, 3), a[:8, -8:, :3].reshape(-1, 3), a[-8:, :8, :3].reshape(-1, 3), a[-8:, -8:, :3].reshape(-1, 3)])
        bg = np.median(corners, axis=0)
        a[..., 3] = np.clip((np.abs(a[..., :3] - bg).max(2) - 18) * 6, 0, 255)
    ys, xs = np.nonzero(a[..., 3] > 8)
    if not len(xs): sys.exit(f'Logo {src}: nichts zu sehen')
    a = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    dst = out / 'druck' / 'logo.png'; Image.fromarray(a.astype(np.uint8), 'RGBA').save(dst); return dst


def page_doc(css_vars, body, w, h, title, face='', script=''):
    css = (ROOT / 'templates' / 'druck.css').as_uri()
    return f'''<!doctype html><html lang="de"><head><meta charset="utf-8"><title>{esc(title)}</title>
<link rel="stylesheet" href="{css}"><style>{face} @page {{ size: {w}mm {h}mm; margin: 0; }} :root {{ --w: {w}mm; --h: {h}mm; {css_vars} }}</style></head>
<body>{body}{script}</body></html>'''


def print_pdf(html_path, pdf_path, w, h, pages=None):
    exe = chrome()
    for attempt in range(3):
        ud = tempfile.mkdtemp(prefix='blackwell-')
        pdf_path.unlink(missing_ok=True)
        try:
            subprocess.run([exe, '--headless=new', '--disable-gpu', '--no-pdf-header-footer', f'--user-data-dir={ud}', '--virtual-time-budget=30000',
                            f'--print-to-pdf={pdf_path}', html_path.as_uri()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=240)
        except subprocess.TimeoutExpired:
            print(f'  Chrome hing bei {html_path.name}, neuer Versuch')
        shutil.rmtree(ud, ignore_errors=True)
        if pdf_path.exists() and pdf_path.stat().st_size:
            d = pymupdf.open(pdf_path)
            if all(abs(p.rect.width - w * MM) < 2 and abs(p.rect.height - h * MM) < 2 for p in d):
                if pages and len(d) != pages:
                    sys.exit(f'{html_path.name}: {len(d)} Seiten gedruckt statt {pages} (eine Seite läuft über – Text kürzen oder teilen)')
                return len(d)
            print(f'  {html_path.name}: falsches Seitenformat, neuer Versuch')
    sys.exit(f'Drucken von {html_path} fehlgeschlagen')


# ── Server (Ansehen, Vorschaubild) ───────────────────────────────
class Handler(SimpleHTTPRequestHandler):
    save_dir = None
    def do_POST(self):   # POST /save/<name>: Bild als Data-URL (Vorschaubild aus dem Player)
        if not self.path.startswith('/save/') or not self.save_dir:
            self.send_error(404); return
        data = self.rfile.read(int(self.headers['Content-Length']))
        b64 = data.split(b',', 1)[1] if data.startswith(b'data:') else data
        (Path(self.save_dir) / os.path.basename(self.path[6:])).write_bytes(base64.b64decode(b64))
        self.send_response(204); self.end_headers()
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store'); self.send_header('Accept-Ranges', 'bytes'); super().end_headers()
    def send_head(self):   # wie SimpleHTTPRequestHandler, dazu Range (bytes=a-b, a-, -n): .book-Dateien werden stückweise gelesen
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        m = re.fullmatch(r'bytes=(\d*)-(\d*)', rng.strip())
        if not m:
            return super().send_head()
        a0, b0 = m.groups()
        start, end = (size - int(b0), size - 1) if not a0 else (int(a0), min(size - 1, int(b0) if b0 else size - 1))
        start = max(0, start)
        if start > end:
            self.send_error(416); return None
        f = open(path, 'rb'); f.seek(start)
        self.send_response(206)
        self.send_header('Content-Type', self.guess_type(path)); self.send_header('Content-Range', f'bytes {start}-{end}/{size}'); self.send_header('Content-Length', str(end - start + 1))
        self.end_headers()
        self._range_left = end - start + 1
        return f
    def copyfile(self, src, dst):
        left = getattr(self, '_range_left', None)
        if left is None: return super().copyfile(src, dst)
        while left > 0:
            buf = src.read(min(65536, left))
            if not buf: break
            dst.write(buf); left -= len(buf)
    def log_message(self, *a): pass


def server(root, port=0, save_dir=None):
    h = type('H', (Handler,), {'save_dir': save_dir})
    srv = ThreadingHTTPServer(('127.0.0.1', port), partial(h, directory=str(root)))
    srv.request_queue_size = 256
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def render_posters(player):
    # Vorschaubild = genau der erste Anblick im Player (Querformat 2880 × 1200, Hochformat 1080 × 2340), headless mit GPU gerendert
    pages = player / 'pages'; srv = server(player, 0, pages); port = srv.server_address[1]; exe = chrome()
    for v in ('l', 'p'):
        f = pages / f'poster-{v}.jpg'; f.unlink(missing_ok=True)
        ud = tempfile.mkdtemp(prefix='blackwell-')
        pr = subprocess.Popen([exe, '--headless=new', '--use-angle=metal' if sys.platform == 'darwin' else '--use-gl=angle', '--enable-gpu', '--ignore-gpu-blocklist',
                               '--disable-background-timer-throttling', '--disable-renderer-backgrounding', f'--user-data-dir={ud}', '--window-size=800,800',
                               f'http://127.0.0.1:{port}/?poster={v}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        t0 = time.time()
        while time.time() - t0 < 150 and not f.exists():
            time.sleep(0.5)
        time.sleep(0.3); pr.kill(); pr.wait(); shutil.rmtree(ud, ignore_errors=True)
        print(f'  Vorschaubild {v}: ' + ('ok' if f.exists() else 'nicht gerendert (der Player zeigt dann den flachen Deckel)'))
    srv.shutdown()


# ── Befehle ──────────────────────────────────────────────────────
def cmd_build(a):
    b = load(a.buch)
    d, out = b['_dir'], b['_dir'] / 'out'
    (out / 'druck').mkdir(parents=True, exist_ok=True)
    W, H = b['_mm']
    t0 = time.time()
    b['_img'] = image_cache(out)
    P = build_pages(b)
    n_inner = len(P.p)
    # Innenteil
    face, fvars = font_css(b)
    (out / 'druck' / 'buch.html').write_text(page_doc(f'{fvars} --bund: {float(b["innen"].get("bund", 0))}mm;', P.html(), W, H, b.get('titel', 'Buch'), face), encoding='utf-8')
    print(f'→ Innenteil: {n_inner} Seiten')
    print_pdf(out / 'druck' / 'buch.html', out / 'druck' / 'innen.pdf', W, H, n_inner)
    # Umschlag: Vorderseite, Rückseite, Form der Prägung, Vorsatz; Rücken und seine Form
    dk, ver, ep = b['deckel'], b['_ver'], b['_ep']
    ve = MAT['veredelung'][ver]
    wm = bool(ve) and ve.get('art') == 'wortmarke'            # weiß gedruckt und eingeprägt (Hausstil)
    karton = (b['_bezugE'] or {}).get('art') == 'karton'      # bedruckter Karton statt Bezugspapier
    fp = bool(ve) and ve.get('farbe') == 'druck'                # Folie in den Farben des gedruckten Logos (mehrfarbig)
    ink = ve['farbe'] if wm else dk.get('druckfarbe', '#c9cbd0' if fp else '#111111')
    tone = '' if fp or dk.get('logo_farbe') == 'original' else 'hell' if sum(hexrgb(ink)) > 384 else 'dunkel'   # Logo-Datei: weiß, schwarz oder in ihren eigenen Farben
    leaves = n_inner / 2 + (0 if ep else 2)   # ohne Bild-Vorsatz: fliegendes Vorsatzblatt vorn und hinten
    spine = round(max(float(b['innen'].get('mindestdicke', 10)), leaves * b['_papier']['dicke']) + 2 * 2.5 + 1.0, 1)   # Buchblock mindestens 10 mm (innen.mindestdicke): ein Buch soll nach Buch aussehen, auch mit wenigen Seiten
    lf = logo_files(b, out)
    logo = lf.as_uri() if lf else None
    lw = float(dk.get('logo_breite', 0.42 if lf else 0.8)) * 100
    blind = dk.get('blind')   # zusätzliche Prägung einer Fläche in der Größe des Logos (gleiche viewBox), z. B. eine Plakette darum; mit blind_farbe farbig gedruckt
    bcol, shape = dk.get('blind_farbe'), None
    if blind:
        if not lf or not (d / blind).exists(): sys.exit(f'deckel.blind: braucht ein Logo als Datei und die Datei {d / blind}')
        if ver in ('keine', 'weiss-gepraegt') or karton: sys.exit('deckel.blind geht mit Folie auf Bezugspapier (veredelung: folie-…)')
        shape = (d / blind).as_uri()
        if bcol:   # dieselbe Form in ihrer Druckfarbe
            svg = (d / blind).read_text(encoding='utf-8')
            svg = re.sub(r'fill="[^"]*"', f'fill="{bcol}"', svg) if 'fill="' in svg else svg.replace('<svg', f'<svg fill="{bcol}"', 1)
            (out / 'druck' / 'form-farbe.svg').write_text(svg, encoding='utf-8')
    under = f'<img src="{(out / "druck" / "form-farbe.svg").as_uri()}" alt="">' if blind and bcol else ''
    mark = f'<div class="stack">{under}<img class="{tone}" src="{logo}" alt=""></div>' if lf else wordmark(b).replace('class="wordmark"', f'class="wordmark" style="--fit: {lw / 100:.3f}"')
    pos = {'mitte': '', 'unten': ' pos-unten', 'oben': ' pos-oben'}.get(dk.get('logo_position', 'mitte'), '')
    title = esc(b.get('titel', ''))
    ctitle = f'<p class="ctitle">{title}</p>' if dk.get('titel_auf_deckel') else ''
    printed = ver == 'keine' or wm or fp   # gedruckt: ohne Veredelung; weiß gedruckt und darüber geprägt; oder als Farbvorlage der Folie
    front = f'<section class="pg cover{pos}">{mark + ctitle if printed else ""}</section>'
    back = f'<section class="pg cover"></section>'
    form = f'<section class="pg cover form{pos}">{mark.replace(under, "")}{ctitle}</section>'   # Form der Folie: nur das Logo
    vs = b['innen'].get('vorsatz', 'dunkel')
    vorsatz = shade(b['_bezug'], 0.55) if vs == 'dunkel' else '#efece6' if vs == 'hell' else vs if str(vs).startswith('#') else '#ffffff'
    if ep:   # Bild-Vorsatz: Seite 4 = linke Hälfte des vorderen Bilds (Deckel innen), Seite 5 = rechte Hälfte des hinteren (Rückdeckel innen)
        endp = f'<section class="pg spread l"><img src="{b["_img"](d / ep[0])}" alt=""></section><section class="pg spread r"><img src="{b["_img"](d / ep[1])}" alt=""></section>'
    else:
        endp = '<section class="pg endpaper"></section>'
    cvars = f'--bezug: {b["_bezug"]}; --logo-w: {lw:.1f}%; --vorsatz: {vorsatz}; --wortmarke-farbe: {ink}; {fvars}'
    if blind:
        endp += f'<section class="pg cover form{pos}"><div class="stack"><img src="{shape}" alt=""></div></section>'   # Form der Flächenprägung
    n_cov = (5 if ep else 4) + (1 if blind else 0)
    (out / 'druck' / 'umschlag.html').write_text(page_doc(cvars, front + back + form + endp, W, H, 'Umschlag', face, FIT_JS), encoding='utf-8')
    print_pdf(out / 'druck' / 'umschlag.html', out / 'druck' / 'umschlag.pdf', W, H, n_cov)
    rk = dk.get('ruecken', 'titel')
    sin = f'<span class="stitle">{title}</span>' if rk == 'titel' or (rk == 'logo' and not logo) else f'<div class="sstack">{under}<img class="{tone}" src="{logo}" alt=""></div>' if rk == 'logo' else ''
    sform = sin.replace(under, '') if under else sin   # Form der Folie am Rücken: nur das Logo; eine farbige Fläche darunter ist dort gedruckt
    sp = f'<section class="pg spine">{sin if printed else ""}</section><section class="pg spine form">{sform}</section>'
    (out / 'druck' / 'ruecken.html').write_text(page_doc(cvars, sp, spine, H, 'Rücken', face, FIT_JS), encoding='utf-8')
    print_pdf(out / 'druck' / 'ruecken.html', out / 'druck' / 'ruecken.pdf', spine, H, 2)
    print(f'→ Umschlag: Rücken {spine} mm, {"Karton" if karton else "Bezugspapier"} {b["_bezug"]}, {ver}')
    # Lese-PDF: Vorderseite, Innenteil, Rückseite
    slug = re.sub(r'[^\w-]+', '-', b.get('titel', d.name)).strip('-').lower() or d.name
    pdf = out / 'druck' / f'{slug}.pdf'
    doc = pymupdf.open(); cov = pymupdf.open(out / 'druck' / 'umschlag.pdf')
    doc.insert_pdf(cov, from_page=0, to_page=0); doc.insert_pdf(pymupdf.open(out / 'druck' / 'innen.pdf')); doc.insert_pdf(cov, from_page=1, to_page=1)
    doc.save(pdf, garbage=3, deflate=True)
    # 3D-Buch
    web = b.get('web', {}) or {}
    kb = dk.get('kapitalband', 'passend')
    headband = shade(b['_bezug'], 0.5) if kb == 'passend' else MAT['kapitalband'].get(kb, kb)
    tint = None if karton else (b['_bezugE'] or {}).get('tint') or dk.get('tint')
    foil_color = (ve or {}).get('farbe')
    if ve and foil_color == 'bezug':   # Blindprägung: die Farbe des Bezugs ohne die Färbung ringsum, also wie in echt etwas heller (gepresst, geglättet)
        foil_color = b['_bezug']
    pp = b['_papier']['paper']
    cmd = [sys.executable, '-I', str(ROOT / 'tools' / 'export.py'), '--interior', str(out / 'druck' / 'innen.pdf'),
           '--front', f'{out / "druck" / "umschlag.pdf"}:1', '--back', f'{out / "druck" / "umschlag.pdf"}:2', '--spine', f'{out / "druck" / "ruecken.pdf"}:1',
           '--back-plain', f'{out / "druck" / "umschlag.pdf"}:2', '--endpaper', f'{out / "druck" / "umschlag.pdf"}:4',
           *(['--endpaper-back', f'{out / "druck" / "umschlag.pdf"}:5'] if ep else ['--flyleaf']),
           *(['--case', '--cover-color', b['_bezug']] if karton else ['--jacket']), '--groove-mm', '3', '--squares-mm', '3', '--turn-in-mm', '2', '--headband', headband, '--cover-mm', '2.5', '--paper-scale', '1',
           '--px', str(a.px or (1280 if a.schnell else 2048)), '--prints', 'framed', '--plate', 'right',
           '--paper-grain', str(pp.get('grain', 1)), '--paper-relief', str(pp.get('relief', 1)), '--paper-tone', str(pp.get('tone', 1)),
           '--title', b.get('titel', d.name), '--out', str(out / 'player')]
    if 'white' in pp: cmd += ['--paper-white', str(pp['white'])]
    if 'ink' in pp: cmd += ['--paper-ink', str(pp['ink'])]
    if wm:
        cmd += ['--finish', 'wordmark', '--finish-mask', f'{out / "druck" / "umschlag.pdf"}:3']   # eingeprägt, die Schrift satiniert
    elif ver != 'keine':
        cmd += ['--finish', 'foil', '--finish-mask', f'{out / "druck" / "umschlag.pdf"}:3'] + (['--foil-print'] if fp else ['--foil-color', foil_color])
        if rk != 'leer': cmd += ['--finish-mask-spine', f'{out / "druck" / "ruecken.pdf"}:2']
        if blind: cmd += ['--finish-mask-blind', f'{out / "druck" / "umschlag.pdf"}:{n_cov}']
    if not lf:   # Wortmarke: aus der Form (Umschlag Seite 3) als PNG mit Transparenz, fürs weiße Logo oben links
        pg = pymupdf.open(out / 'druck' / 'umschlag.pdf')[2]
        im = np.asarray(Image.open(__import__('io').BytesIO(pg.get_pixmap(dpi=200).tobytes('png'))).convert('L'), np.float32)
        ys, xs = np.nonzero(im < 128)
        crop = 255 - im[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        rgba = np.zeros(crop.shape + (4,), np.uint8); rgba[..., 3] = crop.astype(np.uint8)
        Image.fromarray(rgba, 'RGBA').save(out / 'druck' / 'logo.png'); lf = out / 'druck' / 'logo.png'
    cmd += ['--brand-logo', str(lf)] if web.get('logo_oben', True) else []
    if web.get('name'): cmd += ['--brand-text', web['name']]
    if web.get('home'): cmd += ['--home', web['home']]
    for m in web.get('menu', []) or []: cmd += ['--menu', f'{m["name"]}|{m["link"]}']
    if web.get('pdf', True): cmd += ['--pdf', str(pdf), '--pdf-name', f'{b.get("titel", slug)}.pdf']
    if web.get('boden'): cmd += ['--floor', web['boden']]
    if web.get('autoplay') is False: cmd += ['--no-autoplay']
    if web.get('kamerafahrt', True): cmd += ['--intro']
    if tint: cmd += ['--cover-paper-tint', ','.join(str(v) for v in tint)]
    for sub in ('pages', 'assets'):   # nichts Altes mitnehmen
        if (out / 'player' / sub).exists(): shutil.rmtree(out / 'player' / sub)
    r = subprocess.run(cmd)
    if r.returncode: sys.exit('Export fehlgeschlagen')
    # Prägung/Folie als Hauslook im Manifest (Farbe, Glanz, Relief)
    mf = out / 'player' / 'pages' / 'manifest.json'; m = json.load(open(mf))
    if ve and not wm:
        m['foil'] = {k: v for k, v in ve.items() if k != 'farbe'} | ({'fromPrint': True} if fp else {'color': foil_color})
    if ve and not wm and isinstance(dk.get('folie'), dict): m['foil'].update(dk['folie'])   # deckel.folie: Glanz, Metall … dieses Buchs (rough, metal, env)
    if not karton and dk.get('struktur'):   # deckel.struktur: Relief des Bezugspapiers (1 = normal, 2 = sehr rau)
        m['coverPaper'] = {**m.get('coverPaper', {}), 'amt': round(1.75 * float(dk['struktur']), 2), 'tone': round(min(0.9, 0.55 * (0.6 + 0.4 * float(dk['struktur']))), 2)}
    if not karton and dk.get('korn'): m['coverPaper'] = {**m.get('coverPaper', {}), 'tile': float(dk['korn'])}   # deckel.korn: Größe der Papierstruktur (Kachel in mm, Standard 18; größer = gröber)
    if dk.get('licht'): m['light'] = dk['licht']   # deckel.licht: raking (Streiflicht) · steep (steil) · [x, y, z]
    if ver == 'blind': m['light'] = 'raking'   # Blindprägung lebt vom Streiflicht
    json.dump(m, open(mf, 'w'))
    if not a.schnell:
        render_posters(out / 'player')
    bookfile = write_book(out / 'player', out / f'{slug}.book')
    print(f'→ fertig in {time.time() - t0:.0f} s: {bookfile.name} ({bookfile.stat().st_size / 1e6:.1f} MB), Ordner {out / "player"}, PDF {pdf.name}')
    print(f'  ansehen: ./blackwell zeigen {a.buch}')


BOOK_MIME = 'application/x-blackwell-book'


def write_book(player, dst):
    # .book = ZIP ohne Kompression (die Bilder sind schon komprimiert; so liest der Player jede Datei per HTTP-Range einzeln):
    # mimetype (zuerst), book.json (Konfiguration = Manifest), cover.jpg, pages/… (Seiten, Rücken, Schnitt, Vorschauen, Formen der Veredelung), assets/…
    m = json.load(open(player / 'pages' / 'manifest.json'))
    m['format'] = 'blackwell-book/1'
    tmp = dst.with_suffix('.book.tmp')
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_STORED) as z:
        z.writestr(zipfile.ZipInfo('mimetype'), BOOK_MIME)
        z.writestr('book.json', json.dumps(m, ensure_ascii=False))
        cover = player / 'pages' / '001s.jpg' if (player / 'pages' / '001s.jpg').exists() else player / 'pages' / '001.jpg'
        z.write(cover, 'cover.jpg')
        for sub in ('pages', 'assets'):
            for f in sorted((player / sub).rglob('*')) if (player / sub).exists() else []:
                if f.is_file() and f.name != 'manifest.json':
                    z.write(f, f'{sub}/{f.relative_to(player / sub).as_posix()}')
    tmp.replace(dst)
    return dst


def cmd_show(a):
    d = Path(a.buch).resolve()
    if not (d / 'out' / 'player' / 'index.html').exists(): sys.exit(f'{d / "out" / "player"} fehlt: erst ./blackwell bauen {a.buch}')
    srv = server(ROOT, a.port)   # Repo als Wurzel: Player, Buch, .book und die Demo-Seite
    rel = d.relative_to(ROOT).as_posix() if d.is_relative_to(ROOT) else None
    if not rel: sys.exit('zum Ansehen muss das Buch im Repo liegen (books/…)')
    books = sorted((d / 'out').glob('*.book'))
    print(f'→ Buch:       http://127.0.0.1:{a.port}/{rel}/out/player/')
    print(f'  Einbetten:  http://127.0.0.1:{a.port}/{rel}/out/player/embed.html')
    if books: print(f'  <book>-Tag: http://127.0.0.1:{a.port}/index.html?book=/{rel}/out/{books[0].name}')
    print('  Strg-C beendet')
    try:
        while True: time.sleep(3600)
    except KeyboardInterrupt:
        srv.shutdown()


def cmd_embed(a):
    url = a.url.rstrip('/') + '/'
    print(f'''<div style="width:100vw;margin-left:calc(50% - 50vw);position:relative;height:100vh;height:100svh">
  <iframe src="{url}" title="Buch" style="position:absolute;inset:0;width:100%;height:100%;border:0" allow="fullscreen" loading="lazy"></iframe>
</div>''')
    print(f'\nEinstellungen (Werkzeuge, Hintergrund, Startseite, Größe): {url}embed.html', file=sys.stderr)


def cmd_new(a):
    d = ROOT / 'books' / a.name
    if (d / 'book.yaml').exists(): sys.exit(f'{d} gibt es schon')
    (d / 'bilder').mkdir(parents=True, exist_ok=True); (d / 'texte').mkdir(exist_ok=True)
    logo = 'titel'   # ohne Logo-Datei: der Titel als Wortmarke in der Deckelschrift
    if a.logo:
        src = Path(a.logo).expanduser()
        if not src.exists(): sys.exit(f'Logo {src} fehlt')
        logo = 'logo' + src.suffix.lower(); shutil.copy(src, d / logo)
    if a.bilder:
        src = Path(a.bilder).expanduser()
        files = sorted(p for p in src.glob('*') if p.suffix.lower() in IMG_EXT)
        if not files: sys.exit(f'keine Bilder in {src}')
        for p in files: shutil.copy(p, d / 'bilder' / p.name)
    if a.vorwort:
        (d / 'texte' / 'vorwort.md').write_text(a.vorwort if not Path(a.vorwort).expanduser().exists() else Path(a.vorwort).expanduser().read_text(encoding='utf-8'), encoding='utf-8')
    allimg = sorted(p for p in (d / 'bilder').glob('*') if p.suffix.lower() in IMG_EXT)
    land = [p for p in allimg if (lambda z: z[0] / z[1])(img_size(p)) >= 1.25]
    ep = (land[0], land[-1]) if len(land) >= 3 else None   # genug Querformate: das erste und das letzte werden Vorsatz (Doppelseite über Deckel und Blatt)
    seiten = auto_pages(d, ep or ())
    relp = lambda p: str(p.relative_to(d))
    y = {'titel': a.titel or a.name, 'untertitel': a.untertitel or '', 'autor': a.autor or '', 'format': a.format, 'logo': logo,
         'deckel': {'bezug': a.bezug, 'veredelung': a.veredelung, 'schrift': a.schrift, 'logo_breite': 0.42 if a.logo else 0.68, 'logo_position': 'mitte' if a.logo else 'unten', 'titel_auf_deckel': False, 'ruecken': 'titel', 'kapitalband': 'magenta'},
         'innen': {'papier': a.papier, 'vorsatz': {'vorne': relp(ep[0]), 'hinten': relp(ep[1])} if ep else 'dunkel', 'seitenzahlen': True},
         'web': {'home': a.home or '', 'menu': [], 'pdf': True, 'boden': '#2a2a2c', 'kamerafahrt': True, 'autoplay': True},
         'seiten': seiten}
    text = yaml.safe_dump(y, allow_unicode=True, sort_keys=False, width=140)
    (d / 'book.yaml').write_text('# Buch für Blackwell: ändern, dann ./blackwell bauen ' + str(d.relative_to(ROOT)) + '\n# logo: Datei (SVG/PNG) oder titel (Wortmarke aus dem Titel, Zeilen mit deckel.wortmarke: "ZEILE\\nZEILE"); Schriften, Bezüge, Veredelungen: materialien.yaml\n# Seiten: titel, doppelseite: bild, werk: bild (+ unterschrift, fokus, zoom, detail: false), vollbild: bild, text: datei.md, impressum, leer\n' + text, encoding='utf-8')

    print(f'→ {d / "book.yaml"}: {len(seiten)} Einträge in der Seitenfolge')


def main():
    ap = argparse.ArgumentParser(prog='blackwell', description='Gedruckte Bücher als 3D-Objekt: book.yaml → PDF → Player')
    sub = ap.add_subparsers(dest='cmd', required=True)
    n = sub.add_parser('neu', help='Buchordner anlegen'); n.add_argument('name')
    n.add_argument('--titel'); n.add_argument('--untertitel'); n.add_argument('--autor'); n.add_argument('--logo'); n.add_argument('--bilder'); n.add_argument('--vorwort')
    n.add_argument('--format', default='quadrat', choices=list(MAT['formate'])); n.add_argument('--bezug', default='karton-anthrazit')
    n.add_argument('--veredelung', default='weiss-gepraegt', choices=list(MAT['veredelung'])); n.add_argument('--papier', default='natur-rau', choices=list(MAT['innenpapier']))
    n.add_argument('--schrift', default='jost', choices=list(MAT['schriften'])); n.add_argument('--home'); n.set_defaults(f=cmd_new)
    bu = sub.add_parser('bauen', help='PDF und 3D-Buch bauen'); bu.add_argument('buch'); bu.add_argument('--schnell', action='store_true', help='1280 px, ohne Vorschaubild'); bu.add_argument('--px', type=int, help='Seitenbreite in Pixeln (Standard 2048; 1280 = kleine Datei fürs Netz)'); bu.set_defaults(f=cmd_build)
    z = sub.add_parser('zeigen', help='lokal ansehen'); z.add_argument('buch'); z.add_argument('--port', type=int, default=4410); z.set_defaults(f=cmd_show)
    e = sub.add_parser('einbetten', help='iframe-Code'); e.add_argument('buch'); e.add_argument('--url', required=True); e.set_defaults(f=cmd_embed)
    a = ap.parse_args(); a.f(a)


if __name__ == '__main__':
    main()
