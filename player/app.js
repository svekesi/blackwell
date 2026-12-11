// Blackwell (Player): ein gedrucktes Buch als blätterbares 3D-Objekt. Herkunft: Book3D (Wilhelm Techstack, MIT), weiterentwickelt für den Katalog
// von Sven Békési (svenbekesi.de). Jedes Blatt ist ein SkinnedMesh mit einer Bone-Kette entlang der Breite; Bone 0 sitzt im Falz und trägt den
// Umblätter-Winkel, die übrigen Bones den Anstieg aus dem Falz, die flache Wölbung und den Curl beim Blättern.
// Die Seite lädt fertige Seitenbilder (tools/export.py schreibt pages/*.jpg und pages/manifest.json):
// Seite 1 = Deckel außen, 2 = Deckel innen, 3 … n-2 auf den Blättern, n-1 = Rückdeckel innen, n = Rückdeckel außen.
// Bezug aus Papier (manifest.jacket), Prägung/Folie aus einer Form (manifest.finishMask), Hauslooks über manifest.foil / coverPaper / light.
// Eingebettet (iframe): das Mausrad scrollt die Seite statt zu blättern (?wheel=1 erzwingt Blättern), senkrechtes Wischen scrollt, quer blättert,
// kein Drehen ins Querformat. Logo, Menü und Download setzt player.js aus manifest.player.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { configOnce, url as assetUrl } from './book-source.js';   // Ordner oder .book-Datei (?src=…)

// ── Konstanten ───────────────────────────────────────────────────
const PAGE_H = 1.7;             // Seitenhöhe in Welt-Einheiten; das Format (Breite × Höhe in mm) kommt aus manifest.pageMm, Standard 210 × 210
let PAGE_MM = [210, 210];
let MM = PAGE_H / 210;          // Welt-Einheiten je Millimeter
let COVER_D = 3 * MM;           // Deckel: Graupappe, 3 mm, biegt sich nicht
let OVER = 0.2 * MM;            // Deckel steht kaum über den Buchblock (Broschur, sonst ein schwarzer Rand)
let PAPER_OPT = { grain: 1, relief: 1, tone: 1, white: 1, ink: 1 };   // manifest.paper: grain > 1 = feineres Korn, relief und tone < 1 = schwächer
function setFormat(mm, paperOpt) {   // aus dem Manifest, bevor das Buch gebaut wird
  PAPER_OPT = { grain: 1, relief: 1, tone: 1, white: 1, ink: 1, ...(paperOpt ?? {}) };   // white < 1: Papier etwas dunkler; ink > 1: Schrift kräftiger
  PAGE_MM = mm && mm.length === 2 ? mm : [210, 210];
  MM = PAGE_H / PAGE_MM[1];
  COVER_D = 3 * MM; OVER = (state.manifest?.squaresMm ?? 0.2) * MM; FINE = 60 * MM;
  PLATE.depth = 0.2 * MM;
  Object.assign(FOIL, LOOK_DEFAULTS.foil, state.manifest?.foil ?? {});
  Object.assign(COVER_PAPER, LOOK_DEFAULTS.coverPaper, state.manifest?.coverPaper ?? {});
  for (const t of [paper.normal, paper.tone]) t.repeat.set((PAPER_REPEAT * PAPER_OPT.grain * PAGE_MM[0]) / 210, (PAPER_REPEAT * PAPER_OPT.grain * PAGE_MM[1]) / 210);   // Papierkorn in Millimetern gleich groß
}
const RENDER_WINDOW = 3;        // Blätter um die aktuelle Position, deren Seiten geladen werden
const KEEP_WINDOW = 6;          // Blätter, deren Texturen im Speicher bleiben

// Bindung (gebundener Block): der Rücken ist ein Streifen so dick wie der Block; jedes Blatt ist an seiner Stelle darauf gebunden
// und verlässt ihn senkrecht. Der Streifen kippt mit der aufgeschlagenen Stelle: θ = π · (Dicke links / Dicke gesamt),
// geschlossen senkrecht links, in der Mitte flach unter dem Falz, hinten geschlossen senkrecht rechts. Jede Hälfte biegt als
// Stapel vom Rücken weg: konzentrische Bögen um das Ende des Streifens (die oberen Blätter außen, nichts schneidet sich).
// Liegt das Streifenende über dem Tisch (die dünne Hälfte am Anfang und am Ende des Buchs), dreht der feste Deckel am Gelenk
// und lehnt als gerade Platte vom Rücken auf den Tisch; die Blätter darauf liegen gerade mit (kein Durchbiegen).
let FINE = 60 * MM;             // die ersten 6 cm am Rücken fein unterteilt (2 mm), dort biegt sich das Papier
const FINE_SEG = 30;
const COARSE_SEG = 16;
const SEGMENTS = FINE_SEG + COARSE_SEG;   // Unterteilungen (= Bones - 1) entlang der Seitenbreite
const TURN_CURL = 0.35;         // Curl der Seite beim Umblättern (rad an der Vorderkante; kräftiges Papier biegt sich wenig)
const LEAD = 0.26;               // beim Umblättern läuft die gegriffene Ecke (unten außen) der anderen voraus: das Blatt hebt sich schräg wie von Hand
const TURN_SPRING = 6.5;        // Umblättern als kritisch gedämpfte Feder: weich anfahren, weich auslaufen (≈ 0,8 s), wie mit der Hand
const DAMP_MOVE = 9;
const EDGE = 0.68;              // äußere 32 % einer Seite: dort greift man das Blatt zum Umblättern, sonst kippt Ziehen die Ansicht
const HOME_POLAR = 0.3;         // Standardansicht fast von oben (17° Neigung)

const PAPER = 0xf6f4ef;
const PAPER_EDGE = 0xe6e2da;
const COVER = 0x1c1c1c;         // wie --cover in catalog.css
const FLOOR = 0x2a2a2c;         // neutrales Dunkelgrau: weder blau noch braun
const PAPER_SCALE = 1.6;        // Volumenpapier: Blätter 1,6-mal so dick wie aus der Rückenbreite gerechnet; das Rückenbild bleibt 18 mm breit (mittig)

// Schutzumschlag (manifest.jacket): Naturpapier mit grober Struktur (dieselben Fasern wie innen, kräftiger), wolkig, stumpf;
// Folie (finish 'foil'): matte braune Heißfolie, seidiger Glanz, die Schrift in Folienfarbe statt der gedruckten
const COVER_PAPER = { tile: 18, amt: 1.75, tone: 0.55, tint: [0.64, 0.5, 0.3], spec: 0.1 };   // manifest.coverPaper überschreibt einzelne Werte   // Färbung dunkler: beleuchtet bleibt das Orange unter dem Knie des Tone-Mappings (sonst bleicht es zu Rosa aus)   // Kachel in mm, Relief, Wolkigkeit, Färbung (linear: satteres Orange)
const FOIL = { color: 0x3c2216, rough: 0.28, metal: 0.12, spec: [0.22, 0.14, 0.08], env: 0.3, R: 2.2, depth: 0.3, bulge: 0.26, fiber: 0.85, tone: 0.25, fromPrint: false };   // fiber: so viel Papierstruktur verschwindet unter der Veredelung (Blindprägung: wenig); tone: Wolkigkeit darin   // manifest.foil überschreibt einzelne Werte (color als '#rrggbb')
const LOOK_DEFAULTS = { foil: { ...FOIL, spec: [...FOIL.spec] }, coverPaper: { ...COVER_PAPER, tint: [...COVER_PAPER.tint] } };   // Folienfarbe (sRGB), Rauheit (seidiger Glanz), Kissen: Schulter-Radius, Prägetiefe, Wölbung (mm)
const FOIL_METAL = 0.5;
const FALZ = { depth: 0.55, width: 1.3 };
const HINGE = { full: 2.5, end: 7, keep: 0.12 };   // Gelenk am Rücken: bis full mm nur 12 % der Pappenstärke (an der Außenseite), bis end mm wieder volle Stärke   // Rinne am Gelenk (mm), wie im Höhenfeld des Deckels   // Metallanteil der Folie (B-Kanal der Rauheitskarte)
// Prägung der Wortmarke in Millimetern
const BLIND_DEPTH = 0.42;       // Blindprägung um ein Folienlogo: so tief ist die Fläche eingedrückt (mm)
const DEBOSS = 0.9;             // so tief liegt die Schrift an der Kante
const BLOAT = 0.45;             // so weit wölbt sich die Schrift zur Mitte der Striche wieder hoch

// ── DOM ──────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const stage = $('stage');
const statusEl = $('status');
const setStatus = (text) => { statusEl.textContent = text; };

