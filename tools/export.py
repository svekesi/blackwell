# 3D-Buch aus Druck-PDFs: rendert die Seiten, die Formen der Veredelung und den Schnitt, schreibt pages/manifest.json und kopiert den
# Player (player/) dazu. Das Ergebnis ist ein statischer Ordner, der auf jedem Server läuft (auch eingebettet per iframe).
# Normalerweise ruft tools/blackwell.py das auf (aus book.yaml); direkt für fertige PDFs aus InDesign/Affinity:
#
#   python tools/export.py --interior innen.pdf --bleed 3 --front umschlag.pdf:1 --spine umschlag.pdf:2 --back umschlag.pdf:3 \
#     --jacket --finish foil --finish-mask umschlag.pdf:4 --out ordner --title "Katalog" --brand-logo logo.svg --home https://…
#
# Seiten im 3D-Buch: 1 = Vorderseite, 2 = Vorderdeckel innen, 3 … = Innenteil, vorletzte = Rückdeckel innen, letzte = Rückseite.
# --flyleaf: vorn und hinten ein fliegendes Vorsatzblatt. --px 2048: Seiten in 2048 px, dazu NNNs.jpg in 1280 px fürs Handy.
# --turn-in-mm: Deckel innen so viel Bezugspapier sichtbar (Einschlag). --bleed: Beschnitt in mm, der vom Innenteil abgeschnitten wird.
# --finish foil + --finish-mask / --finish-layer: Folie oder (mit der Folienfarbe = Papierfarbe) Blindprägung genau aus der Form.
import argparse, io, json, os, shutil, sys, time
import numpy as np
import pymupdf
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # Repo: player/ liegt daneben
ap = argparse.ArgumentParser()
ap.add_argument('--interior', required=True)
ap.add_argument('--bleed', type=float, default=0)
ap.add_argument('--front', required=True)
ap.add_argument('--back', required=True)
ap.add_argument('--spine')
ap.add_argument('--out', required=True)
ap.add_argument('--title', default='Catalogue')
ap.add_argument('--brand-logo', help='Logo (SVG/PNG) für oben links im Player, wird weiß dargestellt')
ap.add_argument('--brand-text', default='', help='statt Logo: Name als Text oben links')
ap.add_argument('--home', default='', help='Link des Logos (z. B. die Website)')
ap.add_argument('--menu', action='append', default=[], help='Eintrag im Burger-Menü: "Name|https://…" (mehrfach)')
ap.add_argument('--pdf', help='PDF zum Herunterladen (wird in den Ordner kopiert)')
ap.add_argument('--pdf-name', help='Dateiname beim Herunterladen')
ap.add_argument('--floor', help='Farbe des Tischs/Hintergrunds, z. B. "#2a2a2c"')
ap.add_argument('--nav', choices=['scroll', 'drag'], default='scroll', help='scroll: Mausrad und Wischen blättern (eingebettet: nur Wischen quer)')
ap.add_argument('--no-autoplay', action='store_true', help='nicht von selbst blättern')
ap.add_argument('--intro', action='store_true', help='Kamerafahrt zum Auftakt (über Deckel und Rücken)')
ap.add_argument('--cover-paper-tint', help='Färbung des Bezugspapiers (linear, "r,g,b", < 1 dunkler): hält kräftige Farben unter dem Knie des Tone-Mappings')
ap.add_argument('--prints', choices=['framed', 'all', 'detect'], default='framed')
ap.add_argument('--reprints', action='store_true', help='nur die Abbildungsflächen aus den vorhandenen Seitenbildern neu bestimmen')
ap.add_argument('--finish', choices=['none', 'wordmark', 'foil'], default='none')   # foil: dunkle Schrift mit matter Folie in hellem Papier geprägt
ap.add_argument('--groove-mm', type=float, default=0, help='Falz des Hardcovers: Rinne so weit vom Rücken (mm)')
ap.add_argument('--headband', help='Kapitalband in dieser Farbe, z. B. #4a2c1f')
ap.add_argument('--squares-mm', type=float, default=0.2, help='Kante: so weit stehen die Deckel über den Buchblock (Hardcover ca. 3 mm)')
ap.add_argument('--paper-grain', type=float, default=1); ap.add_argument('--paper-relief', type=float, default=1); ap.add_argument('--paper-tone', type=float, default=1)
ap.add_argument('--paper-white', type=float, default=1, help='< 1: Papier im 3D-Buch etwas dunkler'); ap.add_argument('--paper-ink', type=float, default=1, help='> 1: Schrift kräftiger (Gamma auf dem Papier)')
ap.add_argument('--jacket', action='store_true', help='Schutzumschlag: Papierstruktur außen, Umschlagfarbe an der Vorderkante')
ap.add_argument('--front-flap'); ap.add_argument('--back-flap'); ap.add_argument('--endpaper'); ap.add_argument('--endpaper-back', help='Vorsatz hinten (sonst wie vorn)')
ap.add_argument('--case', action='store_true', help='Hardcover mit bedruckten Karton-Deckeln (ohne Bezugspapier): runde Kanten, Rückenbrett, Falz')
ap.add_argument('--cover-color', help='Farbe des Kartons an Kanten und Rücken, z. B. "#1c1c1c"')
ap.add_argument('--covers-only', action='store_true', help='nur Deckel, Vorsatz und Rücken neu (Innenteil bleibt)')
ap.add_argument('--cover-mm', type=float, default=2.5)
ap.add_argument('--flyleaf', action='store_true'); ap.add_argument('--px', type=int, default=1280)
ap.add_argument('--back-plain'); ap.add_argument('--sticker-mm'); ap.add_argument('--sticker-line', default='')
ap.add_argument('--turn-in-mm', type=float, default=0)
ap.add_argument('--flap-trim-mm', type=float, default=0, help='Klappen: so viel Rand (Falz-Weißraum, Konturlinien aus den Druckdaten) mit der Farbe daneben überdecken')
ap.add_argument('--endpaper-dim', type=float, default=1, help='< 1: Vorsatzpapier dunkler')
ap.add_argument('--paper-scale', type=float, help='Blattdicke im 3D-Buch relativ zum gedruckten Rücken (Viewer-Standard 1,6; 0,9 ≈ echte Dicke mit 3-mm-Pappen)')
ap.add_argument('--plate', choices=['all', 'right', 'none'], default='all', help='Prägung (Plattenrand) um die Abbildungen: überall, nur rechte Seiten, nirgends')
# Veredelung aus den Druckdaten statt aus der Helligkeit geraten (sonst werden z. B. dunkle Fotos auf dem Deckel zu Folie)
ap.add_argument('--finish-mask', help='Form der Veredelung auf dem Vorderdeckel: datei.pdf:seite oder Bild (schwarz = Folie/Prägung, weiß oder transparent = keine), Format wie --front')
ap.add_argument('--finish-mask-spine', help='dasselbe für den Rücken, Format wie --spine')
ap.add_argument('--finish-mask-blind', help='zusätzliche Blindprägung auf dem Vorderdeckel (Form wie --finish-mask): eingedrückt, ohne Farbe, z. B. eine Plakette um das Folienlogo')
ap.add_argument('--finish-layer', help='Ebene (OCG) in den PDFs von --front und --spine, die die Veredelung trägt (z. B. Foil): Maske = mit minus ohne Ebene')
ap.add_argument('--foil-color', help='Folienfarbe, z. B. "#3c2216" (Standard: braune Pigmentfolie)')
ap.add_argument('--foil-print', action='store_true', help='Folie in den Farben des gedruckten Deckels (mehrfarbig); die Maske sagt nur, wo')
ap.add_argument('--foil-rough', type=float, help='Rauheit der Folie, 0,1 glänzend … 0,6 matt (Standard 0,28)')
ap.add_argument('--foil-metal', type=float, help='Metallanteil der Folie (Standard 0,12)')
ap.add_argument('--light', choices=['raking', 'steep'], help='Hauptlicht: Streiflicht (ca. 25°) oder steil (ca. 55°, Standard mit --jacket)')
a = ap.parse_args()
if (a.finish_mask or a.finish_mask_spine or a.finish_layer) and a.finish == 'none':
    sys.exit('--finish-mask / --finish-layer brauchen --finish foil oder wordmark')
