# Blackwell

**3D-Buch-Framework: gedruckte Bücher als blätterbares Objekt im Netz.** By [html67](https://www.html67.org).

Aus einem Ordner mit Bildern und einer kurzen `book.yaml` entsteht ein Hardcover, das man im Browser dreht und durchblättert. Der
Hausstil folgt den Katalogen von Sven Békési: anthrazitfarbener Karton, die Wortmarke weiß und eingeprägt, Bilder als Vorsatz über die
Doppelseite, magentafarbenes Kapitalband, Seiten mit Papierstruktur. Ebenso gehen raues Bezugspapier mit Blindprägung oder Heißfolie.
Dazu die PDF und eine einzige `.book`-Datei, die jede Website mit einem Tag zeigt:

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/svekesi/blackwell@main/book.js"></script>
<book src="katalog.book" title="Katalog 2026" controls nav intro autoplay full></book>
```

**Live ansehen:** <https://svenbekesi.de/x/blackwell/> (Spiegel: <https://svekesi.github.io/blackwell/>)

Benannt nach Elizabeth Blackwell (1707–1758), die für *A Curious Herbal* 500 Tafeln selbst zeichnete, stach und kolorierte.

## Schnellstart

```bash
git clone https://github.com/svekesi/blackwell && cd blackwell
./setup.sh                                  # Python-Umgebung; braucht Python 3.10+ und Google Chrome
./blackwell bauen books/beispiel            # baut das Beispiel im Hausstil (books/html67: die Live-Demo, raues Pink, weiße Plakette eingeprägt, Logo in farbiger Folie, jede Folie eine Doppelseite)
./blackwell zeigen books/beispiel           # http://127.0.0.1:4410/…
```

Ein eigenes Buch:

```bash
./blackwell neu katalog --titel "Katalog 2026" --autor "Dein Name" --bilder ~/Bilder/katalog     # Hausstil
./blackwell neu katalog2 --titel "Katalog 2026" --bilder ~/Bilder/katalog \
  --bezug orange --veredelung folie-braun --schrift grotesk                                        # Bezugspapier mit Heißfolie
./blackwell bauen books/katalog
```

Das Ergebnis liegt in `books/katalog/out/`: `katalog-2026.book` (alles in einer Datei), `player/` (derselbe Inhalt als Ordner, läuft auf
jedem Server) und `druck/…pdf`.

### Geführt im Chat (Claude Code)

Das Repo bringt einen Skill mit: den Ordner in Claude Code öffnen und **„neues Buch“** schreiben. Er fragt nach Titel, Logo, Bildern,
Format, Bezugspapier, Prägung und Schrift, legt das Buch an, baut es und zeigt es. Mit `./setup.sh --skill` steht der Skill in jedem
Ordner zur Verfügung.

## book.yaml

```yaml
titel: Maria Musterfrau
untertitel: Werkverzeichnis 2024–2026
autor: Maria Musterfrau
format: quadrat              # quadrat 210×210 · hoch 200×250 · gross 240×300 · quer 297×210 · [Breite, Höhe]
logo: titel                  # titel = Wortmarke aus dem Titel, oder eine Datei (SVG / PNG mit Transparenz)
deckel:
  bezug: karton-anthrazit    # Karton (matt, feines Korn): karton-anthrazit -schwarz -weiss
                             # Bezugspapier (rau): naturweiss sand kraft orange rot bordeaux blau petrol gruen grau anthrazit schwarz · "#rrggbb"
  veredelung: weiss-gepraegt # weiss-gepraegt (weiß gedruckt, eingeprägt, satiniert) · keine
                             # nur auf Bezugspapier: blind · folie-braun -schwarz -weiss -rot -gold -silber
                             # folie-druck: Folie in den Farben des Logos, auch mehrfarbig (Logo farbig anlegen)
  # blind: plakette.svg      # dazu eine Fläche blind geprägt (gleiche viewBox wie das Logo), z. B. eine Plakette um das Folienlogo
  # blind_farbe: "#f6f4f0"   # die Fläche zusätzlich in dieser Farbe gedruckt (z. B. weiße Plakette), auch am Rücken
  # struktur: 1.5 · korn: 30 # Relief des Bezugspapiers (1 normal, 2 sehr rau) und Größe der Struktur (Kachel in mm, Standard 18)
  # licht: raking            # raking (Streiflicht, zeigt die Struktur) · steep · folie: {rough: 0.3, metal: 0.1}  Glanz der Folie
  schrift: jost              # jost (geometrisch, klein) · grotesk breit kunst antiqua elegant plakat rund futura
  wortmarke: "maria\nmusterfrau"
  logo_breite: 0.68          # Anteil der Seitenbreite
  logo_position: unten       # unten · mitte · oben (unten/oben: Abstand zum Rand wie seitlich)
  ruecken: titel             # titel · logo · leer
  kapitalband: magenta       # passend · schwarz weiss braun rot magenta blau · "#rrggbb"
innen:
  papier: natur-rau          # natur-rau · natur-fein · bilderdruck-matt
  vorsatz:                   # Bilder als Doppelseite über Deckel innen und erstes/letztes Blatt; oder dunkel · hell · "#rrggbb"
    vorne: bilder/01_Ufer.jpg
    hinten: bilder/10_Feld.jpg
  mindestdicke: 10           # mm Buchblock: auch wenige Seiten sehen nach Buch aus
  # bund: 2.5                # mm: Doppelseiten zeigen die Mitte auf beiden Seiten, im Falz geht keine Schrift verloren (Folien, Pläne)
web:
  home: https://example.com  # Link hinter dem Logo oben links
  menu: [{name: Arbeiten, link: "https://example.com/arbeiten"}]
  kamerafahrt: true          # Auftakt: flach über den Deckel, am Rücken entlang, zurück nach oben
seiten:
- titel
- doppelseite: bilder/04_Stadt.jpg           # randlos über beide Seiten (fokus: "50% 35%")
- text: texte/vorwort.md
- werk: bilder/02_Figur.jpg                  # rechts das ganze Bild mit Unterschrift, links ein Ausschnitt
  unterschrift: Figur I, Tusche auf Papier, 70 × 50 cm, 2024
- vollbild: bilder/03_Stadt.jpg
- impressum
```

Fehlt `seiten`, setzt Blackwell die Folge selbst: Querformate als Doppelseite, alles andere als Werk; `neu` nimmt das erste und das
letzte Querformat als Vorsatz. Materialien, Folien, Papiere und
Schriften stehen in [`materialien.yaml`](materialien.yaml) und lassen sich dort ergänzen.

**Styleguide.** Großflächig und ruhig: Bilder randlos über die Doppelseite, Werke einzeln rechts mit kleiner grauer Unterschrift, viel
Weiß, eine Schrift, keine Rahmen. Der Deckel trägt nur die Wortmarke oder das Logo, geprägt, im unteren Drittel; wer das Buch aufschlägt,
sieht zuerst ein Bild über die ganze Doppelseite.

## Einbetten

**`<book>` (html67).** Eine Zeile Script, dann das Element; Attribute wie bei `<video>`:

| Attribut | Wirkung |
|---|---|
| `src` | `.book`-Datei oder Ordner eines Buchs (`…/player/`) |
| `title` | Titel des Werks |
| `controls` | Pfeile, Zoom, Download; `controlslist="noarrows nozoom nodownload"` nimmt einzelne weg |
| `nav` | Logo oben links und Burger-Menü oben rechts aus der Buchdatei, weiß und schwebend |
| `intro` | Kamerafahrt zum Auftakt |
| `autoplay` | blättert von selbst, wenn niemand etwas tut |
| `wheel` | das Mausrad blättert (sonst scrollt die Seite weiter) |
| `page="12"` | aufgeschlagen bei Seite 12 |
| `background="#1a1a1a"` | Farbe des Tischs |
| `full` | volle Fensterbreite, randlos, Höhe des Bildschirms |
| `height`, `ratio` | Höhe (`80vh`) oder Seitenverhältnis (`16/9`) |
| `caption`, `credit`, `license`, `cite` | Zeile unter dem Buch (Medien-Nachweise wie in html67) |

Kinder von `<book>` (z. B. ein `<img>` vom Deckel) sind der Ersatz ohne JavaScript. Mit der html67-Runtime:
`defineBare({ book: 'wl-book' })`; ohne sie wertet `book.js` das Tag selbst auf. Mehr in [docs/html67.md](docs/html67.md).

**iframe.** Den Ordner `out/player/` hochladen; `…/embed.html` ist ein Generator, in dem man Werkzeuge, Kamerafahrt, Hintergrund,
Startseite und Größe einstellt und den Code kopiert (iframe oder `<book>`). Kurz: `./blackwell einbetten books/katalog --url https://…/`.

Eingebettet scrollt das Mausrad die Website, senkrechtes Wischen auch; quer wischen, klicken und die Pfeile blättern.

## Die .book-Datei

Ein ZIP ohne Kompression mit Konfiguration, Deckel, Seiten, Formen der Prägung, Schnitt und PDF. Der Player liest per HTTP-Range nur,
was er gerade braucht. Aufbau: [docs/book-format.md](docs/book-format.md).

## Fertige Druckdaten

PDFs aus InDesign oder Affinity gehen direkt durch den Exporter, die Prägung kommt aus einer Formseite oder einer Ebene:

```bash
.venv/bin/python tools/export.py --interior innen.pdf --bleed 3 --front umschlag.pdf:1 --spine umschlag.pdf:2 --back umschlag.pdf:3 \
  --jacket --finish foil --finish-mask umschlag.pdf:4 --foil-color "#3c2216" --out ordner --title "Katalog"
```

## Aufbau

```
book.js              <book>-Element
player/              der Player (three.js, ohne Build): app.js, book-source.js (.book lesen), embed.html
tools/blackwell.py   neu · bauen · zeigen · einbetten        tools/export.py   PDFs → Seiten, Formen, Schnitt, Manifest
tools/golden.mjs     Vergleichsbilder (vor/nach einem Umbau am Player)
templates/druck.css  Druckseiten (Styleguide)                 materialien.yaml  Formate, Bezüge, Folien, Papiere, Schriften
schriften/           Deckelschriften (SIL Open Font License)  books/beispiel/   Beispielbuch · books/html67/ Demo
```

## Urheber

© 2026 Sven Békési. Urheber und Rechte: siehe [LICENSE](LICENSE). three.js (MIT) und die Schriften (OFL) tragen ihre eigenen Lizenzen.