// ── Renderer / Szene ─────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;      // weich über shadow.radius
renderer.toneMapping = THREE.NeutralToneMapping;   // farbtreuer als ACES: die Bilder sollen aussehen wie im PDF
renderer.toneMappingExposure = 1.0;
renderer.setClearColor(FLOOR);
stage.appendChild(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();

// Studio-Environment: Softboxen in einem warmen, dunklen Raum, per PMREM zur Env-Map; die große Fläche über dem Buch
// spiegelt sich in der glänzenden Schrift, wenn man von oben schaut
function makeStudioEnvironment() {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), new THREE.MeshBasicMaterial({ color: 0x242424, side: THREE.BackSide })));   // Raum etwas heller: Kanten und Schnitt bekommen Umgebungslicht
  const box = (w, h, color, intensity, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    m.material.color.multiplyScalar(intensity);
    m.position.copy(pos);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  box(7, 5, 0xfffaf4, 4.5, new THREE.Vector3(4.5, 6, -4));    // Key-Softbox oben rechts (aus Sicht der Standardansicht)
  box(8, 8, 0xfffaf4, 1.3, new THREE.Vector3(0.5, 10, 0.5)); // Decke über dem Buch
  box(4, 3, 0xfbf7f1, 0.9, new THREE.Vector3(-6, 3, 4));     // weiches Fill vorn links
  box(10, 1.2, 0xffffff, 1.0, new THREE.Vector3(0, 5, -9));  // Kante hinten, neutral
  box(14, 4, 0xffffff, 0.7, new THREE.Vector3(0, 2.5, 9));   // helle Wand vorn: der Buchschnitt zum Betrachter ist nicht grau
  box(16, 16, FLOOR, 1.0, new THREE.Vector3(0, -8, 0));      // Boden
  return env;
}
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(makeStudioEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.7;
pmrem.dispose();

const camera = new THREE.PerspectiveCamera(32, 1, 0.15, 80);   // near nicht zu klein: die Blätter liegen am Falz dicht übereinander
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 1.2;
controls.maxDistance = 10;
controls.minPolarAngle = 0.001;   // ganz von oben
controls.maxPolarAngle = 1.45;

// Licht von oben rechts (aus der Standardansicht), Schatten fallen nach links unten
scene.add(new THREE.HemisphereLight(0xfbfbf9, 0x2a2a2a, 0.5));
const key = new THREE.DirectionalLight(0xfffcf8, 3.2);   // flach einfallend, darum kräftiger: die Seiten bleiben so hell wie vorher   // fast neutral: weißes Papier soll weiß bleiben, nicht rosa
key.position.set(4.0, 2.4, -3.3);   // ca. 25° hoch, von oben rechts: Streiflicht holt Papierstruktur und Prägung heraus
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -2.4; key.shadow.camera.right = 2.4;
key.shadow.camera.top = 2.4; key.shadow.camera.bottom = -2.4;
key.shadow.camera.near = 2; key.shadow.camera.far = 14;
key.shadow.bias = -0.0003;
key.shadow.normalBias = 0.012;
key.shadow.radius = 4;
scene.add(key);
const fill = new THREE.DirectionalLight(0xfbf8f3, 0.75);   // hellt den Buchschnitt vorn auf
fill.position.set(-4, 3, 4);
scene.add(fill);
const front = new THREE.DirectionalLight(0xffffff, 0.45);   // von vorn, ohne Schatten: der Buchschnitt zum Betrachter bleibt Papierweiß statt Grau
front.position.set(0.5, 2.5, 6);
scene.add(front);
const back = new THREE.DirectionalLight(0xffffff, 0.3);
back.position.set(-2, 4, -5);
scene.add(back);

// ── Prozedurale Texturen ─────────────────────────────────────────
function valueNoise(size, octaves = 4, seed = 1, base = 4) {
  let s = seed;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  const out = new Float32Array(size * size);
  let amp = 1, freq = base, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const g = freq + 1;
    const grid = new Float32Array(g * g);
    for (let i = 0; i < grid.length; i++) grid[i] = rnd();
    const at = (x, y) => grid[((y % freq) + freq) % freq * g + (((x % freq) + freq) % freq)];
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * freq, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * freq, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
        const v = (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
        out[y * size + x] += v * amp;
      }
    }
    norm += amp; amp *= 0.5; freq *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

// Höhenfeld → Normal-Map in OpenGL-Konvention (+v = oben im Bild); wrap: kachelbar oder am Rand geklemmt.
// strength = Pixel je Höheneinheit (bei Millimeter-Höhen: Pixel je Millimeter, dann stimmen die Steigungen)
function heightToNormalCanvas(h, w, hh, strength = 2, wrap = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = hh;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, hh);
  const at = wrap ? (x, y) => h[((y + hh) % hh) * w + ((x + w) % w)] : (x, y) => h[Math.min(hh - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      const du = (at(x + 1, y) - at(x - 1, y)) * 0.5 * strength;   // Steigung nach rechts
      const dv = (at(x, y - 1) - at(x, y + 1)) * 0.5 * strength;   // Steigung nach oben (Bildzeilen laufen nach unten)
      const len = Math.hypot(du, dv, 1);
      const i = (y * w + x) * 4;
      img.data[i] = ((-du / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((-dv / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function grayCanvas(values, w, h) {   // Werte 0…1 → Graustufenbild
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); const img = ctx.createImageData(w, h);
  for (let i = 0; i < values.length; i++) { const v = Math.max(0, Math.min(255, values[i] * 255)); img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return c;
}

function dataTex(canvas, { srgb = false, repeat = [1, 1], wrap = true } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (wrap) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  t.anisotropy = 8;
  return t;
}

const maxAniso = renderer.capabilities.getMaxAnisotropy();
function canvasTexture(c) {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

// Karton des Umschlags (Kanten, Rückdeckel): sehr feines Korn als Normal-Map; die sichtbare Körnung steckt im gedruckten Bild
const boardNormal = dataTex(heightToNormalCanvas(valueNoise(256, 5, 11), 256, 256, 1.6), { repeat: [10, 10] });
// Papier wie Bütten: wolkige Formation, Fasern und Zahn, kachelbar (512 px ≈ 60 mm, 3,5-mal je Seite: grob genug, dass man es auch von weitem sieht).
// Daraus eine Normal-Map (Relief im Streiflicht) und eine Helligkeits-Map, die im Shader auf Seitenbild und Papierfarbe multipliziert wird.
const PAPER_REPEAT = 3.5;
const paper = (() => {
  const S = 512;
  let seed = 4242;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const tooth = valueNoise(S, 3, 7, 64), cloud0 = valueNoise(S, 4, 9, 4);
  // Wolken ohne Schachbrett: Value-Noise liegt auf einem achsparallelen Gitter, das man auf ruhigen Flächen (Vorsatz) als Karomuster sieht.
  // Darum drei Lagen, jede mit einer ganzzahligen Matrix gedreht (bleibt kachelbar): [[a, b], [−b, a]] dreht um atan(b/a) und streckt um √(a²+b²)
  const turn = (n, a, b) => { const o = new Float32Array(S * S); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) o[y * S + x] = n[((((-b * x + a * y) % S) + S) % S) * S + ((((a * x + b * y) % S) + S) % S)]; return o; };
  const l1 = turn(valueNoise(S, 3, 9, 2), 1, 1), l2 = turn(valueNoise(S, 3, 23, 2), 2, 1), l3 = turn(valueNoise(S, 2, 41, 2), 1, 3);
  const cloud = new Float32Array(S * S);
  { let m0 = 0, m1 = 0, v0 = 0, v1 = 0;
    for (let i = 0; i < cloud.length; i++) { cloud[i] = 0.42 * l1[i] + 0.36 * l2[i] + 0.22 * l3[i]; m0 += cloud0[i]; m1 += cloud[i]; }
    m0 /= cloud.length; m1 /= cloud.length;
    for (let i = 0; i < cloud.length; i++) { v0 += (cloud0[i] - m0) ** 2; v1 += (cloud[i] - m1) ** 2; }
    const k = Math.sqrt(v0 / (v1 || 1));   // gleiche Mitte und gleicher Kontrast wie die alte Wolke: das Papier bleibt insgesamt, wie es war
    for (let i = 0; i < cloud.length; i++) cloud[i] = m0 + (cloud[i] - m1) * k; }
  const c = document.createElement('canvas'); c.width = c.height = S;
  const ctx = c.getContext('2d');
  ctx.lineCap = 'round';
  for (let i = 0; i < 2200; i++) {   // Fasern: kurze, leicht gebogene Striche, über den Rand gekachelt
    const x = rnd() * S, y = rnd() * S, a = rnd() * Math.PI, len = 6 + rnd() * 26, bend = (rnd() - 0.5) * 0.9;
    const dx = Math.cos(a) * len, dy = Math.sin(a) * len;
    ctx.strokeStyle = `rgba(255,255,255,${0.18 + rnd() * 0.3})`;
    ctx.lineWidth = 0.5 + rnd() * 1.1;
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      ctx.beginPath();
      ctx.moveTo(x + ox, y + oy);
      ctx.quadraticCurveTo(x + ox + dx / 2 - dy * bend, y + oy + dy / 2 + dx * bend, x + ox + dx, y + oy + dy);
      ctx.stroke();
    }
  }
  const fib = ctx.getImageData(0, 0, S, S).data;
  const height = new Float32Array(S * S), tone = new Float32Array(S * S);
  for (let i = 0; i < height.length; i++) {
    const f = fib[i * 4 + 3] / 255;
    height[i] = 0.5 * tooth[i] + 0.45 * f + 0.35 * cloud[i];
    tone[i] = 0.975 - 0.15 * (cloud[i] - 0.5) - 0.08 * f + 0.04 * (tooth[i] - 0.5);   // wolkig wie geschöpftes Papier, Fasern dunkler: auch aus normaler Entfernung sichtbar
  }
  return {
    height,
    normal: dataTex(heightToNormalCanvas(height, S, S, 4), { repeat: [PAPER_REPEAT, PAPER_REPEAT] }),
    tone: dataTex(grayCanvas(tone, S, S), { repeat: [PAPER_REPEAT, PAPER_REPEAT] }),
  };
})();
const paperNormal = paper.normal;
// Papier und Druck im Shader. Auf dem Papier (Bütten): Papierton multipliziert (mit den UVs der Normal-Map, gleiche Kachelung),
// Schwarz nie 100 % (die Farbe sitzt im Papier, auf den Fasern deckt sie nicht ganz), die Farbe glänzt eine Spur mehr als das Papier.
// In den Flächen der abgebildeten Werke (manifest.prints, je Seite bis zu 8 Rechtecke in Texturkoordinaten): glatter, satinierter
// Druck wie bei hochwertigen Reproduktionen: kein Relief, kein Papierton, kräftiges Schwarz, glänzender als das Papier; rings um jedes Bild
// eine minimale Prägung genau in Bildgröße (0,2 mm tief, schmale Kante von 0,5 mm am Bildrand).
const MAX_PRINTS = 8;
const PLATE = { margin: 0.25, edge: 0.5, depth: 0.2 * MM };   // Prägung so groß wie das Bild, Kante 0,5 mm genau am Bildrand (Ränder in mm, Tiefe in Welt-Einheiten)
const noPrints = () => ({ rects: { value: Array.from({ length: MAX_PRINTS }, () => new THREE.Vector4()) }, radii: { value: new Float32Array(MAX_PRINTS) }, count: { value: 0 }, plate: { value: 1 } });
const EDGE_PRINTS = noPrints();
function withPaperTone(mat, prints = EDGE_PRINTS) {
  mat.userData.prints = prints;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.paperTone = { value: paper.tone };
    sh.uniforms.printRects = prints.rects;
    sh.uniforms.printCount = prints.count;
    sh.uniforms.printRadii = prints.radii;
    sh.uniforms.printPlate = prints.plate;
    sh.uniforms.pageMm = { value: new THREE.Vector2(PAGE_MM[0], PAGE_MM[1]) };
    sh.fragmentShader = `uniform sampler2D paperTone;\nuniform vec4 printRects[${MAX_PRINTS}];\nuniform float printRadii[${MAX_PRINTS}];\nuniform int printCount;\nuniform float printPlate;\nuniform vec2 pageMm;\n` + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
	float printAmt = 0.0, plateH = 0.0;
	#ifdef USE_MAP
	for ( int i = 0; i < ${MAX_PRINTS}; i ++ ) {
		if ( i >= printCount ) break;
		vec4 r = printRects[ i ] * vec4( pageMm, pageMm );                                 // in Millimetern, auch bei Hochformat
		vec2 pmm = vMapUv * pageMm;
		float rr = min( printRadii[ i ] * pageMm.x, 0.5 * min( r.z - r.x, r.w - r.y ) );
		vec2 q = abs( pmm - 0.5 * ( r.xy + r.zw ) ) - 0.5 * ( r.zw - r.xy ) + rr;           // abgerundetes Rechteck (Karten mit runden Ecken)
		float dist = length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 ) - rr;
		printAmt = max( printAmt, 1.0 - smoothstep( -0.3, 0.1, dist ) );
		plateH = max( plateH, 1.0 - smoothstep( ${(PLATE.margin - PLATE.edge).toFixed(3)}, ${PLATE.margin.toFixed(3)}, dist ) );   // innen 1, außerhalb des Plattenrands 0
	}
	plateH *= printPlate;   // manifest.plate: Prägung nur rechts (oder nirgends)
	#endif
	float inkLum = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
	float inkAmt = ( 1.0 - smoothstep( 0.02, 0.55, inkLum ) ) * ( 1.0 - printAmt );
	float toneA = texture2D( paperTone, vNormalMapUv ).r, toneB = texture2D( paperTone, mat2( 0.305, -0.229, 0.229, 0.305 ) * vNormalMapUv + vec2( 0.37, 0.71 ) ).r;   // zweite Lage gedreht (37°) und größer
	float paperT = mix( 1.0, 0.62 * toneA + 0.38 * toneB + 0.006, ${PAPER_OPT.tone.toFixed(3)} );   // zwei Maßstäbe, nicht deckungsgleich: die Kachel (60 mm) wiederholt sich nicht sichtbar
	vec3 inkC = diffuseColor.rgb - ${(PAPER_OPT.ink - 1).toFixed(3)} * smoothstep( 0.08, 0.35, diffuseColor.rgb ) * diffuseColor.rgb * ( 1.0 - diffuseColor.rgb );   // manifest.paper.ink: Graustufen der Schrift kräftiger, dunkle Flächen (Vorsatz) bleiben
	vec3 onPaper = ( 0.022 + 0.978 * inkC ) * paperT * ${PAPER_OPT.white.toFixed(3)} + inkAmt * clamp( 0.985 - paperT, 0.0, 0.12 ) * 0.35;
	vec3 onPrint = 0.008 + 0.992 * diffuseColor.rgb;
	diffuseColor.rgb = mix( onPaper, onPrint, printAmt );`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
	roughnessFactor = mix( mix( roughnessFactor, 0.42, inkAmt ), 0.27, printAmt );`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
	vec3 paperBaseNormal = normal;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	normal = normalize( mix( normal, paperBaseNormal, max( max( printAmt, 0.7 * plateH ), ${PAPER_OPT.ink !== 1 ? '0.9 * inkAmt' : '0.0'} ) ) );   // paper.ink: die Schrift liegt glatt, sonst bricht das Relief die feinen Striche
	{   // Plattenrand: die Fläche liegt um PLATE.depth tiefer, die Kante als Bump aus den Bildschirm-Ableitungen der Höhe
		float hgt = - plateH * ${PLATE.depth.toFixed(7)};
		vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
		vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx );
		float det = dot( sx, r1 ) * faceDirection;
		vec3 grad = sign( det ) * ( dFdx( hgt ) * r1 + dFdy( hgt ) * r2 );
		normal = normalize( abs( det ) * normal - grad );
	}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
	#ifdef USE_AOMAP
	${state.manifest?.jacket || state.manifest?.case ? 'reflectedLight.directDiffuse *= ambientOcclusion * ambientOcclusion; reflectedLight.directSpecular *= ambientOcclusion * ambientOcclusion;' : ''}
	#endif`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
	float specMul = mix( mix( 0.25, ${PAPER_OPT.ink !== 1 ? '1.2' : '4.0'}, inkAmt ), 3.8, printAmt );   // Papier: matte Fasern (kaum Glanz, auch im Streiflicht); Farbe und Abbildungen glänzen
	material.specularColor *= specMul;
	material.specularColorBlended *= specMul;
	material.specularF90 = mix( 0.25, 1.0, max( inkAmt, printAmt ) );`);
  };
  mat.customProgramCacheKey = () => 'paper-ink';
  return mat;
}

// Umschlagpapier im Shader: Fasern als Detail-Normalen (gekachelt in mm, über der Normal-Map der Prägung), wolkiger Ton, Färbung;
// auf der Folie (Maske aus dem Metall-Kanal) die Folienfarbe, die Kontur aus der AO-Map und weniger Papierstruktur.
function withCoverPaper(mat, boardMm, foil = false) {
  const rep = new THREE.Vector2(boardMm[0] / COVER_PAPER.tile, boardMm[1] / COVER_PAPER.tile);
  const tint = new THREE.Color().setRGB(...COVER_PAPER.tint, THREE.LinearSRGBColorSpace), foilC = new THREE.Color(FOIL.color);
  mat.specularIntensity = COVER_PAPER.spec;   // Naturpapier: kaum Glanz (sonst wirkt es matt laminiert)
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { cpNormal: { value: paper.normal }, cpTone: { value: paper.tone }, cpRep: { value: rep }, cpTint: { value: tint }, cpFoil: { value: foilC }, cpFoilSpec: { value: new THREE.Vector3(...FOIL.spec) }, cpPaperC: { value: new THREE.Color(state.manifest?.jacketColor ?? '#ffffff') } });
    sh.fragmentShader = 'uniform sampler2D cpNormal;\nuniform sampler2D cpTone;\nuniform vec2 cpRep;\nuniform vec3 cpTint;\nuniform vec3 cpFoil;\nuniform vec3 cpFoilSpec;\nuniform vec3 cpPaperC;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
	float foilM = 0.0, blindM = 0.0;
	vec3 printC = diffuseColor.rgb;   // die gedruckte Farbe an dieser Stelle (foil.fromPrint: die Folie nimmt sie an, z. B. Silber und Pink in einem Logo)
	#if defined( USE_METALNESSMAP ) && ${foil ? 1 : 0}
	foilM = clamp( texture2D( metalnessMap, vMetalnessMapUv ).b / ${FOIL_METAL.toFixed(3)}, 0.0, 1.0 );
	blindM = texture2D( metalnessMap, vMetalnessMapUv ).r * ( 1.0 - foilM );   // eingedrückte Fläche ohne Folie
	#endif
	#ifdef USE_MAP
	vec2 cpUv = vMapUv * cpRep;
	float cpT = 0.6 * texture2D( cpTone, cpUv ).r + 0.4 * texture2D( cpTone, mat2( 0.254, -0.191, 0.191, 0.254 ) * cpUv + vec2( 0.53, 0.19 ) ).r;   // zwei Lagen, gedreht und in zwei Maßstäben: keine Kachelwiederholung
	float isPaper = 1.0 - smoothstep( 0.12, 0.3, distance( printC, cpPaperC ) );   // die Färbung gilt dem Papier, nicht dem, was darauf gedruckt ist (Weiß bleibt weiß)
	vec3 paperF = mix( vec3( mix( 1.0, cpT, ${(COVER_PAPER.tone * 0.4).toFixed(3)} ) ), cpTint * mix( 1.0, cpT, ${COVER_PAPER.tone.toFixed(3)} ), isPaper );
	paperF = mix( paperF, vec3( 1.12 * mix( 1.0, cpT, ${(COVER_PAPER.tone * 0.4).toFixed(3)} ) ), 0.7 * blindM );   // gepresst: heller, weniger wolkig
	diffuseColor.rgb *= mix( vec3( 1.0 ), paperF, 1.0 - foilM );
	diffuseColor.rgb = mix( diffuseColor.rgb, ${FOIL.fromPrint ? 'printC' : 'cpFoil'} * mix( 1.0, texture2D( cpTone, cpUv ).r, ${FOIL.tone.toFixed(3)} ), foilM );
	#endif
	#if defined( USE_AOMAP ) && ${foil ? 1 : 0}
	diffuseColor.rgb *= texture2D( aoMap, vAoMapUv ).r;   // Kontur der Prägung und Falz auch im direkten Licht
	#endif`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
	roughnessFactor = mix( mix( roughnessFactor, 0.56, blindM ), ${FOIL.rough.toFixed(3)}, foilM );   // Blindprägung: geglättet, sanfter Schimmer`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
	metalnessFactor = mix( metalnessFactor, ${FOIL.metal.toFixed(3)}, foilM );`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
	vec3 foilSpecC = ${FOIL.fromPrint ? '( printC * 0.62 + 0.07 )' : 'cpFoilSpec'};   // Glanz in der Folienfarbe, er wandert auf der Wölbung
	material.specularColor = mix( material.specularColor, foilSpecC, foilM );
	material.specularColorBlended = mix( material.specularColorBlended, foilSpecC, foilM );
	material.specularF90 = mix( material.specularF90, 1.0, foilM );`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
	reflectedLight.indirectSpecular *= mix( 1.0, ${FOIL.env.toFixed(3)}, foilM );   // Folie: die große Deckenfläche spiegelt sich kaum (bleibt dunkel), der Glanz kommt als Lichtkante auf der Wölbung`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	#if defined( USE_MAP ) && defined( USE_NORMALMAP_TANGENTSPACE )
	{ vec3 dN = texture2D( cpNormal, cpUv ).xyz * 2.0 - 1.0; normal = normalize( normal + tbn * vec3( dN.xy * ${COVER_PAPER.amt.toFixed(3)} * ( 1.0 - ${FOIL.fiber.toFixed(3)} * foilM ) * ( 1.0 - 0.72 * blindM ), 0.0 ) ); }
	#endif`);
  };
  mat.customProgramCacheKey = () => `cover-paper-${foil ? 1 : 0}-${FOIL.fromPrint ? 1 : 0}`;
  return mat;
}

// Falz-Verschattung als AO-Map: etwas dunkler am Falz (Vorderseite Falz bei u=0, Rückseite bei u=1)
function gutterAO(flip) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 4;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(flip ? 256 : 0, 0, flip ? 0 : 256, 0);
  g.addColorStop(0, '#9a9a9a');
  g.addColorStop(0.06, '#d6d6d6');
  g.addColorStop(0.18, '#ffffff');
  g.addColorStop(1, '#ffffff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 4);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}
const aoFront = gutterAO(false);
const aoBack = gutterAO(true);

// Wortmarke auf dem Deckel: aus dem Deckelbild eine Maske (weiße Schrift), daraus ein Höhenfeld in Millimetern:
// an der Kante DEBOSS tief eingeprägt (weiche Wand), zur Mitte der Striche um BLOAT wieder gewölbt, dazu das Korn des Kartons.
// Daraus: Displacement (echte Tiefe), Normal-Map, AO (die Schrift liegt in der Vertiefung etwas im Schatten),
// Rauheit (G: Karton matt 0,9, Schrift satiniert 0,3) und Clearcoat (R: nur die Schrift, wie Spot-Lack).
function boxBlur(src, w, h, r) {
  if (r < 1) return src.slice();
  let a = src.slice(), b = new Float32Array(src.length);
  const pass = (from, to, horizontal) => {
    const n = horizontal ? w : h, m = horizontal ? h : w, k = 2 * r + 1;
    for (let j = 0; j < m; j++) {
      let sum = 0;
      const idx = (i) => (horizontal ? j * w + Math.min(n - 1, Math.max(0, i)) : Math.min(n - 1, Math.max(0, i)) * w + j);
      for (let i = -r; i <= r; i++) sum += from[idx(i)];
      for (let i = 0; i < n; i++) {
        to[horizontal ? j * w + i : i * w + j] = sum / k;
        sum += from[idx(i + r + 1)] - from[idx(i - r)];
      }
    }
  };
  for (let p = 0; p < 3; p++) { pass(a, b, true); pass(b, a, false); }   // dreimal Box ≈ Gauß
  return a;
}
// mode 'wordmark': helle Schrift auf dunklem Karton, eingeprägt und satiniert (Svens Katalog);
// mode 'foil': dunkle Schrift auf hellem Papier (Schutzumschlag), mit matter Folie geprägt: scharf eingedrückt, flacher Grund, Folie satiniert,
// das Papier ringsum matt mit Fasern; manifest.groove (mm vom Rücken): der Falz des Hardcovers als Rinne im Deckel
// Euklidisches Abstandsfeld (Felzenszwalb & Huttenlocher): für jedes Pixel innerhalb der Maske (≥ 0,5) der Abstand zum nächsten Pixel außerhalb, in px
function distanceInside(mask, w, h) {
  const INF = 1e10, g = new Float64Array(w * h), n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len) => {
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let i = 0; i < w * h; i++) g[i] = mask[i] >= 0.5 ? INF : 0;
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = g[y * w + x]; pass(h); for (let y = 0; y < h; y++) g[y * w + x] = d[y]; }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = g[y * w + x]; pass(w); for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]); }
  return out;
}
// opt (Rücken): { widthMm, groove: 0, px } – Breite des Bilds in mm und Pixelbreite der Karten
function coverFinish(image, mode = 'wordmark', opt = {}) {
  const S = opt.px ?? (coarse ? 1024 : mode === 'foil' ? 2048 : 1536), SH = Math.round((S * image.height) / image.width),   // Breite S, Höhe im Format des Deckels (Folie: 10 px/mm, die Wand ist schmal)
    pxPerMm = S / (opt.widthMm ?? PAGE_MM[0] + OVER / MM), dark = mode === 'foil', groove = opt.groove ?? state.manifest?.groove ?? 0;
  const c = document.createElement('canvas'); c.width = S; c.height = SH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, S, SH);
  const px = ctx.getImageData(0, 0, S, SH).data, N = S * SH;
  const mask = new Float32Array(N);
  let bgL = 0;   // Folie: Helligkeit des Umschlagpapiers (Median), die Maske ist der Abstand dazu – so kommt auch feine Schrift mit
  if (dark) { const ls = []; for (let i = 0; i < N; i += 97) ls.push(px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11); ls.sort((x, y) => x - y); bgL = ls[(ls.length * 0.6) | 0]; }
  let mk = null;   // opt.mask: die Form wie für die Druckerei (schwarz = Folie bzw. Prägung), auf dieselbe Größe gezogen; sonst aus der Helligkeit geraten
  if (opt.mask) { const c2 = document.createElement('canvas'); c2.width = S; c2.height = SH; const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(opt.mask, 0, 0, S, SH); mk = x2.getImageData(0, 0, S, SH).data; }
  for (let i = 0; i < N; i++) {
    if (mk) { mask[i] = 1 - (mk[i * 4] * 0.3 + mk[i * 4 + 1] * 0.59 + mk[i * 4 + 2] * 0.11) / 255; continue; }
    const l = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11; mask[i] = dark ? Math.min(1, Math.max(0, (bgL - 12 - l) / 45)) : (l > 150 ? 1 : 0);
  }
  const soft = boxBlur(mask, S, SH, 1);                          // Kante ohne Treppen
  const wall = boxBlur(mask, S, SH, Math.max(1, Math.round((dark ? 0.32 : 0.5) * pxPerMm)));  // Wand der Prägung: weich, zum Rand gerundet
  const dome = boxBlur(mask, S, SH, Math.round(1.6 * pxPerMm));  // Wölbung zur Strichmitte
  const occl = boxBlur(mask, S, SH, Math.round(0.9 * pxPerMm));
  const pillow = dark ? boxBlur(mask, S, SH, Math.round(0.7 * pxPerMm)) : null;               // Folie: das Papier gibt zur Prägung hin leicht nach
  let blindW = null;   // opt.blind: Form einer Blindprägung (schwarz = eingedrückt, ohne Farbe), z. B. eine Plakette um das Folienlogo
  if (opt.blind) {
    const c3 = document.createElement('canvas'); c3.width = S; c3.height = SH; const x3 = c3.getContext('2d', { willReadFrequently: true }); x3.drawImage(opt.blind, 0, 0, S, SH);
    const bp = x3.getImageData(0, 0, S, SH).data, bm = new Float32Array(N);
    for (let i = 0; i < N; i++) bm[i] = 1 - (bp[i * 4] * 0.3 + bp[i * 4 + 1] * 0.59 + bp[i * 4 + 2] * 0.11) / 255;
    blindW = boxBlur(bm, S, SH, Math.max(1, Math.round(0.22 * pxPerMm)));   // weiche Wand der Prägung
  }
  const distIn = dark ? distanceInside(mask, S, SH) : null;                                    // Folie: Abstand zur Buchstabenkante (px) für das Kissen
  const wallF = dark ? boxBlur(mask, S, SH, 1) : null;                                         // Folie: steile Prägekante (0,1 mm)
  const GS = 512, grain = valueNoise(GS, 3, 5, 64), fib = paper.height;   // Korn und Fasern gekachelt
  const height = new Float32Array(N), ao = new Float32Array(N);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < N; i++) {
    const x = i % S, y = (i / S) | 0, g = grain[(y % GS) * GS + (x % GS)], f = fib[((y * 2) % 512) * 512 + ((x * 2) % 512)];
    const gx = groove ? -FALZ.depth * Math.exp(-(((x / pxPerMm - groove) / FALZ.width) ** 2)) : 0;   // Falz: Rinne neben dem Rücken
    const rim = Math.min(1, Math.min(x, S - 1 - x, y, SH - 1 - y) / (1.2 * pxPerMm));          // zum Rand hin flach: die Fläche schließt an die runde Kante an
    let h;
    if (dark) {   // Folie: eingeprägt, die Folienfläche wie ein Kissen aufgewölbt (Viertelkreis-Schulter vom Rand zur Mitte), das Papier zur Kante leicht eingezogen
      const dmm = Math.max(0, distIn[i] - 0.5) / pxPerMm, t = 1 - Math.min(1, dmm / FOIL.R);
      const letter = -FOIL.depth + FOIL.bulge * Math.sqrt(Math.max(0, 1 - t * t));
      h = (1 - wallF[i]) * -0.05 * pillow[i] + wallF[i] * letter + 0.01 * (g - 0.5) + gx;
    } else h = -DEBOSS * wall[i] + BLOAT * dome[i] * soft[i] + 0.02 * (g - 0.5) * (1 - soft[i]) + gx;
    if (blindW) h -= BLIND_DEPTH * blindW[i];
    height[i] = h * rim; lo = Math.min(lo, h * rim); hi = Math.max(hi, h * rim);
    ao[i] = dark
      ? (1 - 0.1 * soft[i] * (1 - occl[i])) * (1 + gx * 0.6) * (blindW ? 1 - 1.1 * blindW[i] * (1 - blindW[i]) : 1)   // Folie: keine Kontur, nur im Falz dunkler (und an der Wand einer Blindprägung); Licht und Glanz kommen aus der Wölbung
      : (1 - 0.7 * soft[i] * (1 - occl[i])) * (1 + gx * 0.5);   // in der Vertiefung und im Falz weniger Umgebungslicht
  }
  if (dark) {   // Treppen aus dem Abstandsfeld glätten
    const sm = boxBlur(height, S, SH, 1); height.set(sm); lo = Infinity; hi = -Infinity;
    for (let i = 0; i < N; i++) { lo = Math.min(lo, height[i]); hi = Math.max(hi, height[i]); }
  }
  const normal = dataTex(heightToNormalCanvas(height, S, SH, pxPerMm, false), { wrap: false });
  const disp = new Float32Array(N);
  for (let i = 0; i < N; i++) disp[i] = (height[i] - lo) / (hi - lo || 1);
  const displacement = dataTex(grayCanvas(disp, S, SH), { wrap: false });
  const aoMap = dataTex(grayCanvas(ao, S, SH), { wrap: false });
  const rc = document.createElement('canvas'); rc.width = S; rc.height = SH;
  const rctx = rc.getContext('2d'); const ri = rctx.createImageData(S, SH);
  for (let i = 0; i < N; i++) {
    ri.data[i * 4] = dark ? (blindW ? blindW[i] * 255 : 0) : soft[i] * 255;        // R: Clearcoat nur auf der Wortmarke; bei Folie: Fläche der Blindprägung (Shader: glatter, heller)
    ri.data[i * 4 + 1] = (dark ? 0.97 - 0.45 * soft[i] : 0.9 - 0.6 * soft[i]) * 255;   // G: Rauheit (Papier stumpf, Folie seidenmatt)
    ri.data[i * 4 + 2] = dark ? soft[i] * FOIL_METAL * 255 : 0; ri.data[i * 4 + 3] = 255;   // B: Metall (Folie: der Glanz in Braun, nicht weiß); im Shader auch die Maske der Folie
  }
  rctx.putImageData(ri, 0, 0);
  const rough = dataTex(rc, { wrap: false });
  return { normal, rough, displacement, aoMap, scale: (hi - lo) * MM, bias: lo * MM };   // volle Tiefe: der Deckel ist 3 mm stark
}