if a.finish_mask and a.finish_layer:
    sys.exit('entweder --finish-mask oder --finish-layer')
if a.finish_mask_spine and not a.spine:
    sys.exit('--finish-mask-spine braucht --spine')
if (a.finish_mask_spine or (a.finish_layer and a.spine)) and not (a.jacket and a.finish == 'foil'):
    print('  Hinweis: Folie am Rücken zeigt der Viewer nur mit --jacket --finish foil; die Rückenform wird geschrieben, bleibt aber ungenutzt')
for _spec in (a.finish_mask, a.finish_mask_spine):
    if not _spec: continue
    _p, _, _n = _spec.rpartition(':')
    if _p.lower().endswith('.pdf') and _n.isdigit():
        if not os.path.exists(_p): sys.exit(f'Form {_spec}: Datei fehlt')
        if not 1 <= int(_n) <= len(pymupdf.open(_p)): sys.exit(f'Form {_spec}: Seite {_n} gibt es nicht (1 … {len(pymupdf.open(_p))})')
    elif _spec.lower().endswith('.pdf'): sys.exit(f'Form {_spec}: Seite fehlt (datei.pdf:seite)')
    elif not os.path.exists(_spec): sys.exit(f'Form {_spec}: Datei fehlt')
if a.foil_color:
    import re as _re0
    if not _re0.fullmatch(r'#?[0-9a-fA-F]{6}', a.foil_color): sys.exit(f'--foil-color {a.foil_color}: als #rrggbb angeben')
    a.foil_color = '#' + a.foil_color.lstrip('#').lower()

out, pages_dir = a.out, os.path.join(a.out, 'pages')
os.makedirs(pages_dir, exist_ok=True)
MM = 72 / 25.4


