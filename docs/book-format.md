# Das .book-Format (blackwell-book/1)

Eine `.book`-Datei ist ein ZIP-Archiv, dessen Einträge **nicht komprimiert** sind (Methode „stored“; die Bilder sind es schon). So liest
der Player per HTTP-Range erst das Inhaltsverzeichnis am Dateiende und dann jede Datei einzeln, wenn er sie braucht. Kann der Server kein
Range, wird die Datei einmal ganz geladen. MIME-Typ: `application/x-blackwell-book`.

```
mimetype              application/x-blackwell-book (erster Eintrag)
book.json             Konfiguration (unten)
cover.jpg             Deckel flach (Vorschau, Ersatzbild)
pages/001.jpg …       Seiten: 1 Vorderseite, 2 Deckel innen, 3 … Innenteil, n−1 Rückdeckel innen, n Rückseite
pages/001s.jpg …      dieselben in 1280 px für Telefone (wenn small: true)
pages/spine.jpg       Rücken
pages/finish-front.png, finish-spine.png   Formen der Veredelung: schwarz = Prägung/Folie, weiß = keine
pages/edges.png       Farben am Buchschnitt je Blatt (Vorderkante, Kopf, Fuß)
pages/thumbs.jpg      alle Seiten klein in einem Bild (sofort sichtbar, bis die Seite geladen ist)
pages/poster-l.jpg, poster-p.jpg   Vorschaubild: genau der erste Anblick im Player (quer / hoch)
assets/logo.*         Logo für oben links (wird weiß dargestellt)
assets/buch.pdf       die PDF zum Herunterladen
```

## book.json

| Schlüssel | Bedeutung |
|---|---|
| `format` | `"blackwell-book/1"` |
| `pages`, `pageMm` | Seitenzahl (mit Deckeln), Format in mm `[Breite, Höhe]` |
| `spineMm`, `coverMm`, `paperScale` | Rückenbreite, Pappe, Blattdicke relativ zum Rücken |
| `jacket`, `jacketColor`, `caseColor` | Bezug aus Papier, seine Farbe, Farbe des Vorsatzes |
| `squaresMm`, `groove`, `headband` | Kante der Deckel über dem Block, Falz (mm vom Rücken), Farbe des Kapitalbands |
| `finish`, `finishMask` | `none` · `foil` · `wordmark`; Formen `{front, spine}` |
| `foil` | Folie oder Blindprägung: `color`, `rough`, `metal`, `spec`, `depth`, `bulge`, `R`, `fiber`, `tone` |
| `coverPaper`, `paper` | Bezugspapier (`tint` …) und Innenpapier (`grain`, `relief`, `tone`, `white`, `ink`) |
| `light` | `raking` (Streiflicht) · `steep` · `[x, y, z]` |
| `prints`, `plate` | Flächen der Abbildungen je Seite, Plattenrand (`all` · `right` · `none`) |
| `edges`, `thumbs`, `small` | Schnittfarben, Vorschau-Raster, kleine Seitenbilder vorhanden |
| `nav`, `autoplay`, `intro`, `view`, `floor` | Bedienung, Blättern von selbst, Kamerafahrt, Ansicht, Farbe des Tischs |
| `player` | `title`, `logo`, `brand`, `home`, `menu: [{label, href}]`, `pdf: {href, name}` |
| `v` | Version (Zeitstempel) |

Schreiben: `tools/blackwell.py` (`write_book`). Lesen: `player/book-source.js`. Entpackt ist es der Ordner `out/player/` (dort heißt
`book.json` `pages/manifest.json`).