// Form einer Veredelung aus manifest.finishMask (front / spine: Bild im Ordner der Seiten, schwarz = Veredelung), sonst null
function finishMask(which) {
  const f = state.manifest?.finishMask?.[which];
  if (!f) return Promise.resolve(null);
  const miss = (res) => () => { console.warn(`finishMask.${which}: ${f} fehlt, die Maske kommt aus der Helligkeit`); res(null); };
  return new Promise((res) => assetUrl(`pages/${f}`).then((u) => (u ? new THREE.ImageLoader().load(u, res, undefined, miss(res)) : miss(res)()), miss(res)));
}

// ── Materialien ──────────────────────────────────────────────────
// Buchschnitt: jedes Blatt mit einem Hauch eigener Papierfarbe, damit die Kante wie geschichtetes Papier aussieht und nicht wie eine graue Fläche
let edgeSeed = 7;
function edgeMat() {
  edgeSeed = (edgeSeed * 48271) % 2147483647;
  const j = (edgeSeed / 2147483647 - 0.5) * 0.06;
  const col = new THREE.Color(PAPER_EDGE).multiplyScalar(1 + j);
  const mat = withPaperTone(new THREE.MeshStandardMaterial({ color: col, roughness: 1, normalMap: paperVariant(), normalScale: new THREE.Vector2(0.6, 0.6) }));
  if (state.manifest?.edges === 2) withEdgeColors(mat);
  return mat;
}
// Schnitt mit den Farben der Seiten (manifest.edges, pages/edges.png): randlose Bilder färben die Kante, im Streiflicht sieht man den Verlauf.
// Je Blatt eine Spalte, drei Bänder à 64 Zeilen: Vorderkante (unten → oben), Kopf und Fuß (Rücken → Vorderkante). Lage aus der Bind-Pose.
const EDGE_WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); EDGE_WHITE.needsUpdate = true;
const edgeAtlas = { value: EDGE_WHITE };
function withEdgeColors(mat) {
  const prev = mat.onBeforeCompile, col = { value: 0.5 }, size = { value: new THREE.Vector3(1, PAGE_H, 1) };
  mat.userData.edgeCol = col; mat.userData.edgeSize = size;
  mat.onBeforeCompile = (sh, r) => {
    prev(sh, r);
    sh.uniforms.edgeAtlas = edgeAtlas; sh.uniforms.edgeCol = col; sh.uniforms.edgeSize = size;
    sh.vertexShader = 'varying vec3 vEdgeP;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvEdgeP = position;');
    sh.fragmentShader = 'uniform sampler2D edgeAtlas;\nuniform float edgeCol;\nuniform vec3 edgeSize;\nvarying vec3 vEdgeP;\n' + sh.fragmentShader
      .replace('float printAmt = 0.0, plateH = 0.0;', `{   // Schnitt: das Papier ist innen weiß, die Druckfarbe liegt nur als dünne Schicht an Vorder- (+z) und Rückseite (−z) des Blatts
		float band = vEdgeP.x > edgeSize.x - 1e-4 ? 0.0 : ( vEdgeP.y > 0.0 ? 1.0 : 2.0 );   // Vorderkante, Kopf, Fuß
		float t = band < 0.5 ? vEdgeP.y / edgeSize.y + 0.5 : vEdgeP.x / edgeSize.x;          // Vorderkante: unten → oben; Kopf/Fuß: Rücken → Vorderkante
		float r = 63.0 * ( 1.0 - clamp( t, 0.0, 1.0 ) ) + 0.5, zn = vEdgeP.z / edgeSize.z;
		vec3 cF = texture2D( edgeAtlas, vec2( edgeCol, 1.0 - ( 64.0 * band + r ) / 384.0 ) ).rgb;
		vec3 cB = texture2D( edgeAtlas, vec2( edgeCol, 1.0 - ( 64.0 * ( band + 3.0 ) + r ) / 384.0 ) ).rgb;
		float far = clamp( ( fwidth( zn ) - 0.4 ) / 1.2, 0.0, 1.0 );   // das Blatt ist schmaler als ein Pixel: Mittel der Schichten statt Moiré
		float wF = mix( smoothstep( 0.35, 0.8, zn ), 0.2, far ), wB = mix( smoothstep( -0.35, -0.8, zn ), 0.2, far );
		diffuseColor.rgb *= mix( vec3( 1.0 ), cF, wF ) * mix( vec3( 1.0 ), cB, wB );
	}
	float printAmt = 0.0, plateH = 0.0;`);
  };
  mat.customProgramCacheKey = () => 'paper-ink-edge2';
}
const coverEdgeMat = new THREE.MeshStandardMaterial({ color: COVER, roughness: 0.85, normalMap: boardNormal, normalScale: new THREE.Vector2(0.4, 0.4) });
const hiddenMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });   // Vorderdeckel außen: die geprägte Fläche liegt darüber; unsichtbar, aber im Schattenpass (sonst wirft der aufgeklappte Deckel ab ~50° keinen Schatten)
// Papierstruktur je Seite und je Blattkante versetzt (und gespiegelt): sonst liegt auf jeder Seite dasselbe Muster, und im Schnitt laufen gleiche Linien.
// Klone teilen das Bild (eine Textur auf der GPU), nur Versatz und Wiederholung sind eigen; der Papierton im Shader folgt denselben Koordinaten.
let paperSeed = 99991;
function paperVariant() {
  const t = paperNormal.clone(), r = () => ((paperSeed = (paperSeed * 48271) % 2147483647) / 2147483647);
  t.offset.set(r(), r());
  if (r() < 0.5) t.repeat.x *= -1;
  if (r() < 0.5) t.repeat.y *= -1;
  return t;
}
function pageMat(face = 'front') {
  return withPaperTone(new THREE.MeshPhysicalMaterial({
    color: PAPER, roughness: 1, metalness: 0, specularIntensity: 0.25,   // ungestrichenes Papier glänzt kaum, auch im Streiflicht nicht (sonst wirkt es wie Kunststoff)
    normalMap: paperVariant(), normalScale: new THREE.Vector2(1.5 * PAPER_OPT.relief, 1.5 * PAPER_OPT.relief),   // Bütten: Relief im Streiflicht deutlich
    aoMap: face === 'front' ? aoFront : aoBack, aoMapIntensity: 1,
  }), noPrints());
}
// Normal-Map für eine Deckelseite mit Falz (Rinne groove mm vom Rücken) und Papierfasern; mirrored: Rücken bei u = 1 (Rückdeckel außen)
function grooveNormal(groove, mirrored) {
  const W = 1024, H = Math.round((W * PAGE_MM[1]) / PAGE_MM[0]), pxPerMm = W / PAGE_MM[0], hgt = new Float32Array(W * H), fib = paper.height;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const xm = (mirrored ? W - 1 - x : x) / pxPerMm;
    hgt[y * W + x] = -0.55 * Math.exp(-(((xm - groove) / 1.3) ** 2)) + 0.05 * (fib[((y * 2) % 512) * 512 + ((x * 2) % 512)] - 0.5);
  }
  return dataTex(heightToNormalCanvas(hgt, W, H, pxPerMm, false), { wrap: false });
}
let _jacketEdge = null;
function jacketEdge() {   // Kanten der Pappe: dasselbe Umschlagpapier (Fasern, Wolken, Färbung), Texturkoordinaten in Kacheln (roundBoard)
  return (_jacketEdge ??= withCoverPaper(new THREE.MeshStandardMaterial({ map: EDGE_WHITE, color: new THREE.Color(state.manifest.jacketColor ?? '#e8603c'), roughness: 0.95, normalMap: paperNormal, normalScale: new THREE.Vector2(0.3, 0.3) }), [COVER_PAPER.tile, COVER_PAPER.tile]));
}
function coverMat() {
  return new THREE.MeshPhysicalMaterial({
    color: COVER, roughness: 0.88, metalness: 0,
    normalMap: boardNormal, normalScale: new THREE.Vector2(0.35, 0.35),
    clearcoat: 0, clearcoatRoughness: 0.16,
    envMapIntensity: 1.0,
  });
}