def page_ref(spec):
    path, _, n = spec.rpartition(':')
    return pymupdf.open(path)[int(n) - 1]


def save(img, name, q=82, small=True):
    img = img.convert('RGB')
    img.save(os.path.join(pages_dir, name), quality=q, optimize=True, progressive=True)
    if small and a.px > 1280 and name[:3].isdigit():   # Handy: 1280 px
        img.resize((1280, round(1280 * img.height / img.width)), Image.LANCZOS).save(os.path.join(pages_dir, name[:3] + 's.jpg'), quality=82, optimize=True, progressive=True)


def render(page, width_px, clip=None):
    r = clip or page.rect
    z = width_px / r.width
    img = Image.open(io.BytesIO(page.get_pixmap(matrix=pymupdf.Matrix(z, z), clip=clip).tobytes('png')))
    if clip is None and min(img.size) > 8:   # ganze Seite: Randpixel (Kantenglättung zur Seitengrenze, dunkel) durch die Nachbarn ersetzen
        arr = np.asarray(img.convert('RGB')).copy()
        arr[:, :2] = arr[:, 2:3]; arr[:, -2:] = arr[:, -3:-2]; arr[:2] = arr[2:3]; arr[-2:] = arr[-3:-2]
        img = Image.fromarray(arr)
    return img


inner = pymupdf.open(a.interior)
trim = lambda p: pymupdf.Rect(p.rect.x0 + a.bleed * MM, p.rect.y0 + a.bleed * MM, p.rect.x1 - a.bleed * MM, p.rect.y1 - a.bleed * MM)
t0 = trim(inner[0])
page_mm = [round(t0.width / MM, 1), round(t0.height / MM, 1)]
FLY = 2 if a.flyleaf else 0
n = len(inner) + 4 + 2 * FLY
if n % 2:
    sys.exit('Innenteil braucht eine gerade Seitenzahl')

# Abbildungen je Seite (Texturkoordinaten u0 v0 u1 v1, v von unten, dazu Eckenradius) wie in tools/book-pages.py
smooth, shapes = {}, {}


def is_gradient(doc, xref):
    if xref not in smooth:
        try:
            arr = np.asarray(Image.open(io.BytesIO(doc.extract_image(xref)['image'])).convert('L').resize((128, 128)), dtype=np.float32)
            smooth[xref] = float(np.abs(np.diff(arr, axis=0)).mean() + np.abs(np.diff(arr, axis=1)).mean()) < 0.6
        except Exception:
            smooth[xref] = False
    return smooth[xref]


def prints(doc, page, clip):
    W, H = clip.width, clip.height
    res = []
    for im in page.get_image_info(xrefs=True):
        w, h, (x0, y0, x1, y1) = im['width'], im['height'], im['bbox']
        x0, y0, x1, y1 = max(clip.x0, x0) - clip.x0, max(clip.y0, y0) - clip.y0, min(clip.x1, x1) - clip.x0, min(clip.y1, y1) - clip.y0
        if x1 - x0 < 4 or y1 - y0 < 4 or min(w, h) <= 4 or not im.get('xref') or is_gradient(doc, im['xref']):
            continue
        if a.prints == 'framed' and (x1 - x0) * (y1 - y0) > 0.85 * W * H:
            continue
        r = [round(x0 / W, 4), round(1 - y1 / H, 4), round(x1 / W, 4), round(1 - y0 / H, 4), 0.0]
        if r not in res:
            res.append(r)
    return res[:8]


