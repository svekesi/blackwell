# `<book>` in html67

[html67](https://www.html67.org) gibt dem Browser Elemente, die HTML nie bekam; jede Seite bleibt gültiges HTML5. `<book>` folgt dieser
Logik: ein Datei-Renderer wie `<img>`, `<video>` oder `<model>`, nur für gebundene Bücher.

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/svekesi/blackwell@main/book.js"></script>
<book src="katalog.book" title="Katalog 2026" controls nav intro autoplay full
      credit="Foto: A. Müller" license="CC BY 4.0" cite="https://example.com/katalog">
  <img src="katalog.jpg" alt="Deckel des Katalogs">   <!-- Ersatz ohne JavaScript -->
</book>
```

## Wie es zur Runtime passt

- **Bare Name und Implementierung.** `book` ist der bare Name, `wl-book` das Custom Element dahinter (wie `model` → `wl-model-viewer`).
  In der html67-Runtime genügt ein Eintrag: `defineBare({ book: 'wl-book' })` bzw. `book: 'wl-book'` in `HTML67_BARE`. `book` ist kein
  nativer HTML-Name (NATIVE-Guard).
- **Ohne die Runtime** wertet `book.js` das Tag selbst auf, mit derselben Konvention: Attribute und Kinder wandern mit, die Herkunft
  steht in `data-h67="book"`. Der html67-Editor schreibt beim Speichern deshalb wieder `<book>` (`downgradeBare`).
- **Attribut-Konventionen.** `title` ist der Werktitel (Konvention 3), Boolesche Attribute wie bei `<video>` (`controls`, `autoplay`),
  Medien-Nachweise `caption`/`credit`/`license`/`cite` (Konvention 9; `creator` und `work-url` gelten als Aliasse), eine Zeile unter dem
  Element.
- **Kein Build, keine Abhängigkeit.** `book.js` ist ein Modul ohne Lit; der Player ist ein iframe mit three.js und wird erst geladen,
  wenn das Element in Sicht kommt (`loading="lazy"`).
- **Progressive Enhancement.** Die Kinder von `<book>` bleiben sichtbar, bis das Buch geladen ist, und sind der Inhalt ohne JavaScript.
- **Eine Datei.** `src` zeigt auf eine `.book`-Datei ([Format](book-format.md)). Die Seite holt die Bytes selbst (Range) und reicht sie
  dem Player; die Datei braucht darum kein CORS, auch wenn `book.js` vom CDN kommt.

## Katalog-Eintrag (Vorschlag für die Referenz)

```json
{"t": "book", "impl": "wl-book", "g": "6", "layer": "media", "d": "Bound book as a turnable 3D object — src=\".book\", controls, nav, intro, autoplay, full", "e": "📕", "c": "media"}
```