// ── Boden und Kontaktschatten ────────────────────────────────────
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(20, 96),
  new THREE.MeshStandardMaterial({ color: FLOOR, roughness: 0.96, metalness: 0, envMapIntensity: 0.35 }),
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
// weicher dunkler Hof direkt unter dem Buch (das Buch liegt auf, statt zu schweben); folgt der Grundfläche beim Aufschlagen
const contact = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.filter = 'blur(9px)';
  ctx.fillStyle = 'rgba(0,0,0,1)';
  ctx.fillRect(64, 64, 128, 128);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: canvasTexture(c), transparent: true, opacity: 0.55, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.0006;
  m.renderOrder = 1;
  scene.add(m);
  return m;
})();

// Buch-Gruppe: lokal liegen die Seiten in der XY-Ebene, +z = Höhe über dem Tisch; −90° um x legt das Buch auf den Boden
const book = new THREE.Group();
book.rotation.x = -Math.PI / 2;
book.position.y = 0.0008;
scene.add(book);

// ── Blatt-Geometrie mit Skinning ─────────────────────────────────
// Lage der Bones entlang der Breite: am Rücken fein, zur Vorderkante grob
function boneXs(w) {
  const xs = [0], fine = Math.min(FINE, w * 0.4);
  for (let k = 1; k <= FINE_SEG; k++) xs.push((fine * k) / FINE_SEG);
  for (let k = 1; k <= COARSE_SEG; k++) xs.push(fine + ((w - fine) * k) / COARSE_SEG);
  return xs;
}
// Zwei Bone-Ketten je Blatt, eine an der unteren Kante (Bones 0 … SEGMENTS), eine an der oberen (SEGMENTS+1 …); jeder Punkt hängt
// in x an zwei benachbarten Bones und in y anteilig an beiden Ketten. Laufen die Ketten beim Blättern versetzt, entsteht die schräge Wölbung.
function skin(geo, xs) {
  const pos = geo.attributes.position, NB = SEGMENTS + 1;
  geo.computeBoundingBox();
  const y0 = geo.boundingBox.min.y, hY = geo.boundingBox.max.y - y0 || 1;
  const skinIndex = new Uint16Array(pos.count * 4);
  const skinWeight = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    const x = Math.min(xs[SEGMENTS], Math.max(0, pos.getX(i)));
    let b = 0;
    while (b < SEGMENTS - 1 && xs[b + 1] <= x) b++;
    const t = Math.min(1, Math.max(0, (x - xs[b]) / (xs[b + 1] - xs[b])));
    const v = Math.min(1, Math.max(0, (pos.getY(i) - y0) / hY));   // 0 unten, 1 oben
    skinIndex.set([b, b + 1, NB + b, NB + b + 1], i * 4);
    skinWeight.set([(1 - t) * (1 - v), t * (1 - v), (1 - t) * v, t * v], i * 4);
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  geo.userData.xs = xs;
  return geo;
}
function makeSheetGeometry(w, h, d, round = 0, sub = 1, groove = 0, inner = 0) {
  const xs = boneXs(w), geo = new THREE.BoxGeometry(w, h, d, SEGMENTS * sub, 6, round ? 12 : 1);   // 6 Reihen in der Höhe: die schräge Wölbung bleibt glatt; sub: feiner (Falz)
  geo.translate(w / 2, 0, 0);   // Rücken bei x = 0
  // Gitter in x auf die Bone-Lage ziehen (fein am Rücken), die Texturkoordinaten mitnehmen
  const pos = geo.attributes.position, uv = geo.attributes.uv, nrm = geo.attributes.normal, step = w / (SEGMENTS * sub);
  for (let i = 0; i < pos.count; i++) {
    const fi = Math.round(pos.getX(i) / step) / sub, i0 = Math.min(SEGMENTS - 1, Math.floor(fi)), xNew = xs[i0] + (xs[i0 + 1] - xs[i0]) * (fi - i0), fNew = xNew / w;
    pos.setX(i, xNew);
    if (Math.abs(nrm.getX(i)) > 0.5) continue;           // Stirnflächen: u läuft dort nicht entlang x
    uv.setX(i, nrm.getZ(i) < -0.5 ? 1 - fNew : fNew);    // Rückseite (−z) läuft in u gespiegelt
  }
  if (round) roundBoard(geo, round);
  if (groove) {   // Falz: die Pappe läuft neben dem Rücken durch eine Rinne (beide Seiten), so knickt das Papier ins Gelenk statt als runder Stab
    const d2 = d / 2;
    for (let i = 0; i < pos.count; i++) {
      const g = FALZ.depth * MM * Math.exp(-(((pos.getX(i) - groove) / (FALZ.width * MM)) ** 2));
      pos.setZ(i, pos.getZ(i) * (1 - g / d2));
    }
  }
  if (inner) {   // Gelenk: am Rücken ist die Pappe zu Ende, dort liegt nur der dünne Bezug an der Außenseite. Die Innenseite läuft zum Rücken hin
    // an die Außenseite heran (inner: Vorzeichen der Innenseite in z), so biegt sich beim Aufschlagen kein dicker Wulst über die erste Seite.
    const d2 = d / 2;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), t = 1 - Math.min(1, Math.max(0, (x - HINGE.full * MM) / ((HINGE.end - HINGE.full) * MM)));
      if (t <= 0) continue;
      const g = groove ? FALZ.depth * MM * Math.exp(-(((x - groove) / (FALZ.width * MM)) ** 2)) : 0, zo = -inner * (d2 - g);   // Außenseite an dieser Stelle
      const k = 1 - (1 - HINGE.keep) * (t * t * (3 - 2 * t));
      pos.setZ(i, zo + (pos.getZ(i) - zo) * k);
    }
  }
  return skin(geo, xs);
}
// Rücken (Schutzumschlag-Bücher): ein flaches Brett (Dicke d, Höhe h, Länge T entlang des Streifens, außen −x), die Außenkanten rund (Radius r),
// so geht der Rücken weich in die Deckel über. Texturkoordinate u entlang des Streifens nur außen; innen, an Kopf und Fuß u < 0: dort zieht
// ClampToEdge den Rand des Rückenbilds (Umschlagfarbe) heran.
function roundSpine(d, h, T, r) {
  const ax = (L, k, mid) => { const t = []; for (let i = 0; i <= k; i++) t.push((r * i) / k); for (let i = 1; i < mid; i++) t.push(r + ((L - 2 * r) * i) / mid); for (let i = 0; i <= k; i++) t.push(L - r + (r * i) / k); return t; };
  const X = ax(d, 5, 2), Y = ax(h, 5, 8), Z = ax(T, 5, 12);
  const geo = new THREE.BoxGeometry(1, 1, 1, X.length - 1, Y.length - 1, Z.length - 1);
  const pos = geo.attributes.position, nrm = geo.attributes.normal, uv = geo.attributes.uv;
  const pick = (A, v) => A[Math.round((v + 0.5) * (A.length - 1))];
  const p = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const outerOrEnd = nrm.getX(i) < -0.5 || Math.abs(nrm.getZ(i)) > 0.5, capF = Math.abs(nrm.getY(i)) > 0.5;   // Fläche vor dem Runden: außen (−x) oder Enden (±z); innen und Kopf/Fuß nur Umschlagfarbe
    p.set(pick(X, pos.getX(i)) - d, pick(Y, pos.getY(i)) - h / 2, pick(Z, pos.getZ(i)));   // x ∈ [−d, 0], z ∈ [0, T]
    c.set(Math.max(p.x, -d + r), Math.max(-h / 2 + r, Math.min(h / 2 - r, p.y)), Math.max(r, Math.min(T - r, p.z)));   // innen (x = 0) eckig
    n.subVectors(p, c);
    if (n.length() > 1e-9) { n.normalize(); p.copy(c).addScaledVector(n, r); nrm.setXYZ(i, n.x, n.y, n.z); }
    pos.setXYZ(i, p.x, p.y, p.z);
    uv.setXY(i, outerOrEnd ? p.z / T : -1 + p.x / T, capF ? p.z / h : (p.y + h / 2) / h);   // Kopf/Fuß: u < 0 (Umschlagfarbe), aber in mm laufend: das Papier hat dort Struktur   // je Fläche stetig: sonst läuft u in einem Dreieck quer durchs Rückenbild (dunkle Striche)
  }
  geo.computeBoundingSphere();
  return geo;
}
// Pappe mit Bezugspapier (Schutzumschlag-Bücher): Kopf, Fuß und Vorderkante rund gezogen (Radius r), am Rücken gerade. Die Seitenflächen
// laufen als Profil um die Kante (Viertelbogen, gerades Stück, Viertelbogen), die Deckelflächen enden dort, wo die Rundung beginnt.
function roundBoard(geo, r) {
  const pos = geo.attributes.position, nrm = geo.attributes.normal, uv = geo.attributes.uv;
  geo.computeBoundingBox();
  const w = geo.boundingBox.max.x, hh = geo.boundingBox.max.y, d2 = geo.boundingBox.max.z, E = 1e-7;
  r = Math.min(r, d2 * 0.95);
  const q = (Math.PI * r) / 2, mid = 2 * d2 - 2 * r, L = 2 * q + mid;
  const prof = (z) => {   // z ∈ [−d/2, d/2] → [Einzug von der Kante, z, Normale cos φ, sin φ]
    let s = ((z + d2) / (2 * d2)) * L;
    if (s < q) { const ph = -Math.PI / 2 + s / r; return [r * (1 - Math.cos(ph)), -d2 + r + r * Math.sin(ph), Math.cos(ph), Math.sin(ph)]; }
    s -= q;
    if (s < mid) return [0, -d2 + r + s, 1, 0];
    const ph = Math.min(Math.PI / 2, (s - mid) / r);
    return [r * (1 - Math.cos(ph)), d2 - r + r * Math.sin(ph), Math.cos(ph), Math.sin(ph)];
  };
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
    if (Math.abs(nz) > 0.5) { pos.setX(i, Math.min(x, w - r)); pos.setY(i, Math.max(-hh + r, Math.min(hh - r, y))); continue; }
    const [ins, zz, c, sn] = prof(z);
    pos.setZ(i, zz);
    const tmm = MM * COVER_PAPER.tile;   // Kanten: Texturkoordinaten in Papierkacheln (entlang der Kante, um die Rundung)
    uv.setXY(i, (Math.abs(nx) > 0.5 ? y : x) / tmm, (((z + d2) / (2 * d2)) * L) / tmm);
    if (x > w - E) pos.setX(i, w - ins);
    if (Math.abs(y) > hh - E) pos.setY(i, Math.sign(y) * (hh - ins));
    if (nx > 0.5) nrm.setXYZ(i, c, 0, sn);
    else if (Math.abs(ny) > 0.5) nrm.setXYZ(i, 0, Math.sign(ny) * c, sn);
  }
  pos.needsUpdate = true; nrm.needsUpdate = true;
}
// Außenseite des Vorderdeckels: dicht unterteilt, damit die Prägung als echte Geometrie entsteht
function makeCoverFaceGeometry(w, h, d, xs, round = 0) {
  const seg = coarse ? 240 : 420;   // Handy: weniger Punkte
  const geo = new THREE.PlaneGeometry(w, h, seg, seg);
  geo.translate(w / 2, 0, d / 2 + 0.00001);
  if (round) {   // runde Kanten: die Fläche endet, wo die Rundung beginnt
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) { pos.setX(i, Math.min(pos.getX(i), w - round)); pos.setY(i, Math.max(-h / 2 + round, Math.min(h / 2 - round, pos.getY(i)))); }
  }
  return skin(geo, xs);
}