def detect(img):
    # Abbildungen im gerasterten Seitenbild (wenn das PDF jede Seite als ein Bild enthält): Abweichung vom Papierton, grob verbunden;
    # eine Fläche zählt, wenn sie groß ist (> 6 % der Seite) und dicht (> 45 % der Pixel weichen ab) – Textblöcke sind dünn und fallen raus
    w = 160; h = round(w * img.height / img.width)
    arr = np.asarray(img.convert('RGB').resize((w, h), Image.BOX), dtype=np.float32)
    lum = arr.mean(2); paper = np.median(arr[lum >= np.percentile(lum, 80)], axis=0)
    mask = np.abs(arr - paper).sum(2) > 45
    grown = np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5))) > 0
    seen = np.zeros_like(grown); res = []
    for y in range(h):
        for x in range(w):
            if grown[y, x] and not seen[y, x]:
                stack = [(y, x)]; seen[y, x] = True; y0 = y1 = y; x0 = x1 = x
                while stack:
                    cy, cx = stack.pop()
                    y0, y1, x0, x1 = min(y0, cy), max(y1, cy), min(x0, cx), max(x1, cx)
                    for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                        if 0 <= ny < h and 0 <= nx < w and grown[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True; stack.append((ny, nx))
                bw, bh = x1 - x0 + 1, y1 - y0 + 1
                if bw * bh > 0.06 * w * h and mask[y0:y1 + 1, x0:x1 + 1].mean() > 0.45:
                    res.append([round(x0 / w, 4), round(1 - (y1 + 1) / h, 4), round((x1 + 1) / w, 4), round(1 - y0 / h, 4), 0.0])
    return res[:8]


if a.reprints:   # nur manifest.prints neu, aus den schon gerenderten Seiten
    man = json.load(open(os.path.join(pages_dir, 'manifest.json')))
    man['prints'] = {str(k): r for k in range(3, man['pages'] - 1) if (r := detect(Image.open(os.path.join(pages_dir, f'{k:03d}.jpg'))))}
    json.dump(man, open(os.path.join(pages_dir, 'manifest.json'), 'w'))
    sys.exit(f"→ {len(man['prints'])} Seiten mit Abbildungen")

def clean_border(img, k):   # Randpixel (Kantenglättung zur Seitengrenze) durch die Nachbarn ersetzen, wie bei den Seitenbildern
    arr = np.asarray(img).copy()
    arr[:, :k] = arr[:, k:k + 1]; arr[:, -k:] = arr[:, -k - 1:-k]; arr[:k] = arr[k:k + 1]; arr[-k:] = arr[-k - 1:-k]
    return Image.fromarray(arr)


def finish_form(spec, ref, zoom, border):
    # Form wie für die Druckerei (PDF-Seite oder Bild) → Graustufen in derselben Größe wie das Bild der Fläche: 0 = volle Veredelung, 255 = keine
    path, _, num = spec.rpartition(':')
    W, H = round(ref.rect.width * zoom), round(ref.rect.height * zoom)
    if path.lower().endswith('.pdf') and num.isdigit():
        pg = page_ref(spec)
        if abs(pg.rect.width - ref.rect.width) > 0.3 * MM or abs(pg.rect.height - ref.rect.height) > 0.3 * MM:
            sys.exit(f'Form {spec}: {pg.rect.width / MM:.1f} × {pg.rect.height / MM:.1f} mm, die Fläche ist {ref.rect.width / MM:.1f} × {ref.rect.height / MM:.1f} mm (gleicher Ausschnitt nötig)')
        img = Image.open(io.BytesIO(pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes('png'))).convert('L').resize((W, H))
        ink = 255 - np.asarray(img, np.float32)   # Deckung: 100 % K oder eine helle Sonderfarbe-Ersatzfarbe zählen als volle Fläche, Kantenglättung bleibt
        if ink.max() < 8:
            print(f'  Achtung: Form {spec} ist leer'); return Image.new('L', (W, H), 255)
        ink = np.clip(ink / max(8.0, np.percentile(ink[ink > 8], 95)), 0, 1)
        img = Image.fromarray((255 - ink * 255 + 0.5).astype(np.uint8), 'L')
    else:
        im = Image.open(spec)
        if im.mode in ('I;16', 'I;16B', 'I', 'F'):   # 16 bit / float: erst auf 8 bit skalieren (Pillow schneidet sonst ab)
            a16 = np.asarray(im, np.float32); im = Image.fromarray(np.clip(a16 / (257 if a16.max() > 255 else 1), 0, 255).astype(np.uint8), 'L')
        if abs(im.width / im.height - W / H) > 0.005 * W / H:
            sys.exit(f'Form {spec}: Seitenverhältnis {im.width}:{im.height}, die Fläche {ref.rect.width / MM:.1f} × {ref.rect.height / MM:.1f} mm (gleicher Ausschnitt nötig)')
        dpi = im.info.get('dpi', (0, 0))[0]
        if dpi and dpi >= 72:   # mit Auflösung: auch die Größe in mm prüfen (Beschnitt mitgeliefert → 2–3 mm daneben)
            wmm = im.width / dpi * 25.4
            if abs(wmm - ref.rect.width / MM) > 0.5:
                sys.exit(f'Form {spec}: {wmm:.1f} mm breit bei {dpi:.0f} dpi, die Fläche {ref.rect.width / MM:.1f} mm (ohne Beschnitt anlegen)')
        else:
            print(f'  Hinweis: Form {spec} ohne dpi, nur das Seitenverhältnis geprüft (ohne Beschnitt anlegen)')
        bg = Image.new('RGBA', im.size, (255, 255, 255, 255)); bg.alpha_composite(im.convert('RGBA'))   # transparent = keine Veredelung
        img = bg.convert('RGB').resize((W, H), Image.LANCZOS)
    g = clean_border(img.convert('L'), border)
    if np.asarray(g).min() > 200:
        print(f'  Achtung: Form {spec} ist leer (nichts unter 80 % Weiß)')
    return g


def layer_form(page, zoom, name, border, where):
    # Maske aus einer Ebene: die Seite mit und ohne die Ebene rendern, der Unterschied ist die Form (InDesign: PDF mit „Acrobat-Ebenen erstellen“, ab PDF 1.5)
    doc = page.parent
    ui = [u for u in doc.layer_ui_configs() if u['text'] == name]   # die Ebenen-Schalter wie in Acrobat (set_layer wirkt beim Rendern nicht)
    if not ui:
        sys.exit(f'Ebene „{name}“ fehlt ({where}); vorhanden: {", ".join(u["text"] for u in doc.layer_ui_configs()) or "keine"}')
    shot = lambda: np.asarray(Image.open(io.BytesIO(doc[page.number].get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes('png'))).convert('RGB'), np.float32)
    for u in ui: doc.set_layer_ui_config(u['number'], 2)   # aus
    without = shot()
    for u in ui: doc.set_layer_ui_config(u['number'], 0)   # an
    with_ = shot()
    for u in ui: doc.set_layer_ui_config(u['number'], 2)   # bleibt aus: Seitenbild und Rücken ohne die Ersatzfarbe der Folie
    d = np.abs(with_ - without).max(2)
    if d.max() < 8:
        print(f'  Ebene „{name}“ ändert {where} nichts: keine Veredelung dort')
        return Image.new('L', (d.shape[1], d.shape[0]), 255)
    m = np.clip((d - 2) / 10, 0, 1)   # Deckung, nicht Farbabstand: schon 12 Stufen Unterschied = volle Fläche (Folie über Foto), Kantenglättung bleibt
    mi = Image.fromarray((m * 255).astype(np.uint8), 'L').filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))   # kleine Löcher schließen
    return clean_border(Image.fromarray(255 - np.asarray(mi), 'L'), border)


