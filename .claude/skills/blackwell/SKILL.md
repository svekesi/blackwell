---
name: blackwell
description: Legt mit Blackwell ein gedrucktes Buch als 3D-Objekt an (Katalog, Werkverzeichnis, Bildband) und führt im Chat durch Titel, Logo, Bilder, Format, Bezugspapier, Prägung/Heißfolie und Schrift; baut PDF, .book-Datei und Player und liefert den Embed-Code (<book>-Tag oder iframe). Benutzen, wenn jemand ein Buch, einen Katalog oder ein 3D-Buch anlegen, ändern, ansehen oder in eine Website einbetten will.
---

# Blackwell: ein Buch anlegen

Blackwell liegt in `BLACKWELL_HOME` (im Repo selbst: der Ordner, in dem `./blackwell` liegt). Alle Befehle von dort ausführen.
Fehlt `.venv`, zuerst `./setup.sh` laufen lassen (legt die Python-Umgebung an; Chrome muss installiert sein).

## 1. Fragen (eine Runde, kurz)

Frag nur, was fehlt. Nenn bei jeder Frage den Standard, damit die Person einfach „passt“ sagen kann.

1. **Titel**, Untertitel, Name (Autorin/Autor oder Haus).
2. **Logo**: Gibt es eine Datei (SVG oder PNG mit Transparenz)? Sie wird auf den Deckel geprägt. Ohne Datei setzt Blackwell den Titel
   als große Wortmarke in der Deckelschrift (das ist der Standard und sieht meist besser aus als ein kleines Logo).
3. **Bilder**: Welcher Ordner? Dateinamen werden zu Unterschriften (`03_Titel, Technik, Maße, Jahr.jpg` → „Titel, Technik, Maße, Jahr“).
4. **Format**: `quadrat` 210 × 210 (Standard), `hoch` 200 × 250, `gross` 240 × 300, `quer` 297 × 210 oder eigene Maße.
5. **Deckel**: Karton, matt mit feinem Korn (`karton-anthrazit` = Hausstil und Standard, `karton-schwarz`, `karton-weiss`), oder raues
   Bezugspapier: naturweiss, sand, kraft, orange, rot, bordeaux, blau, petrol, gruen, grau, anthrazit, schwarz, eigene Farbe `#rrggbb`.
6. **Veredelung** der Wortmarke bzw. des Logos: `weiss-gepraegt` (weiß gedruckt, eingeprägt, satiniert; Standard, für dunkle Deckel),
   `keine`; nur auf Bezugspapier auch `blind` (Blindprägung), `folie-braun`, `folie-schwarz`, `folie-weiss`, `folie-rot`, `folie-gold`,
   `folie-silber` (dann wird der Rückentitel mitgeprägt), `folie-druck` (Folie in den Farben des Logos, auch mehrfarbig: das Logo
   farbig anlegen, z. B. Silber `#c9cbd0` und Pink; Beispiel `books/html67`). Mit Folie geht zusätzlich `deckel.blind: datei.svg`: eine
   Fläche blind geprägt (gleiche viewBox wie das Logo), etwa eine Plakette um das Folienlogo; `deckel.blind_farbe` druckt sie dazu farbig (z. B. weiß); `deckel.struktur`
   (1 normal, 2 sehr rau), `deckel.korn` (Größe der Struktur in mm) und `deckel.licht: raking | steep` stellen Papier und Licht ein,
   `deckel.folie: {rough, metal}` den Glanz. Folien oder Pläne als `doppelseite` mit `innen.bund: 2.5` (mm), damit im
   Falz keine Schrift verschwindet; Bilder mit Schrift mindestens 4000 px breit anlegen.
7. **Deckelschrift**: jost (geometrisch, klein geschrieben; Standard), grotesk (schmal, kräftig), breit, kunst, antiqua, elegant, plakat,
   rund, futura.
8. Optional: Vorwort (Text oder Datei), Website (Link hinter dem Logo), Menüpunkte für das Burger-Menü.

Hausstil (Standard, wie die Kataloge von Sven Békési): karton-anthrazit + weiss-gepraegt + jost, Wortmarke klein in zwei Zeilen im unteren
Drittel, Kapitalband magenta, vorn und hinten ein Bild als Vorsatz über die Doppelseite. Andere gute Paare: sand + blind + grotesk ·
orange + folie-braun + grotesk · schwarz + folie-weiss + plakat · naturweiss + folie-schwarz + antiqua · bordeaux + folie-gold + elegant.

## 2. Anlegen

```bash
./blackwell neu <name> --titel "…" --untertitel "…" --autor "…" --bilder <ordner> \
  [--format quadrat] [--bezug karton-anthrazit] [--veredelung weiss-gepraegt] [--schrift jost] [--logo <datei>] [--vorwort <datei-oder-text>] [--home https://…]
```