function makeSheet(geo, thickness, isCover, outerFace = 'front') {
  const embossed = isCover && outerFace === 'front';
  const front = embossed ? hiddenMat : pageMat('front');
  const back = isCover && outerFace === 'back' ? coverMat() : pageMat('back');
  if (isCover && outerFace === 'back' && state.manifest?.jacket) withCoverPaper(back, [PAGE_MM[0] + OVER / MM, PAGE_MM[1] + 2 * OVER / MM]);
  const edge = isCover ? coverEdgeMat : edgeMat();
  const jk = isCover && state.manifest?.jacket;   // Schutzumschlag: das Bezugspapier läuft rund um alle Kanten der Pappe
  const fore = jk ? jacketEdge() : edge, side = jk ? jacketEdge() : edge;
  const mesh = new THREE.SkinnedMesh(geo, [fore, side, side, side, front, back]);   // +x, −x, +y, −y, +z (vorn), −z (hinten)
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  const xs = geo.userData.xs;
  const chain = () => {
    const c = [];
    for (let i = 0; i <= SEGMENTS; i++) {
      const bone = new THREE.Bone();
      if (i > 0) { bone.position.x = xs[i] - xs[i - 1]; c[i - 1].add(bone); }
      c.push(bone);
    }
    mesh.add(c[0]);
    return c;
  };
  const low = chain(), high = chain();   // untere und obere Kante
  const skeleton = new THREE.Skeleton([...low, ...high]);
  mesh.bind(skeleton);
  let faceMat = null;
  if (embossed) {   // geprägte Fläche: eigenes SkinnedMesh am selben Skelett (gleiche Bind-Pose: beide beim Binden im Ursprung)
    faceMat = coverMat();
    if (jk) withCoverPaper(faceMat, [PAGE_MM[0] + OVER / MM, PAGE_MM[1] + 2 * OVER / MM], state.manifest.finish === 'foil');
    const face = new THREE.SkinnedMesh(makeCoverFaceGeometry(geo.parameters.width, geo.parameters.height, thickness, xs, geo.userData.round ?? 0), faceMat);
    face.receiveShadow = true;
    face.frustumCulled = false;
    mesh.add(face);
    face.bind(skeleton, new THREE.Matrix4());
  }
  return {
    mesh, chains: [low, high], xs, mids: xs.slice(0, -1).map((x, k) => (x + xs[k + 1]) / 2), dirs: new Float32Array(SEGMENTS),
    dR: new Float32Array(SEGMENTS), dL: new Float32Array(SEGMENTS), lR: new Float32Array(SEGMENTS), lL: new Float32Array(SEGMENTS),
    lead: 0.8, leadS: 0.8,   // welche Ecke führt: +1 unten, −1 oben, 0 gerade (aus der Griffhöhe; Klick: unten)
    front: faceMat ?? front, back, thickness, isCover, outerFace, edge,
    angle: 0, bind: 0, dir: 1,   // bind: Abstand der Bindestelle vom unteren Ende des Rückens (Rückdeckel), Blattmitte
    frontPage: null, backPage: null, override: null,
  };
}

// ── Buch-Zustand ─────────────────────────────────────────────────
const state = {
  sheets: [], cur: 0, pageW: PAGE_H, numPages: 0, manifest: null,
  textures: new Map(), loading: new Set(), thumbs: new Map(), thumbTex: null, openness: 0, center: PAGE_H / 2, extL: 0, extR: 1,
  spine: null, finish: null, total: 0, auto: true, zoom: 1,
};

// Seitenbild-URL: pages/001.jpg …
const pagePath = (p) => `pages/${String(p).padStart(3, '0')}${coarse && (p === 1 || state.manifest?.small) ? 's' : ''}.jpg`;
const loadTex = (path, onLoad, onErr = () => {}) => assetUrl(path).then((u) => (u ? new THREE.TextureLoader().load(u, onLoad, undefined, onErr) : onErr()), onErr);   // Handy: Deckel (und mit manifest.small alle Seiten) in 1280 px   // Handy: Deckel (und mit manifest.small alle Seiten) in 1280 px

function buildBook(m) {
  setFormat(m.pageMm, m.paper);
  if (m.coverColor) coverEdgeMat.color.set(m.coverColor);   // Karton-Deckel in einer anderen Farbe als Anthrazit: Kanten und Rücken dazu
  const light = m.light ?? (m.jacket ? 'steep' : 'raking');   // manifest.light: 'raking' (Streiflicht, ca. 25°), 'steep' (ca. 55°) oder [x, y, z]
  if (light === 'steep') key.position.set(2.6, 5.2, -2.6);   // steiler, von hinten rechts: die gewölbte Folie fängt den Glanz auch in der Standardansicht (Standard beim Schutzumschlag)
  else if (Array.isArray(light) && light.length === 3) key.position.set(...light);
  const n = m.pages, w = PAGE_H * (PAGE_MM[0] / PAGE_MM[1]);
  state.numPages = n;
  state.pageW = w;
  const inner = Math.max(1, (n - 4) / 2);                       // Blätter zwischen den Deckeln
  const blockD = Math.max(4 * MM, (m.spineMm - 2 * (m.coverMm ?? 0.6)) * MM);  // Buchblock aus dem gedruckten Rücken (dort 0,6 mm Umschlag), unabhängig von der Pappe im 3D-Buch
  const sheetD = (blockD / inner) * (m.paperScale ?? PAPER_SCALE);   // manifest.paperScale: dünneres oder dickeres Volumen

  const sheetGeo = makeSheetGeometry(w, PAGE_H, sheetD);
  const CASE = !!(m.jacket || m.case);   // Hardcover mit bezogenen Pappen (manifest.case, oder mit Schutzumschlag): runde Kanten, Rückenbrett, Falz
  const round = CASE ? 1.0 * MM : 0;   // Bezug rund um die Kanten der Pappe
  const coverGeo = makeSheetGeometry(w + OVER, PAGE_H + 2 * OVER, COVER_D, round, CASE ? 4 : 1, CASE && m.groove ? m.groove * MM : 0, CASE ? -1 : 0);   // Vorderdeckel: innen −z
  const backGeo = CASE ? makeSheetGeometry(w + OVER, PAGE_H + 2 * OVER, COVER_D, round, 4, m.groove ? m.groove * MM : 0, 1) : coverGeo;   // Rückdeckel: innen +z
  coverGeo.userData.round = backGeo.userData.round = round;

  const cover = makeSheet(coverGeo, COVER_D, true, 'front');
  cover.frontPage = 1; cover.backPage = 2;
  state.sheets.push(cover);
  for (let j = 1; j <= inner; j++) {
    const s = makeSheet(sheetGeo, sheetD, false);
    s.frontPage = 2 * j + 1; s.backPage = 2 * j + 2;
    state.sheets.push(s);
  }
  const backCover = makeSheet(backGeo, COVER_D, true, 'back');
  backCover.frontPage = n - 1; backCover.backPage = n;
  state.sheets.push(backCover);
  for (const s of state.sheets) book.add(s.mesh);
  if (m.jacket) {   // Buchblock aus Lagen (8 Blätter): jede Lage und jedes Blatt minimal versetzt, der Schnitt ist nicht glatt wie gerechnet
    let sd = 1234567; const rnd = () => ((sd = (sd * 48271) % 2147483647) / 2147483647 - 0.5) * 2;
    const lag = []; for (let g = 0; g < state.sheets.length / 8 + 1; g++) lag.push([-0.06 - rnd() * 0.06, rnd() * 0.04]);   // mm: zur Vorderkante hin minimal zurück, nie vom Rücken weg (sonst Lücken am Kapitalband)
    state.sheets.forEach((s, j) => {
      if (s.isCover) return;
      const [gx, gy] = lag[Math.floor((j - 1) / 8)], dx = Math.min(0, gx + rnd() * 0.03) * MM, dy = (gy + rnd() * 0.015) * MM;
      for (const ch of s.chains) ch[0].position.set(dx, dy, 0);
    });
  }
  if (CASE) cover.back.aoMapIntensity = backCover.front.aoMapIntensity = 1.6;   // Deckel innen: das Vorsatz läuft im Gelenk tief in den Falz, dort kein heller Grat
  state.sheets.forEach((s, j) => { const u = s.edge?.userData?.edgeCol; if (u) { u.value = (j + 0.5) / state.sheets.length; s.edge.userData.edgeSize.value.set(w, PAGE_H, s.thickness / 2); } });
  state.thumbsReady = !m.thumbs; state.edgesReady = m.edges !== 2;
  if (m.thumbs) loadTex('pages/thumbs.jpg', (t) => {
    t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter;
    state.thumbTex = t; refreshMaps(); state.thumbsReady = true;
  }, () => { state.thumbsReady = true; });
  if (m.edges === 2) loadTex('pages/edges.png', (t) => {
    t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    edgeAtlas.value = t; state.edgesReady = true;
  }, () => { state.edgesReady = true; });
  state.total = state.sheets.reduce((t, s) => t + s.thickness, 0);
  if (m.jacket && m.groove) state.backNormal = grooveNormal(m.groove, true);   // Rückdeckel: Falz und Papierfasern
  let acc = 0;   // Bindestellen: vom Rückdeckel (unten) zum Vorderdeckel (oben)
  for (let i = state.sheets.length - 1; i >= 0; i--) { state.sheets[i].bind = acc + state.sheets[i].thickness / 2; acc += state.sheets[i].thickness; }

  // Rücken: außen (−x) das Rückenbild aus dem Umschlagbogen, der Rest dunkel; steht beim geschlossenen Buch, im offenen liegt er unten
  const spineGeo = CASE ? roundSpine(1.5 * MM, PAGE_H + 2 * OVER, state.total, 0.7 * MM) : new THREE.BoxGeometry(COVER_D, PAGE_H + 2 * OVER, 1);   // Rückeneinlage dünner als die Deckel
  if (!CASE) spineGeo.translate(-COVER_D / 2, 0, 0.5);   // vom unteren Ende (Rückdeckel) entlang des Streifens, außen −x
  const spineMat = m.jacket   // Schutzumschlag: matter Papierrücken
    ? new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, normalMap: paperNormal, normalScale: new THREE.Vector2(0.6, 0.6) })
    : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, normalMap: boardNormal, normalScale: new THREE.Vector2(0.3, 0.3) });
  if (m.jacket) withCoverPaper(spineMat, [state.total / MM, PAGE_H / MM + 2 * OVER / MM], m.finish === 'foil');   // Rücken: dasselbe Umschlagpapier, Titel in Folie
  const sideM = m.jacket ? jacketEdge() : coverEdgeMat, endM = sideM;   // Schutzumschlag: nirgends schwarzer Karton, das Umschlagpapier läuft um
  const innerM = new THREE.MeshStandardMaterial({ color: new THREE.Color(m.caseColor ?? (m.jacket ? '#6b5a48' : COVER)).multiplyScalar(0.5), roughness: 0.92, normalMap: paperNormal, normalScale: new THREE.Vector2(0.5, 0.5) });   // Innenseite des Rückens: im Bund sieht man dort den Falz des Vorsatzpapiers
  state.spine = new THREE.Mesh(spineGeo, CASE ? [innerM, spineMat, spineMat, spineMat, spineMat, spineMat] : [sideM, spineMat, sideM, sideM, endM, endM]);   // +x innen, −x Rückenbild, ±y Kopf/Fuß, ±z Übergang zu den Deckeln
  state.spine.userData.fixed = CASE;   // in echter Länge gebaut, nicht skaliert
  state.spine.castShadow = true;
  state.spine.receiveShadow = true;
  book.add(state.spine);
  if (m.headband) {   // Kapitalband: kleine Wulst aus Garn oben und unten am Rücken des Buchblocks, folgt dem Rücken beim Aufschlagen
    const c = document.createElement('canvas'); c.width = 64; c.height = 8;   // Garnstreifen quer
    const cx = c.getContext('2d'); cx.fillStyle = m.headband; cx.fillRect(0, 0, 64, 8);
    for (let i = 0; i < 64; i += 4) { cx.fillStyle = 'rgba(255,240,220,.18)'; cx.fillRect(i, 0, 1.6, 8); }
    const tex = canvasTexture(c); tex.wrapS = THREE.RepeatWrapping; tex.repeat.set(18, 1);
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75 });
    const r = 1.25 * MM, geo = new THREE.CylinderGeometry(r, r, 1, 20, 1);
    geo.rotateX(Math.PI / 2); geo.translate(0, 0, 0.5);   // Achse entlang z (wie der Rücken), Länge 1
    state.headbands = [-1, 1].map((sgn) => {
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = true; mesh.userData.y = sgn * (PAGE_H / 2 + 0.45 * MM - r);   // oben 0,45 mm über dem Schnitt
      book.add(mesh); return mesh;
    });
  }
  loadTex('pages/spine.jpg', (t) => {
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
    // Fläche −x der Box: u entlang der Dicke (Rück- → Vorderdeckel), v entlang der Höhe, wie das Bild aus dem Umschlagbogen; keine Drehung, keine Spiegelung
    // der Block ist dicker als der gedruckte Rücken (PAPER_SCALE): das Rückenbild bleibt in seiner Breite mittig, der Rand läuft in der Deckelfarbe weiter
    const r = state.total / Math.max(1e-6, m.spineMm * MM);
    t.wrapS = THREE.ClampToEdgeWrapping; t.repeat.x = r; t.offset.x = (1 - r) / 2;
    spineMat.map = t; spineMat.needsUpdate = true;
    if (!(m.jacket && m.finish === 'foil')) state.spineReady = true;
    else setTimeout(async () => {   // Rückentitel in derselben Folie wie vorn: Prägung als Normal-Map, Kontur, Folienmaske
      const f = coverFinish(t.image, 'foil', { widthMm: m.spineMm, groove: 0, px: Math.round(m.spineMm * (coarse ? 8 : 16)), mask: await finishMask('spine') });
      for (const x of [f.normal, f.aoMap, f.rough]) { x.wrapS = THREE.ClampToEdgeWrapping; x.repeat.x = r; x.offset.x = (1 - r) / 2; x.needsUpdate = true; }
      Object.assign(spineMat, { normalMap: f.normal, aoMap: f.aoMap, roughnessMap: f.rough, roughness: 1, metalnessMap: f.rough, metalness: 1 });
      spineMat.normalScale.set(1, 1); spineMat.needsUpdate = true;
      state.spineReady = true;
    }, 300);
  }, () => { state.spineReady = true; });

  state.cur = 0;
  layoutSheets(true);
  updatePageInfo();
  scheduleLoad();
}