printmap = {}
finish_mask = {}
front_page = page_ref(a.front)
if a.finish_mask or a.finish_layer:   # gleicher Ausschnitt und gleiche Pixelgröße wie 001.jpg
    z_front = 2048 / front_page.rect.width
    form = finish_form(a.finish_mask, front_page, z_front, 2) if a.finish_mask else layer_form(front_page, z_front, a.finish_layer, 2, 'auf dem Deckel')
    form.save(os.path.join(pages_dir, 'finish-front.png'), optimize=True); finish_mask['front'] = 'finish-front.png'
    front_page = front_page.parent[front_page.number]   # neu laden: mit --finish-layer ist die Ebene jetzt aus
if a.finish_mask_blind:
    if a.finish != 'foil': sys.exit('--finish-mask-blind braucht --finish foil')
    finish_form(a.finish_mask_blind, front_page, 2048 / front_page.rect.width, 2).save(os.path.join(pages_dir, 'finish-blind.png'), optimize=True); finish_mask['blind'] = 'finish-blind.png'
front = render(front_page, 2048)
save(front, '001.jpg', 86, small=False)
save(front.resize((1280, round(1280 * front.height / front.width)), Image.LANCZOS), '001s.jpg', small=False)
poster = front
if 'front' in finish_mask and a.finish == 'foil' and not a.foil_print:   # Platzhalter (flaches Deckelbild): die Veredelung in ihrer Farbe einsetzen (Blindprägung: etwas dunkler als das Papier)
    fm = 1 - np.asarray(Image.open(os.path.join(pages_dir, 'finish-front.png')).resize(front.size), np.float32)[..., None] / 255
    fc = np.array([int((a.foil_color or '#3c2216')[k:k + 2], 16) for k in (1, 3, 5)], np.float32)
    if np.abs(fc - np.median(np.asarray(front.convert('RGB').resize((32, 32)), np.float32).reshape(-1, 3), axis=0)).sum() < 60: fc = fc * 0.78
    poster = Image.fromarray((np.asarray(front.convert('RGB'), np.float32) * (1 - fm) + fc * fm).astype(np.uint8))
save(poster.resize((720, round(720 * front.height / front.width)), Image.LANCZOS), 'poster.jpg', 80, small=False)
PX = a.px
PH = round(PX * page_mm[1] / page_mm[0])
PXMM = PX / page_mm[0]   # Pixel je mm