Das schreibt `books/<name>/book.yaml` mit einer Seitenfolge nach dem Styleguide. Danach `book.yaml` durchsehen und anpassen:

- `deckel.wortmarke: "zeile\nzeile"` bricht die Wortmarke von Hand um (kurze Zeilen, 2–4), `logo_breite` (Anteil der Seitenbreite,
  Wortmarke 0.68–0.8, Logo 0.42), `logo_position: unten | mitte | oben` (unten/oben: Abstand zum Rand wie seitlich).
- `deckel.ruecken: titel | logo | leer`, `kapitalband: magenta | passend | schwarz | weiss | braun | rot | blau`.
- `innen.papier: natur-rau | natur-fein | bilderdruck-matt`, `vorsatz: {vorne: bild, hinten: bild}` (Doppelseite über Deckel innen und
  erstes/letztes Blatt; `neu` nimmt das erste und letzte Querformat) oder `dunkel | hell | #rrggbb` (dann mit fliegendem Vorsatzblatt),
  `mindestdicke` (mm Buchblock, Standard 10: das Buch wirkt nie wie ein Heft).
- `web.menu: [{name: …, link: …}]`, `web.home`, `web.kamerafahrt`, `web.autoplay`, `web.pdf`, `web.boden` (Farbe des Tischs).

## 3. Styleguide (Seitenfolge)

Großflächig, viel Weiß, wenige Regeln:

- **Doppelseite** (`doppelseite: bild`): ein Bild randlos über beide Seiten. Für Querformate, Totalen, Details. Mit `fokus: "50% 35%"`
  den Ausschnitt so legen, dass der Falz nicht durch ein Gesicht läuft.
- **Werk** (`werk: bild`): rechts das ganze Bild mit Unterschrift, links ein randloser Ausschnitt desselben Bilds (`zoom`, `fokus`;
  `detail: false` lässt die linke Seite weg).
- **Vollbild** (`vollbild: bild`): eine Seite randlos. **Text** (`text: datei.md`): eine schmale Spalte, höchstens eine Seite je Eintrag.
- Anfang: das Vorsatz-Bild, `titel`, dann eine starke Doppelseite. Ende: `impressum`, das hintere Vorsatz-Bild. Abwechseln: nach zwei,
  drei Werken wieder eine Doppelseite.
- Keine Rahmen, keine Schatten, keine zweite Schrift im Innenteil. Unterschriften klein und grau an der Grundlinie.

## 4. Bauen und zeigen

```bash
./blackwell bauen books/<name>            # PDF, 3D-Buch (out/player), out/<titel>.book, Vorschaubild; --schnell für Entwürfe
./blackwell zeigen books/<name>           # lokaler Server, nennt die Adressen (Buch, Einbetten, <book>-Demo)
```

Zeig das Ergebnis im Browser (Vorschau-Server bzw. die genannte Adresse) und prüf selbst, bevor du es vorlegst: Deckel (Wortmarke nicht
abgeschnitten, Abstände), Rücken lesbar, erste Doppelseite, eine Werk-Seite. Bricht der Build mit „läuft über“ ab, ist ein Text zu lang.
Änderungswünsche: `book.yaml` ändern, neu bauen.

## 5. Einbetten

In eine Website (volle Breite, randlos, Logo und Burger-Menü weiß schwebend oben links und rechts):

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/svekesi/blackwell@main/book.js"></script>
<book src="https://…/<titel>.book" title="…" controls nav intro autoplay full></book>
```

`<book>` ist html67-kompatibel (bare Name zu `<wl-book>`). Attribute: `controls` (+ `controlslist="noarrows nozoom nodownload"`), `nav`,
`intro` (Kamerafahrt), `autoplay`, `wheel`, `page`, `background`, `full`, `height`/`ratio`, `caption`/`credit`/`license`/`cite`.
Die `.book`-Datei auf den eigenen Server legen (er sollte Range-Anfragen können; sonst wird sie ganz geladen).
Ohne Script: den Ordner `out/player/` hochladen und `./blackwell einbetten books/<name> --url https://…/` aufrufen (iframe-Code);
feiner einstellen lässt es sich im Embed-Generator des Buchs: `…/embed.html`.

## Fertige Druckdaten statt book.yaml

Für PDFs aus InDesign/Affinity direkt `tools/export.py` (siehe Kopf der Datei): `--front`, `--spine`, `--back`, `--interior`, Prägung aus
einer Formseite `--finish-mask datei.pdf:seite` oder einer Ebene `--finish-layer Foil`.