// ── Layout & Animation ───────────────────────────────────────────
// Dicke links (Blätter 0 … cur-1) und rechts; daraus der Winkel des Rückens. Die Blätter selbst behalten ihre Bindestelle.
function layoutSheets(snap = false) {
  const { sheets, cur } = state;
  const n = sheets.length;
  if (!n) return;
  let tl = 0;
  for (let i = 0; i < cur; i++) tl += sheets[i].thickness;
  state.Tl = tl; state.Tr = state.total - tl;
  state.targetTheta = Math.PI * (tl / state.total);
  state.targetOpen = cur > 0 && cur < n ? 1 : 0;
  state.targetCenter = cur === 0 ? state.pageW / 2 : cur === n ? -state.pageW / 2 : 0;
  state.targetExtR = cur < n ? 1 : 0;
  state.targetExtL = cur > 0 ? 1 : 0;
  if (snap) {
    sheets.forEach((s, i) => { s.angle = i < cur ? Math.PI : 0; });
    state.theta = state.targetTheta;
    state.openness = state.targetOpen;
    state.center = state.targetCenter;
    state.extR = state.targetExtR; state.extL = state.targetExtL;
    homePose(home); camera.position.copy(home.pos); controls.target.copy(home.target); controls.update();
  }
}

// Weg einer Hälfte (Stapel) vom Rücken auf den Tisch, für die Außenlage (Deckelseite, Abstand o = 0):
// am Streifenende S Knick von der Richtung a0 (senkrecht zum Rücken) zur Richtung phi, gerade Strecke L, Bogen (Radius RL) zur Waagerechten af.
// sig: Drehsinn am Knick (rechte Hälfte im Uhrzeigersinn −1, linke Hälfte gegen den Uhrzeigersinn +1). Die Blätter darüber sind
// Parallelkurven im Abstand o: am Knick Bögen mit Radius o (außen), am Aufsetzen Radius RL − o (innen); RL ist größer als der Stapel.
function pilePath(S, a0, sig, af, board) {
  const zS = S.z;
  if (zS < 1e-6) return { a0, sig, af, phi: af, L: 0, RL: 0, gam: 0 };
  const gam = Math.asin(Math.min(1, zS / (board + 4 * MM)));   // Deckelkante gerade eben über dem Tisch, nie darunter
  return { a0, sig, af, phi: af + sig * gam, L: Infinity, RL: 0, gam };
}
// Punkt der Kurve eines Blatts im Abstand o an der Bogenlänge s, relativ zur Bindestelle (geschlossen: Bogen, Gerade, Bogen, flach)
function pathPoint(p, o, s, out) {
  let x = 0, z = 0;
  const sw1 = Math.abs(p.phi - p.a0), l1 = o * sw1;
  if (l1 > 0) {
    const t = Math.min(s, l1), a = p.a0 + (p.sig * t) / o;
    x += o * p.sig * (Math.sin(a) - Math.sin(p.a0)); z -= o * p.sig * (Math.cos(a) - Math.cos(p.a0));
    s -= t;
    if (s <= 0) { out.x = x; out.z = z; return out; }
  }
  const tl = Math.min(s, p.L);
  x += tl * Math.cos(p.phi); z += tl * Math.sin(p.phi); s -= tl;
  if (s > 0 && p.gam > 0) {
    const r2 = Math.max(p.RL - o, 1e-6), t = Math.min(s, r2 * p.gam), sg = -p.sig, a = p.phi + (sg * t) / r2;
    x += r2 * sg * (Math.sin(a) - Math.sin(p.phi)); z -= r2 * sg * (Math.cos(a) - Math.cos(p.phi));
    s -= t;
  }
  if (s > 0) { x += s * Math.cos(p.af); z += s * Math.sin(p.af); }
  out.x = x; out.z = z;
  return out;
}
// Sehnen zwischen den Bone-Stellen: Richtung (stetig zur Kurvenrichtung) und Länge, damit jeder Knoten genau auf der Kurve liegt
const _p0 = { x: 0, z: 0 }, _p1 = { x: 0, z: 0 };
function chords(p, o, xs, mids, dirs, lens) {
  pathPoint(p, o, xs[0], _p0);
  for (let k = 0; k < SEGMENTS; k++) {
    pathPoint(p, o, xs[k + 1], _p1);
    const dx = _p1.x - _p0.x, dz = _p1.z - _p0.z, ref = pathAngle(p, o, mids[k]);
    let a = Math.atan2(dz, dx) - ref;
    a -= Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
    dirs[k] = ref + a;
    lens[k] = Math.hypot(dx, dz);
    _p0.x = _p1.x; _p0.z = _p1.z;
  }
}
// Richtung (Winkel gegen die Waagerechte, + = gegen den Uhrzeigersinn) eines Blatts im Abstand o an der Bogenlänge s
function pathAngle(p, o, s) {
  const l1 = o * Math.abs(p.phi - p.a0);
  if (s < l1) return p.a0 + (p.sig * s) / o;
  s -= l1;
  if (s < p.L) return p.phi;
  s -= p.L;
  const r2 = Math.max(p.RL - o, 1e-6), l2 = r2 * p.gam;
  if (s < l2) return p.phi - (p.sig * s) / r2;
  return p.af;
}

// Kamera: Standardansicht fast von oben, das Buch (geschlossen oder offen) passt mit Rand ins Bild
const home = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
// Lesemodus (Handy quer, ab der zweiten Doppelseite): frontal von oben, kaum Perspektive, die Doppelseite füllt den Schirm mit wenig Rand
const READ_FOV = 16, VIEW_FOV = 32;
function reading() {
  const n = state.sheets.length;
  return coarse && (isRot() || innerWidth > innerHeight) && state.cur >= 2 && state.cur <= n - 2;
}
function fitDistance(openness, fov = camera.fov, tight = false) {
  const t = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  const wNeed = (1 + openness) * state.pageW + (tight ? 0.08 : 0.45), hNeed = PAGE_H + (tight ? 0.08 : 0.6);
  return Math.max(hNeed / (2 * t), wNeed / (2 * t * camera.aspect));
}
function homePose(out) {
  const read = reading(), polar = read || state.manifest?.view === 'top' ? 0.0005 : HOME_POLAR;   // manifest.view 'top': frontal von oben
  const d = fitDistance(state.openness, read ? READ_FOV : VIEW_FOV, read) * state.zoom;
  out.fov = read ? READ_FOV : VIEW_FOV;
  out.target.set(state.center, 0.02, read ? 0 : 0.04);
  out.pos.set(state.center, 0.02 + d * Math.cos(polar), (read ? 0 : 0.04) + d * Math.sin(polar));
}
// Kamerafahrt zum Auftakt (manifest.intro, ?intro=1): aus der Standardansicht flach über den Deckel (Prägung und Folie im Streiflicht),
// am Rücken entlang, im Bogen zurück nach oben. Jede Eingabe bricht ab (poke). Zeiten in Sekunden, Orte relativ zum Buch.
const INTRO = { T: 10, keys: [0, 3.2, 6.1, 8.1, 10] };
function startIntro() {
  homePose(home);
  const c = state.center, s = PAGE_H, w = state.pageW, x0 = c - w / 2, V = (x, y, z) => new THREE.Vector3(x, y, z);
  const P = [home.pos.clone(), V(x0 - 0.02 * s, 0.3 * s, 0.9 * s), V(x0 - 0.8 * s, 0.25 * s, 0.34 * s), V(c - 0.4 * s, 1.2 * s, 0.9 * s), home.pos.clone()];
  const Q = [home.target.clone(), V(c + 0.05 * w, 0, 0.16 * s), V(x0 + 0.03 * s, state.total * 0.5, 0.02 * s), V(c, 0, 0.03 * s), home.target.clone()];
  state.intro = { t: -0.9, pos: new THREE.CatmullRomCurve3(P, false, 'centripetal'), tgt: new THREE.CatmullRomCurve3(Q, false, 'centripetal'), fov: [home.fov, 28, 24, 30, home.fov] };
}
function introPose(I) {
  const k = INTRO.keys, n = k.length - 1, x = Math.min(1, I.t / INTRO.T), tt = INTRO.T * (0.3 * x + 0.7 * x * x * (3 - 2 * x));   // weich anfahren und auslaufen
  let i = 0; while (i < n - 1 && tt > k[i + 1]) i++;
  const f = Math.min(1, Math.max(0, (tt - k[i]) / (k[i + 1] - k[i]))), fs = f * f * (3 - 2 * f), fov = I.fov[i] + (I.fov[i + 1] - I.fov[i]) * fs;
  I.pos.getPoint((i + f) / n, camera.position); I.tgt.getPoint((i + f) / n, controls.target);
  if (Math.abs(camera.fov - fov) > 1e-3) { camera.fov = fov; camera.updateProjectionMatrix(); }
  camera.lookAt(controls.target);
}
function goHome() {
  state.auto = true;
  controls._sphericalDelta?.set(0, 0, 0);   // Schwung aus dem letzten Ziehen stoppen
}
controls.addEventListener('start', () => { state.auto = false; });