def inside(flap_spec, flap_left):
    # Deckel innen: Vorsatz (Farbe/Bild), darauf die Klappe des Schutzumschlags an der Vorderkante, mit weichem Schatten an ihrer Kante.
    # Mit --turn-in-mm deckt das Bild die ganze Pappe (Seite + Kante): ringsum das Bezugspapier (Umschlagfarbe), das Vorsatz bis zum Rücken
    # und turn-in mm vor Kopf, Fuß und Vorderkante, die Klappe so hoch wie der Umschlag.
    sq = a.squares_mm if a.turn_in_mm else 0
    BW, BH = round(PXMM * (page_mm[0] + sq)), round(PXMM * (page_mm[1] + 2 * sq))
    ti = round(PXMM * a.turn_in_mm)
    pw, ph = (BW - ti, BH - 2 * ti) if a.turn_in_mm else (BW, BH)
    if a.endpaper:
        pd = endpaper(pw, ph, back=not flap_left)
    else:
        pd = Image.new('RGB', (pw, ph), (255, 255, 255))
    base = Image.new('RGB', (BW, BH), tuple(int(jacket_rgb[k]) for k in range(3)) if a.turn_in_mm else (255, 255, 255))
    px0 = ti if flap_left else 0   # Vorderkante links (Vorderdeckel innen) oder rechts (Rückdeckel innen); am Rücken bis zur Kante
    base.paste(pd, (px0, ti))
    if a.turn_in_mm:   # Kante des Vorsatzpapiers: ein Hauch Schatten auf dem Einschlag
        arr = np.asarray(base, np.float32).copy()
        for k in range(6):
            f = 1 - 0.16 * (1 - k / 6) ** 2
            for y in (ti - 1 - k, ti + ph + k):
                if 0 <= y < BH: arr[y, px0:px0 + pw] *= f
            x = px0 - 1 - k if flap_left else pw + k
            if 0 <= x < BW: arr[ti:ti + ph, x] *= f
        base = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    if not flap_spec:
        return base
    fp = page_ref(flap_spec)
    fw = round(PXMM * fp.rect.width / MM)
    flap = render(fp, fw).resize((fw, BH))
    if a.flap_trim_mm:   # Falzkante und Kontur aus den Druckdaten: die Randspalten mit der Farbe daneben füllen
        arr = np.asarray(flap.convert('RGB')).copy(); k = max(1, round(PXMM * a.flap_trim_mm)); kv = max(1, round(PXMM * 0.4))
        arr[:, :k] = arr[:, k:k + 1]; arr[:, -k:] = arr[:, -k - 1:-k]; arr[:kv] = arr[kv:kv + 1]; arr[-kv:] = arr[-kv - 1:-kv]
        flap = Image.fromarray(arr)
    fx = 0 if flap_left else BW - flap.width
    sh = np.ones((BH, BW), np.float32)
    edge = fx + flap.width if flap_left else fx
    for k in range(round(24 * PX / 1280)):   # Schatten auf dem Vorsatz neben der Klappenkante
        x = edge + k if flap_left else edge - 1 - k
        if 0 <= x < BW: sh[:, x] = 1 - 0.28 * (1 - k / (24 * PX / 1280)) ** 2
    arr = np.asarray(base, np.float32) * sh[:, :, None]
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    out.paste(flap, (fx, 0))
    return out


def endpaper(w, h, back=False):   # Vorsatzpapier in w × h px (mit --endpaper-dim abgedunkelt); hinten --endpaper-back, wenn angegeben
    img = render(page_ref(a.endpaper_back if back and a.endpaper_back else a.endpaper), w).resize((w, h)).convert('RGB')
    if a.endpaper_dim != 1:
        img = Image.fromarray(np.clip(np.asarray(img, np.float32) * a.endpaper_dim, 0, 255).astype(np.uint8))
    return img


def plain_rgb(spec):   # Farbe einer einfarbigen Umschlagseite
    c = np.asarray(render(page_ref(spec), 64).convert('RGB'), np.float32).reshape(-1, 3)
    return np.median(c, axis=0)


jacket_rgb = plain_rgb(a.back_plain) if a.back_plain else np.median(np.asarray(front.convert('RGB').resize((32, 32)), np.float32).reshape(-1, 3), axis=0)


def back_cover():
    # Rückseite: wie im Umschlag-PDF, oder neu gesetzt (Grund einer einfarbigen Seite, Sticker mittig, darunter eine Zeile)
    src = page_ref(a.back)
    if not (a.back_plain and a.sticker_mm):
        return render(src, PX)
    x0, y0, x1, y1 = (float(v) * MM for v in a.sticker_mm.split(','))
    doc = pymupdf.open(); pg = doc.new_page(width=src.rect.width, height=src.rect.height)
    bp = page_ref(a.back_plain)
    pg.show_pdf_page(pg.rect, bp.parent, bp.number)
    w, h = x1 - x0, y1 - y0
    line = 3.6 * MM if a.sticker_line else 0
    nx = (pg.rect.width - w) / 2
    pg.draw_rect(pymupdf.Rect(nx, y0 - line, nx + w, y1), color=None, fill=(1, 1, 1))
    pg.show_pdf_page(pymupdf.Rect(nx, y0, nx + w, y1), src.parent, src.number, clip=pymupdf.Rect(x0, y0, x1, y1))
    if a.sticker_line:   # Zeile über der ISBN, mittig
        fs = 7.5; tw = pymupdf.get_text_length(a.sticker_line, fontname='helv', fontsize=fs)
        pg.insert_text((nx + (w - tw) / 2, y0 - line + 2.75 * MM), a.sticker_line, fontname='helv', fontsize=fs, color=(0, 0, 0))
    return render(pg, PX)


if a.covers_only:
    man = json.load(open(os.path.join(pages_dir, 'manifest.json'))); n = man['pages']
save(inside(a.front_flap, True), '002.jpg'); save(inside(a.back_flap, False), f'{n - 1:03d}.jpg')
if a.flyleaf:   # fliegendes Vorsatz: vorn Seiten 3 und 4, hinten n-3 und n-2
    fl = endpaper(PX, PH) if a.endpaper else Image.new('RGB', (PX, PH), (255, 255, 255))
    for k in (3, 4, n - 3, n - 2):
        save(fl, f'{k:03d}.jpg')