const clock = new THREE.Timer();
const poster = $('poster');
const coverReady = () => !!state.sheets[0]?.front.map && (state.manifest?.finish === 'none' || (!!state.finish && state.sheets[0].front.normalMap === state.finish.normal));
const ready = () => coverReady() && !!state.spineReady && !!state.edgesReady && !!state.thumbsReady && !state.loading.size;   // alles für ein Bild: Poster, Reels, goldene Bilder
const whenReady = async (timeout = 60000) => { for (let t = 0; t < timeout && !ready(); t += 50) await new Promise((r) => setTimeout(r, 50)); return ready(); };
// Vorschaubild (tools/book.sh): genau der erste Anblick (Deckel mit Prägung, Standardansicht) als JPEG, Breite × Höhe fest (Querformat: Höhe füllt,
// Hochformat: Breite füllt – so passt es per CSS bei jeder Fenstergröße), an den lokalen Server geschickt
async function capturePoster() {
  const [W, H] = POSTER === 'p' ? [1080, 2340] : [2880, 1200];
  await whenReady(90000);
  renderer.setPixelRatio(1); renderer.setSize(W, H, false); camera.aspect = W / H; camera.updateProjectionMatrix();
  state.auto = true; step(240);
  homePose(home); camera.position.copy(home.pos); controls.target.copy(home.target); camera.fov = home.fov; camera.updateProjectionMatrix(); controls.update();
  renderer.render(scene, camera);
  await fetch(`/save/poster-${POSTER}.jpg`, { method: 'POST', body: renderer.domElement.toDataURL('image/jpeg', 0.9) });
  document.title = 'poster-done';
}
const held = () => state.hold || !!window.__hold;   // angehalten: nur noch step() bewegt (window.__hold: ältere Reel-Skripte)
function animate() {
  clock.update();
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!held()) { update(dt); renderer.render(scene, camera); }
  if (poster && !poster.classList.contains('gone') && coverReady() && state.spineReady && state.edgesReady) requestAnimationFrame(() => poster.classList.add('gone'));
  if (state.introWanted && !held() && coverReady() && state.spineReady && state.edgesReady) { state.introWanted = false; startIntro(); }   // Ersatzbild weg, sobald der Deckel mit Prägung im 3D-Buch liegt (das Bild ist genau dieser Anblick)
  requestAnimationFrame(animate);
}
function update(dt) {
  const { sheets, cur } = state;
  const n = sheets.length;
  const damp = THREE.MathUtils.damp;
  state.openness = damp(state.openness, state.targetOpen ?? 0, DAMP_MOVE * 0.8, dt);
  state.extR = damp(state.extR, state.targetExtR ?? 1, DAMP_MOVE * 0.6, dt);
  state.extL = damp(state.extL, state.targetExtL ?? 0, DAMP_MOVE * 0.6, dt);
  const c = damp(state.center, state.targetCenter ?? 0, 4, dt);
  const dc = c - state.center;
  state.center = c;
  // Rücken: Streifen der Länge T unter dem Winkel θ; A = unteres Ende (Rückdeckel), B = oberes Ende (Vorderdeckel); das tiefere Ende liegt auf dem Tisch
  state.theta = damp(state.theta ?? 0, state.targetTheta ?? 0, DAMP_MOVE, dt);
  const T = state.total, th = state.theta, cz = (T / 2) * Math.abs(Math.cos(th));
  const dx = -Math.sin(th), dz = Math.cos(th);
  const A = { x: (T / 2) * Math.sin(th), z: cz - (T / 2) * Math.cos(th) };
  const B = { x: A.x + T * dx, z: A.z + T * dz };
  const board = state.pageW + OVER, pathR = pilePath(A, th, -1, 0, board), pathL = pilePath(B, th, +1, Math.PI, board);
  if (state.spine) {
    state.spine.position.set(A.x, 0, A.z);
    state.spine.rotation.y = -th;
    if (!state.spine.userData.fixed) state.spine.scale.z = Math.max(1e-4, T);
  }
  if (state.headbands) for (const hb of state.headbands) {   // am Block entlang, zwischen den Deckeln, knapp innen am Rücken
    const inset = 0.45 * MM;   // dicht am Rücken: deckt die Blattenden (auch die etwas zurückgesetzten Lagen)
    hb.position.set(A.x + COVER_D * dx + inset * Math.cos(th), hb.userData.y, A.z + COVER_D * dz + inset * Math.sin(th));
    hb.rotation.y = -th;
    hb.scale.z = Math.max(1e-4, T - 2 * COVER_D);
  }
  // Kontaktschatten unter der Grundfläche: rechts [0, w], links [−w, 0]
  const w = state.pageW, x0 = -w * state.extL, x1 = w * state.extR;
  contact.scale.set(Math.max(0.01, (x1 - x0) * 1.02) / 0.5, (PAGE_H * 1.02) / 0.5, 1);
  contact.position.x = (x0 + x1) / 2;
  contact.material.opacity = 0.42 + 0.13 * (1 - state.openness);

  for (let i = 0; i < n; i++) {
    const s = sheets[i];
    const target = i < cur ? Math.PI : 0;
    if (s.override !== null) { const a0 = s.angle; s.angle = damp(s.angle, s.override, 30, dt); s.vel = (s.angle - a0) / Math.max(dt, 1e-4); }
    else {
      const v = s.vel ?? 0, accel = TURN_SPRING * TURN_SPRING * (target - s.angle) - 2 * TURN_SPRING * v;
      s.vel = v + accel * dt;
      s.angle += s.vel * dt;
      if (Math.abs(s.angle - target) < 1e-4 && Math.abs(s.vel) < 1e-3) { s.angle = target; s.vel = 0; }
    }
  }
  // Reihenfolge der Blätter: ein Blatt mit kleinerer Nummer liegt rechts oben und links unten, sein Winkel ist also nie kleiner als der des
  // nächsten; der starre Deckel zusätzlich nie unter der vorauslaufenden Ecke des Blatts darunter: beim schnellen Zuklappen wartet er, bis es liegt.
  for (let i = n - 2; i >= 0; i--) {
    const b = sheets[i + 1], s = sheets[i];
    const min = Math.min(Math.PI, b.angle + (s.isCover && !b.isCover ? LEAD * Math.PI * Math.sqrt(Math.max(0, Math.sin(b.angle))) : 0));   // Abstand für die Ecke nur unter dem Deckel: Papier auf Papier fällt gemeinsam (sonst schließt ein Sprung über viele Blätter Blatt für Blatt, ≈ 1 s je Blatt)
    if (s.angle < min) { s.angle = min; s.vel = Math.max(s.vel ?? 0, b.vel ?? 0); }
  }
  for (let i = 0; i < n; i++) {
    const s = sheets[i];
    const target = i < cur ? Math.PI : 0;
    const a = s.angle, u = a / Math.PI;   // 0 = liegt rechts, 1 = liegt links; dazwischen wird umgeblättert
    const turning = Math.sin(a);
    const want = (s.override !== null ? s.override : target) > a - 1e-6 ? 1 : -1;
    s.dir = damp(s.dir, want, 10, dt);   // Richtung weich, sonst springt der Curl, wenn man beim Ziehen umkehrt
    // Bindestelle auf dem Rücken; als Teil der rechten Hälfte hat das Blatt den Abstand bind vom Rückdeckel, links T − bind vom Vorderdeckel
    const oR = s.bind, oL = T - s.bind, w = s.xs[SEGMENTS];
    s.mesh.position.set(A.x + oR * dx, 0, A.z + oR * dz);
    s.leadS = damp(s.leadS, s.lead, 6, dt);
    // Ecke führt: die Kette an der gegriffenen Kante ist im Umblättern voraus, die andere bleibt zurück; Pappe dreht als Ganzes
    const ahead = s.isCover ? 0 : LEAD * Math.sqrt(Math.max(0, turning)) * s.dir;   // die Ecke hebt sich zuerst
    for (let c = 0; c < 2; c++) {
      const side = c === 0 ? s.leadS : -s.leadS;                       // untere Kette +lead, obere −lead
      const uc = Math.min(1, Math.max(0, u + ahead * side));
      const tc = Math.sin(Math.PI * uc);
      const curl = s.isCover ? 0 : TURN_CURL * tc * s.dir * (1 + 0.6 * side);   // die geführte Ecke biegt sich stärker
      if (uc < 1) chords(pathR, oR, s.xs, s.mids, s.dR, s.lR);
      if (uc > 0) chords(pathL, oL, s.xs, s.mids, s.dL, s.lL);
      const bones = s.chains[c];
      for (let k = 0; k < SEGMENTS; k++) {
        const m = s.mids[k];
        const aR = uc < 1 ? s.dR[k] : 0, aL = uc > 0 ? s.dL[k] : 0;
        const lR = uc < 1 ? s.lR[k] : 0, lL = uc > 0 ? s.lL[k] : 0;
        s.dirs[k] = (1 - uc) * aR + uc * aL - curl * (1 - Math.cos((Math.PI * m) / w)) / 2;   // beim Blättern bleibt die Vorderkante etwas zurück
        bones[k + 1].position.x = (1 - uc) * lR + uc * lL;                                    // Sehnenlänge: der Knoten liegt auf der Kurve
      }
      bones[0].rotation.y = -s.dirs[0];
      for (let b = 1; b < SEGMENTS; b++) bones[b].rotation.y = -(s.dirs[b] - s.dirs[b - 1]);
    }
  }

  if (state.intro) {   // Kamerafahrt: die Kamera folgt der Bahn, bis sie endet oder jemand eingreift
    state.intro.t += dt;
    if (state.intro.t >= INTRO.T) { state.intro = null; state.auto = true; poke(); }
    else if (state.intro.t > 0) { introPose(state.intro); return; }
  }
  if (state.auto) {   // Kamera gleitet in die Standardansicht (nach einem Klick, beim Öffnen und Schließen)
    homePose(home);
    const k = 1 - Math.exp(-4 * dt);
    camera.position.lerp(home.pos, k);
    controls.target.lerp(home.target, k);
    if (Math.abs(camera.fov - home.fov) > 0.01) { camera.fov += (home.fov - camera.fov) * k; camera.updateProjectionMatrix(); }
  } else {            // frei gedreht: das Buch bleibt trotzdem in der Mitte
    controls.target.x += dc;
    camera.position.x += dc;
  }
  controls.update();
}

// ── Navigation ───────────────────────────────────────────────────
function goTo(cur, lead = 0.8) {   // lead: welche Ecke beim Umblättern führt (+1 unten, −1 oben); Klick und Pfeile: unten
  const n = state.sheets.length;
  cur = Math.max(0, Math.min(n, cur));
  if (cur === state.cur) return;
  for (let i = Math.min(cur, state.cur); i < Math.max(cur, state.cur); i++) state.sheets[i].lead = lead;
  state.cur = cur;
  layoutSheets();
  updatePageInfo();
  scheduleLoad();
}
const next = () => goTo(state.cur + 1);
const prev = () => goTo(state.cur - 1);

function updatePageInfo() {   // keine Seitenzahl mehr (Svens Wunsch), nur die Pfeile an den Enden aus
  const { sheets, cur } = state;
  const n = sheets.length;
  $('prev').disabled = cur === 0;
  $('next').disabled = cur === n;
}

$('next').addEventListener('click', next);
$('prev').addEventListener('click', prev);
// Zoom (manifest.nav 'scroll': das Mausrad blättert, darum Knöpfe): Standardansicht näher/weiter; frei gedreht: Kamera zum Ziel hin/weg
function zoomBy(f) {
  const z0 = state.zoom; state.zoom = THREE.MathUtils.clamp(z0 * f, 0.35, 1.6);
  if (!state.auto) camera.position.sub(controls.target).multiplyScalar(state.zoom / z0).add(controls.target);
}
$('zoomin')?.addEventListener('click', () => { zoomBy(1 / 1.25); poke(); });
$('zoomout')?.addEventListener('click', () => { zoomBy(1.25); poke(); });
// Blättern durch Scrollen (Mausrad, Trackpad): je Schwung ein Blatt, höchstens alle 0,42 s; runter = vor
let wheelAcc = 0, wheelAt = 0;
canvas.addEventListener('wheel', (e) => {
  if (state.manifest?.nav !== 'scroll' || (EMBEDDED && QS.get('wheel') !== '1')) return;   // eingebettet: das Rad scrollt die Website
  e.preventDefault(); poke();
  const now = performance.now();
  wheelAcc += Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  if (Math.abs(wheelAcc) >= 60 && now - wheelAt > 420) { wheelAcc > 0 ? next() : prev(); goHome(); wheelAt = now; wheelAcc = 0; }
  if (now - wheelAt > 900) wheelAcc *= 0.5;
}, { passive: false });
// Autoplay (manifest.autoplay): wer nichts tut, sieht das Buch nach 6 s von selbst blättern, am Ende schließt es und beginnt von vorn
let idleAt = performance.now(), autoAt = 0;
function poke() { idleAt = performance.now(); if (state.intro) state.intro = null; }   // jede Eingabe beendet auch die Kamerafahrt
for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, poke, { passive: true });
setInterval(() => {
  if (!state.manifest?.autoplay || QS.get('autoplay') === '0' || held() || state.intro || POSTER || document.hidden || drag || !state.sheets.length) return;
  const now = performance.now();
  if (now - idleAt < 6000 || now - autoAt < 2600) return;
  autoAt = now;
  if (state.cur >= state.sheets.length - 1) goTo(0); else next();
  goHome();
}, 200);
window.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { next(); e.preventDefault(); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { prev(); e.preventDefault(); }
  else if (e.key === 'Home') { goTo(0); e.preventDefault(); }
  else if (e.key === 'End') { goTo(state.sheets.length); e.preventDefault(); }
  else if (e.key === 'Escape' || e.key === '0') goHome();
});

// ── Pointer ──────────────────────────────────────────────────────
// Klick auf eine Seite blättert (rechts vor, links zurück) und bringt die Kamera in die Standardansicht; Klick daneben nur die Kamera.
// Ziehen kippt und dreht die Ansicht, auch auf dem Buch; nur wer eine Seite am äußeren Rand greift, blättert sie von Hand um.
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let drag = null, press = null;
// Koordinaten in der Ansicht: im gedrehten Handy-Modus (Container um 90° gedreht) liegen x und y quer zum Bildschirm
function local(ev) {
  if (isRot()) return { x: ev.clientY, y: innerWidth - ev.clientX, w: innerHeight, h: innerWidth };
  const r = canvas.getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top, w: r.width, h: r.height };
}
function pickSheet(ev) {
  const l = local(ev);
  ndc.set((l.x / l.w) * 2 - 1, -(l.y / l.h) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const { sheets, cur } = state;
  const candidates = [];
  if (cur < sheets.length) candidates.push(sheets[cur]);
  if (cur > 0) candidates.push(sheets[cur - 1]);
  for (const s of candidates) s.mesh.computeBoundingSphere();
  const hits = raycaster.intersectObjects(candidates.map((s) => s.mesh), false);
  if (!hits.length) return null;
  const s = candidates.find((c) => c.mesh === hits[0].object);
  const index = sheets.indexOf(s), forward = index >= cur;
  const x = hits[0].point.x;   // Falz bei x = 0, rechte Seite bis +w, linke bis −w
  const lead = THREE.MathUtils.clamp(hits[0].point.z / (PAGE_H / 2), -1, 1);   // Griffhöhe: unten (zum Betrachter, +z) = +1, oben = −1
  return { sheet: s, index, forward, lead, edge: forward ? x > EDGE * state.pageW : x < -EDGE * state.pageW };
}
canvas.addEventListener('pointerdown', (ev) => {
  if (!ev.isPrimary) {   // zweiter Finger: Pinch und Drehen gehören der Kamera; kein Klick, ein angefangenes Blättern wird abgebrochen
    press = null;
    if (drag) { drag.hit.sheet.override = null; drag = null; controls.enabled = !isRot(); }
    return;
  }
  if (ev.button !== 0 || !state.sheets.length) return;
  const hit = pickSheet(ev);
  press = { x: ev.clientX, y: ev.clientY, hit, id: ev.pointerId };
  if (hit?.edge) {   // Seitenrand gegriffen: blättern statt drehen
    controls.enabled = false;
    const l = local(ev);
    drag = { hit, forward: hit.forward, x0: l.x, y0: l.y, moved: false, id: ev.pointerId };
    hit.sheet.lead = hit.lead;
    canvas.setPointerCapture(ev.pointerId);
  }
}, { capture: true });
canvas.addEventListener('pointermove', (ev) => {
  if (!drag || ev.pointerId !== drag.id) {
    if (!drag && !press && state.sheets.length) { const h = pickSheet(ev); canvas.style.cursor = h ? (h.edge ? 'grab' : 'pointer') : 'default'; }
    return;
  }
  const l = local(ev), dx = l.x - drag.x0;
  if (!drag.moved && Math.abs(dx) < 6 && Math.abs(l.y - drag.y0) < 6) return;
  drag.moved = true;
  canvas.style.cursor = 'grabbing';
  const span = Math.max(260, canvas.clientWidth * 0.32);
  const s = drag.hit.sheet;
  s.override = drag.forward ? THREE.MathUtils.clamp((-dx / span) * Math.PI, 0, Math.PI) : THREE.MathUtils.clamp(Math.PI + (-dx / span) * Math.PI, 0, Math.PI);
});
function release(ev) {
  if (drag && (!ev || ev.pointerId === drag.id)) {
    const s = drag.hit.sheet, idx = drag.hit.index;
    if (!drag.moved) { drag.forward ? next() : prev(); goHome(); }
    else {
      const a = s.override ?? s.angle;
      const complete = drag.forward ? a > Math.PI * 0.35 : a < Math.PI * 0.65;
      s.override = null;
      if (complete) goTo(drag.forward ? idx + 1 : idx, drag.hit.lead);
    }
    s.override = null;
    drag = null;
    controls.enabled = !isRot();
    canvas.style.cursor = 'grab';
  } else if (press && ev && ev.pointerId === press.id && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < 6) {
    if (press.hit) press.hit.forward ? next() : prev();   // Klick: blättern …
    goHome();                                            // … und zurück in die Standardansicht
    goLandscape();                                       // Handy hochkant: ins Querformat drehen
  } else if (press && ev && ev.pointerId === press.id && ev.pointerType !== 'mouse' && state.manifest?.nav === 'scroll') {   // Wischen (Handy): blättern
    const l0 = local({ clientX: press.x, clientY: press.y }), l1 = local(ev), dx = l1.x - l0.x, dy = l1.y - l0.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) > 40) { (Math.abs(dx) > Math.abs(dy) ? dx < 0 : dy < 0) ? next() : prev(); goHome(); }
  }
  press = null;
}
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', () => { if (drag) { drag.hit.sheet.override = null; drag = null; controls.enabled = !isRot(); } press = null; });
canvas.addEventListener('lostpointercapture', (ev) => { if (drag && ev.pointerId === drag.id) release(); });

// ── Seitenbilder laden ───────────────────────────────────────────
// Vorschau (manifest.thumbs, pages/thumbs.jpg: alle Seiten klein in einem Bild): steht sofort auf jeder Seite, bis das volle Bild da ist
function thumbFor(p) {
  const T = state.thumbTex;
  if (!T || !p) return null;
  let t = state.thumbs.get(p);
  if (t) return t;
  const [c, r, tw, th] = state.manifest.thumbs, W = c * tw, H = r * th, k = p - 1, cx = k % c, cy = Math.floor(k / c);
  t = T.clone();
  t.repeat.set((tw - 1) / W, (th - 1) / H);
  t.offset.set((cx * tw + 0.5) / W, 1 - ((cy + 1) * th - 0.5) / H);
  state.thumbs.set(p, t);
  return t;
}
function assignTexture(sheet, face, tex) {
  const mat = face === 'front' ? sheet.front : sheet.back;
  const p = face === 'front' ? sheet.frontPage : sheet.backPage;
  const pr = mat.userData.prints;
  if (pr && pr !== EDGE_PRINTS) {   // Flächen der abgebildeten Werke dieser Seite
    const rects = tex ? state.manifest?.prints?.[String(face === 'front' ? sheet.frontPage : sheet.backPage)] ?? [] : [];
    pr.count.value = Math.min(MAX_PRINTS, rects.length);
    const pl = state.manifest?.plate, pg = face === 'front' ? sheet.frontPage : sheet.backPage;   // ungerade Seiten liegen rechts
    pr.plate.value = pl === 'none' || (pl === 'right' && pg % 2 === 0) ? 0 : 1;
    rects.slice(0, MAX_PRINTS).forEach((r, k) => { pr.rects.value[k].set(r[0], r[1], r[2], r[3]); pr.radii.value[k] = r[4] ?? 0; });
  }
  const outer = sheet.isCover && face === sheet.outerFace;
  const map = tex || thumbFor(p);
  if (mat.map === map) return;
  mat.map = map;
  const jk = state.manifest?.jacket;   // Schutzumschlag: ungeladen in der Umschlagfarbe statt Anthrazit, die helle Fläche kaum gedämpft
  mat.color.set(map ? (outer && face === 'front' ? (jk ? 0xf6f6f6 : 0xe4e4e4) : 0xffffff) : outer ? (jk ? state.manifest.jacketColor : (state.manifest?.coverColor ?? COVER)) : PAPER);   // Schrift leicht gedämpft, damit Licht und Schatten der Prägung sichtbar bleiben
  if (outer && map && state.manifest?.jacket) {   // Schutzumschlag außen: mattes Papier mit Fasern (Rückseite mit Falz), kaum Glanzkante
    const back = sheet.outerFace === 'back' && state.backNormal;
    mat.normalMap = back || paperNormal; mat.normalScale.set(back ? 1 : 0.7, back ? 1 : 0.7); mat.roughness = 0.95; mat.clearcoat = 0;
    if ('specularIntensity' in mat) mat.specularIntensity = COVER_PAPER.spec;
  }
  if (outer && sheet.outerFace === 'front' && tex && state.finish) applyFinish(mat);   // Deckel vorn: Schrift geprägt
  mat.needsUpdate = true;
}
function applyFinish(mat) {
  const f = state.finish;
  mat.normalMap = f.normal; mat.normalScale.set(1, 1);
  mat.displacementMap = f.displacement; mat.displacementScale = f.scale; mat.displacementBias = f.bias;
  mat.aoMap = f.aoMap; mat.aoMapIntensity = 1;
  mat.roughness = 1; mat.roughnessMap = f.rough;
  if (state.manifest?.finish === 'foil') { mat.clearcoat = 0; mat.clearcoatMap = null; mat.clearcoatNormalMap = null; }   // Folie auf Naturpapier: kein Lack
  else { mat.clearcoat = 1; mat.clearcoatMap = f.rough; mat.clearcoatRoughness = 0.16; mat.clearcoatNormalMap = f.normal; }
  mat.metalness = 1; mat.metalnessMap = f.rough;   // B-Kanal: nur die Folie, sonst 0
  mat.needsUpdate = true;
}
function refreshMaps() {
  for (const s of state.sheets) {
    for (const face of ['front', 'back']) {
      const p = face === 'front' ? s.frontPage : s.backPage;
      assignTexture(s, face, p ? state.textures.get(p) : null);
    }
  }
}
function wantedPages(win) {
  const { sheets, cur } = state;
  const out = [];
  for (let i = 0; i < sheets.length; i++) {
    const dist = i >= cur ? i - cur : cur - 1 - i;
    if (dist > win) continue;
    for (const p of [sheets[i].frontPage, sheets[i].backPage]) if (p) out.push({ p, dist });
  }
  out.push({ p: 1, dist: 0 }, { p: state.numPages, dist: 0 });   // Deckel vorn und hinten bleiben immer geladen
  if ((state.manifest?.squaresMm ?? 0) > 1) out.push({ p: 2, dist: 1 }, { p: state.numPages - 1, dist: 1 });   // breite Kante: die Deckel innen sieht man auch am geschlossenen Buch
  out.sort((a, b) => a.dist - b.dist);
  return out;
}
function scheduleLoad() {
  if (!state.manifest) return;
  const keep = new Set(wantedPages(KEEP_WINDOW).map((x) => x.p));
  for (const [p, t] of state.textures) if (!keep.has(p)) { t.dispose(); state.textures.delete(p); }
  refreshMaps();
  const coverFirst = !state.textures.has(1);   // zuerst nur der Deckel: das Buch steht sofort, der Rest lädt danach
  for (const { p } of wantedPages(RENDER_WINDOW)) {
    if (state.textures.has(p) || state.loading.has(p) || (coverFirst && p !== 1)) continue;
    state.loading.add(p);
    loadTex(pagePath(p), (t) => {
      state.loading.delete(p);
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
      state.textures.set(p, t);
      refreshMaps();
      if (p === 1) {
        scheduleLoad();
        if (!state.finish && !state.finishPending && state.manifest.finish !== 'none') { state.finishPending = true; setTimeout(async () => {   // Prägung erst nach dem ersten Bild rechnen (auf dem Handy dauert das)
          state.finish = coverFinish(t.image, state.manifest.finish || 'wordmark', { mask: await finishMask('front'), blind: await finishMask('blind') });
          if (state.sheets[0]?.front.map === t) applyFinish(state.sheets[0].front);
        }, 150); }
      }
      if (!state.loading.size) setStatus('');
    }, () => { state.loading.delete(p); setStatus('Einige Seiten fehlen.'); });
  }
}

// ── Handy hochkant → Querformat ──────────────────────────────────
// Erstes Antippen auf einem Handy im Hochformat: Vollbild und Querformat-Sperre (Android); wo das nicht geht (iPhone), dreht der
// Container #app die ganze Ansicht um 90° (index.html, html.rot): man hält das Handy quer und hat das offene Buch vor sich.
// Im gedrehten Modus keine freie Kamera (die Gesten lägen quer); Antippen blättert, am Rand ziehen blättert von Hand.
const coarse = matchMedia('(pointer: coarse)').matches;
const EMBEDDED = (() => { try { return window.self !== window.top; } catch { return true; } })();   // in einem iframe
const QS = new URLSearchParams(location.search);
const POSTER = QS.get('poster');
state.hold = QS.get('hold') === '1';   // ?hold=1: Zeit angehalten, nur step() bewegt (Reels, goldene Bilder: tools/golden.mjs)   // Vorschaubild rendern: ?poster=l (2880 × 1200) oder p (1080 × 2340), POST an /save/
let rotWanted = false;
const isRot = () => document.documentElement.classList.contains('rot');
function applyRot() {
  const on = rotWanted && innerHeight > innerWidth;
  document.documentElement.classList.toggle('rot', on);
  document.documentElement.style.setProperty('--app-w', `${innerHeight}px`);
  document.documentElement.style.setProperty('--app-h', `${innerWidth}px`);
  if (!drag) controls.enabled = !on;
}
function goLandscape() {
  if (!coarse || EMBEDDED || rotWanted || innerHeight <= innerWidth) return;   // eingebettet nie drehen   // nur einmal, nur hochkant
  rotWanted = true;
  resize();    // sofort drehen; klappt Vollbild mit Querformat-Sperre (Android), meldet resize das Querformat und die Drehung entfällt wieder
  goHome();
  const fs = document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
  fs?.then?.(() => screen.orientation?.lock?.('landscape')).catch(() => {});
}

// ── Start ────────────────────────────────────────────────────────
function resize() {
  applyRot();
  const w = stage.clientWidth, h = stage.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  controls.maxDistance = Math.max(10, fitDistance(1, VIEW_FOV) * 1.3, fitDistance(1, READ_FOV, true) * 1.1);   // Handy hochkant: das offene Buch passt ganz ins Bild, und man kann weiter herauszoomen
  renderer.setSize(w, h);
}
window.addEventListener('resize', resize);
resize();
homePose(home); camera.position.copy(home.pos); controls.target.copy(home.target); controls.update();
animate();
configOnce().then((m) => {
  if (m.error) throw m.error;
  state.manifest = m;
  if (m.title) document.title = m.title;
  buildBook(m);
  if (m.nav === 'scroll') { controls.enableZoom = false; if (coarse) controls.enableRotate = false; }
  if (EMBEDDED) { canvas.style.touchAction = 'pan-y'; controls.enableZoom = false; }   // senkrecht wischen scrollt die Website, quer blättert
  const bg = (QS.get('bg') || '').replace(/[^0-9a-f]/gi, '');   // ?bg=rrggbb (Embed-Generator) vor manifest.floor
  const floorC = bg.length === 6 ? '#' + bg : m.floor;
  if (floorC) { renderer.setClearColor(floorC); floor.material.color.set(floorC); }   // Tisch/Hintergrund
  const start = parseInt(QS.get('page') ?? '', 10);   // ?page=N: aufgeschlagen bei Seite N (Doppelseite, in der sie liegt)
  if (start > 1 && !POSTER) { goTo(Math.min(state.sheets.length, Math.floor(start / 2))); step(600); poster?.classList.add('gone'); }
  if (bg.length === 6 && !POSTER) poster?.classList.add('gone');   // das Vorschaubild hat den Standardgrund
  state.introWanted = (QS.get('intro') ?? (m.intro ? '1' : '0')) === '1' && !POSTER && !(start > 1) && !matchMedia('(prefers-reduced-motion: reduce)').matches;   // Rad und Wischen blättern; Zoom über die Knöpfe
  if (POSTER) capturePoster();
  setStatus('');
}).catch((err) => setStatus(`Das Buch fehlt (${err.message}).`));

// Prüfen und Feinstellen: window.book3d.pixel(x, y) liest eine Farbe aus dem gerenderten Bild (CSS-Pixel im Canvas)
const pixel = (x, y) => {
  renderer.render(scene, camera);
  const gl = renderer.getContext(), p = new Uint8Array(4), dpr = renderer.getPixelRatio();
  gl.readPixels(Math.round(x * dpr), gl.drawingBufferHeight - Math.round(y * dpr), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
  return [...p.slice(0, 3)];
};
const step = (frames = 60, dt = 1 / 60) => { for (let i = 0; i < frames; i++) update(dt); renderer.render(scene, camera); };   // Animation vorspulen (Tests, versteckter Tab)
const hold = (on = true) => { state.hold = !!on; };
// Schnittstelle für Reels, Fotos und Tests (tools/book3d-reel, tools/golden.mjs): hold(true) hält die Zeit an, step(n, dt) rechnet weiter und rendert,
// ready() / await whenReady(): Deckel mit Prägung, Rücken, Schnittfarben und Vorschauen sind da und keine Seite lädt mehr
window.book3d = { goTo, next, prev, goHome, state, camera, controls, pixel, step, scene, renderer, key, hold, ready, whenReady, intro: startIntro };