for i, p in enumerate([] if a.covers_only else inner):
    clip = trim(p)
    img = render(p, PX, clip)
    save(img, f'{i + 3 + FLY:03d}.jpg')
    r = detect(img) if a.prints == 'detect' else prints(inner, p, clip)
    if r:
        printmap[str(i + 3 + FLY)] = r
    print(f'\r  Seite {i + 1}/{len(inner)}', end='', flush=True)
print()
save(back_cover(), f'{n:03d}.jpg')


def edge_atlas():
    # Schnittfarben: je Blatt (Spalte) sechs Bänder à 64 Zeilen: Vorderseite (Vorderkante, Kopf, Fuß), dann Rückseite (dieselben).
    # Vorderkante: Zeile 0 = oben an der Seite; Kopf und Fuß: Zeile 0 = Vorderkante, Zeile 63 = Rücken. Farbe aus dem äußersten halben
    # Millimeter jeder Seite; der Viewer zeigt sie nur als dünne Schicht an der jeweiligen Oberfläche des Blatts (das Papier innen bleibt weiß).
    S = n // 2
    atlas = np.full((384, S, 3), 255, np.float32)
    def bands(path, right):
        im = np.asarray(Image.open(path).convert('RGB'), np.float32); H, W = im.shape[:2]; k = max(2, round(0.5 * W / page_mm[0]))
        fore = im[:, W - k:] if right else im[:, :k]
        fore = fore.mean(1)
        head, foot = im[:k].mean(0), im[H - k:].mean(0)
        if not right: head, foot = head[::-1], foot[::-1]   # Rückseite: Vorderkante links, also Rücken rechts
        rs = lambda v: np.stack([np.interp(np.linspace(0, len(v) - 1, 64), np.arange(len(v)), v[:, c]) for c in range(3)], 1)
        return rs(fore), rs(head), rs(foot)
    for j in range(1, S - 1):
        f = bands(os.path.join(pages_dir, f'{2 * j + 1:03d}.jpg'), True); b = bands(os.path.join(pages_dir, f'{2 * j + 2:03d}.jpg'), False)
        for o, (fore, head, foot) in ((0, f), (192, b)):
            atlas[o:o + 64, j] = fore                  # Zeile 0 = oben an der Seite
            atlas[o + 64:o + 128, j] = head[::-1]      # letzte Zeile = am Rücken
            atlas[o + 128:o + 192, j] = foot[::-1]
    Image.fromarray(np.clip(atlas, 0, 255).astype(np.uint8)).save(os.path.join(pages_dir, 'edges.png'))


edge_atlas()


def thumbs():
    # Vorschau aller Seiten in einem Bild (64 × 80 px je Seite): der Viewer zeigt sie sofort, bis die Seite in voller Auflösung geladen ist
    tw, th = 64, round(64 * page_mm[1] / page_mm[0]); cols = int(np.ceil(np.sqrt(n))); rows = int(np.ceil(n / cols))
    sheet = Image.new('RGB', (cols * tw, rows * th), (255, 255, 255))
    for k in range(n):
        sheet.paste(Image.open(os.path.join(pages_dir, f'{k + 1:03d}.jpg')).convert('RGB').resize((tw, th), Image.LANCZOS), ((k % cols) * tw, (k // cols) * th))
    sheet.save(os.path.join(pages_dir, 'thumbs.jpg'), quality=80, optimize=True, progressive=True)
    return [cols, rows, tw, th]


extra_thumbs = thumbs()
spine_mm = 0
if a.spine:
    sp = page_ref(a.spine)
    spine_mm = round(sp.rect.width / MM, 2)
    z = 4096 / sp.rect.height   # Rücken scharf: die Prägung wird daraus gerechnet
    if a.finish_mask_spine or a.finish_layer:
        form = finish_form(a.finish_mask_spine, sp, z, 4) if a.finish_mask_spine else layer_form(sp, z, a.finish_layer, 4, 'am Rücken')
        form.save(os.path.join(pages_dir, 'finish-spine.png'), optimize=True); finish_mask['spine'] = 'finish-spine.png'
        sp = sp.parent[sp.number]
    arr = np.asarray(Image.open(io.BytesIO(sp.get_pixmap(matrix=pymupdf.Matrix(z, z)).tobytes('png'))).convert('RGB')).copy()
    arr[:, :4] = arr[:, 4:5]; arr[:, -4:] = arr[:, -5:-4]; arr[:4] = arr[4:5]; arr[-4:] = arr[-5:-4]   # Randspalten (Kantenglättung zur Seitengrenze, dunkel) durch die Farbe daneben ersetzen: der Viewer zieht sie in die Breite
    save(Image.fromarray(arr), 'spine.jpg', 86, small=False)
def avg_hex(img):
    c = np.asarray(img.convert('RGB').resize((32, 32)), np.float32).reshape(-1, 3)
    return '#%02x%02x%02x' % tuple(int(v) for v in np.median(c, axis=0))


extra = {'paper': {'grain': a.paper_grain, 'relief': a.paper_relief, 'tone': a.paper_tone, **({'white': a.paper_white} if a.paper_white != 1 else {}), **({'ink': a.paper_ink} if a.paper_ink != 1 else {})}}
if a.squares_mm != 0.2: extra['squaresMm'] = a.squares_mm
extra['edges'] = 2   # Format 2: Vorder- und Rückseite getrennt
if a.paper_scale: extra['paperScale'] = a.paper_scale
if a.plate != 'all': extra['plate'] = a.plate
extra['thumbs'] = extra_thumbs
if a.px > 1280: extra['small'] = True
if a.turn_in_mm: extra['insideBoard'] = True
if a.groove_mm: extra['groove'] = a.groove_mm
if a.headband: extra['headband'] = a.headband
if finish_mask: extra['finishMask'] = finish_mask
foil = {k: v for k, v in (('color', a.foil_color), ('rough', a.foil_rough), ('metal', a.foil_metal)) if v is not None}
if a.foil_print: foil['fromPrint'] = True
if foil: extra['foil'] = foil
if a.light: extra['light'] = a.light
if a.case and not a.jacket: extra['case'] = True
if a.cover_color: extra['coverColor'] = a.cover_color
if a.jacket:
    extra['jacket'] = True
    extra['jacketColor'] = '#%02x%02x%02x' % tuple(int(v) for v in jacket_rgb)   # Umschlagfarbe für die umgeschlagenen Kanten
    if a.endpaper: extra['caseColor'] = avg_hex(render(page_ref(a.endpaper), 64))  # Hardcover/Vorsatz für Kopf und Fuß der Deckel
if a.covers_only:
    for k in ('foil', 'light'): man.pop(k, None)   # nur, was dieser Aufruf angibt
    old_mask = man.pop('finishMask', {}) or {}
    if not a.spine and 'spine' in old_mask: finish_mask.setdefault('spine', old_mask['spine']); extra['finishMask'] = finish_mask   # Rücken nicht neu: seine Form bleibt
    man.update({'finish': a.finish, 'title': a.title, 'v': int(time.time()), **extra}); printmap = man.get('prints', {})
    json.dump(man, open(os.path.join(pages_dir, 'manifest.json'), 'w'))
else:
    json.dump({'pages': n, 'spineMm': spine_mm, 'coverMm': a.cover_mm, 'pageMm': page_mm, 'finish': a.finish, 'title': a.title,
               'v': int(time.time()), 'prints': printmap, **extra}, open(os.path.join(pages_dir, 'manifest.json'), 'w'))

# Player: app.js, three, index.html und player.js aus player/; Logo, Menü, PDF und Boden über manifest.player
src = os.path.join(ROOT, 'player')
for f in os.listdir(src):   # alle Dateien des Players (app.js, player.js, book-source.js, index.html, embed.html …)
    if os.path.isfile(os.path.join(src, f)) and not f.startswith('.'): shutil.copy(os.path.join(src, f), os.path.join(out, f))
shutil.copytree(os.path.join(src, 'vendor'), os.path.join(out, 'vendor'), dirs_exist_ok=True)
os.makedirs(os.path.join(out, 'assets'), exist_ok=True)
player = {'title': a.title}
if a.brand_logo:
    ext = os.path.splitext(a.brand_logo)[1].lower()
    shutil.copy(a.brand_logo, os.path.join(out, 'assets', 'logo' + ext)); player['logo'] = 'assets/logo' + ext
if a.brand_text: player['brand'] = a.brand_text
if a.home: player['home'] = a.home
menu = []
for m in a.menu:
    label, _, href = m.partition('|')
    if not href: sys.exit(f'--menu "{m}": als "Name|https://…" angeben')
    menu.append({'label': label.strip(), 'href': href.strip()})
if menu: player['menu'] = menu
if a.pdf:
    shutil.copy(a.pdf, os.path.join(out, 'assets', 'buch.pdf')); player['pdf'] = {'href': 'assets/buch.pdf', 'name': a.pdf_name or os.path.basename(a.pdf)}
man = json.load(open(os.path.join(pages_dir, 'manifest.json')))
man['player'] = player
man['nav'] = a.nav
man['autoplay'] = not a.no_autoplay
man['view'] = 'top'
if a.intro: man['intro'] = True
if a.floor: man['floor'] = a.floor
if a.cover_paper_tint: man['coverPaper'] = {**man.get('coverPaper', {}), 'tint': [float(v) for v in a.cover_paper_tint.split(',')]}
json.dump(man, open(os.path.join(pages_dir, 'manifest.json'), 'w'))
html = open(os.path.join(out, 'index.html'), encoding='utf-8').read().replace('<title>Blackwell</title>', f'<title>{a.title}</title>')
html = html.replace('src="./app.js"', f'src="./app.js?v={int(time.time())}"').replace('src="./player.js"', f'src="./player.js?v={int(time.time())}"')
open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(html)
print(f'→ {out}: {n} Seiten, {page_mm[0]} × {page_mm[1]} mm, Rücken {spine_mm} mm, {len(printmap)} Seiten mit Abbildungen')
