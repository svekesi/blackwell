#!/usr/bin/env node
// Goldene Bilder für den Player: rendert feste Zustände eines Buchs (zu, Seite 1, Mitte, mitten im Umblättern, Rückseite, schräg im
// Streiflicht, Rücken) headless in Chrome (GPU, über das DevTools-Protokoll, ohne Eingriff in den Player) und vergleicht sie mit einer Referenz.
// Ein Umbau des Viewers darf bestehende Bücher nicht verändern: erst die Referenz vom alten Stand, dann der Vergleich.
//
//   node tools/golden.mjs --root books/beispiel/out/player --out golden/beispiel                    Referenz rendern
//   node tools/golden.mjs --root books/beispiel/out/player --out /tmp/neu --base golden/beispiel   rendern und vergleichen (Exit 1 bei Abweichung)
//   Optionen: --size 1600x1000, --frames closed,open-1,…, --query "edition=b", --chrome <Pfad>, --mean 0.3 --p999 6 (Schwellen, 0…255)
//
// Chrome Canary aktualisiert sich selbst und kann Pixel verschieben: meta.json hält die Version fest; weicht sie ab, warnt der Vergleich,
// dann die Referenz mit dem alten Commit neu rendern (git stash / worktree) und erneut vergleichen.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : acc), []));
if (!args.root || !args.out || process.argv.slice(2).some((a) => a.startsWith('--') && a.includes('='))) { console.error('Aufruf: node tools/golden.mjs --root DIR [--path /] --out DIR [--base DIR]  (Werte mit Leerzeichen, nicht mit =)'); process.exit(2); }
const ROOT = path.resolve(args.root), OUT = path.resolve(args.out), BASE = args.base ? path.resolve(args.base) : null;
if (BASE && (OUT === BASE || OUT.startsWith(BASE + path.sep))) { console.error('--out darf nicht die Referenz sein (sie würde vor dem Vergleich überschrieben)'); process.exit(2); }
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [W, H] = String(args.size ?? '1600x1000').split('x').map(Number);
const PATH = args.path ?? '/';
const QUERY = ['hold=1', 'autoplay=0', 'intro=0', ...(args.query ? [args.query] : [])].join('&');
const LIMIT = { mean: Number(args.mean ?? 0.3), p999: Number(args.p999 ?? 6) };
const CHROME = args.chrome ?? ['/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((c) => fs.existsSync(c));

// Zustände: cur = Aufschlag (0 zu, 'mid' Mitte, 'end' Rückseite), turn = so viele Blätter weiter und nur turnFrames Schritte (mitten in der Bewegung),
// cam = feste Kamera relativ zur Buchmitte (sonst die Standardansicht)
// Reihenfolge zählt (der Zustand läuft weiter): reclosed klappt das Buch vom Ende her wieder zu (Sprung über alle Blätter)
const FRAMES = {
  closed: { cur: 0 },
  raking: { cur: 0, cam: { pos: [1.5, 1.05, 1.9], tgt: [0, 0, 0], fov: 30 } },
  spine: { cur: 0, cam: { pos: [-2.0, 0.75, 1.1], tgt: [-0.35, 0, 0], fov: 30 } },
  'open-1': { cur: 1 },
  middle: { cur: 'mid' },
  turning: { cur: 'mid', turn: 1, turnFrames: 16 },
  back: { cur: 'end' },
  reclosed: { cur: 0 },
};
const names = args.frames ? String(args.frames).split(',') : Object.keys(FRAMES);

// ── statischer Server: das Buch unter ROOT, die Referenz unter /__base/ ──
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  const dir = p.startsWith('/__base/') && BASE ? BASE : ROOT;
  if (dir === BASE) p = p.slice('/__base'.length);
  let f = path.join(dir, p);
  const rel = path.relative(dir, f);
  if (rel.startsWith('..') || path.isAbsolute(rel)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
  });
});
server.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const HTTP = `http://127.0.0.1:${server.address().port}`;

// ── Chrome mit DevTools-Protokoll ──
const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-'));
const chrome = spawn(CHROME, ['--headless=new', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${UD}`, '--remote-debugging-port=0', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
const cleanup = () => { try { chrome.kill(); } catch {} server.close(); try { fs.rmSync(UD, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {} };   // Chrome schreibt beim Beenden noch ins Profil
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130));
let done = false;
chrome.on('exit', () => { if (!done) { console.error('Chrome hat sich beendet'); process.exit(1); } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = 0;
for (let i = 0; i < 200 && !port; i++) { await sleep(100); try { port = parseInt(fs.readFileSync(path.join(UD, 'DevToolsActivePort'), 'utf8').split('\n')[0], 10); } catch {} }
if (!port) throw new Error('Chrome startet nicht (DevToolsActivePort fehlt)');
const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser;
const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.j(new Error(m.error.message)) : p.r(m.result); } };
ws.onclose = () => { if (!done) { console.error('Verbindung zu Chrome verloren'); process.exit(1); } };
const send = (method, params = {}) => new Promise((r, j) => {
  const id = ++seq, t = setTimeout(() => { pending.delete(id); j(new Error(`${method}: keine Antwort nach 180 s`)); }, 180000);
  pending.set(id, { r: (v) => { clearTimeout(t); r(v); }, j: (e) => { clearTimeout(t); j(e); } }); ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (fn, arg) => {
  const res = await send('Runtime.evaluate', { expression: `(${fn.toString()})(${JSON.stringify(arg)})`, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  return res.result.value;
};
await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: `${HTTP}${PATH}?${QUERY}` });

// ── im Browser: Buch abwarten, Zeit anhalten, Zustände rendern ──
async function setup(o) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 600 && !(window.book3d && window.book3d.state.sheets.length); i++) await sleep(50);
  const B = window.book3d;
  if (!B?.state.sheets.length) throw new Error('Buch lädt nicht: ' + document.getElementById('status')?.textContent);
  window.__hold = true; B.hold?.(true);   // ältere app.js kennen hold nicht: dann läuft die Animation weiter, jedes Bild wird aber in einem Zug gestellt und gerendert
  if (B.state.manifest) B.state.manifest.autoplay = false;
  B.state.auto = true; if (B.controls) B.controls.enabled = false;
  window.__goldenFov = B.camera.fov;
  B.renderer.setPixelRatio(1); B.renderer.setSize(o.W, o.H, false); B.camera.aspect = o.W / o.H; B.camera.updateProjectionMatrix();
  window.__golden = {
    async settle() {
      const ok = () => (B.ready ? B.ready() : !B.state.loading.size && (B.state.manifest?.finish === 'none' || !!B.state.finish));
      for (let i = 0; i < 600 && !ok(); i++) await sleep(50);
      await sleep(1200);   // Rückenfolie, Schnittfarben, Vorschauen (ältere app.js ohne ready())
      for (let i = 0; i < 600 && B.state.loading.size; i++) await sleep(50);
      return ok();
    },
  };
  return { sheets: B.state.sheets.length, pages: B.state.numPages, hasReady: !!B.ready, hasHold: !!B.hold };
}
async function shot(f) {
  const B = window.book3d, n = B.state.sheets.length;
  const cur = f.cur === 'mid' ? Math.round(n / 2) : f.cur === 'end' ? n : f.cur;
  B.state.auto = true; B.camera.fov = window.__goldenFov; B.camera.updateProjectionMatrix();
  B.goTo(cur); B.step(600, 1 / 60);
  const ready = await window.__golden.settle();
  B.step(600, 1 / 60);   // in einem Zug bis zum Bild: nichts dazwischen
  if (f.turn) { B.goTo(cur + f.turn); B.step(f.turnFrames, 1 / 60); }
  if (f.cam) {
    const c = B.state.center, cam = B.camera, t = B.controls.target, k = f.cam;
    const place = () => { cam.position.set(k.pos[0] + c, k.pos[1], k.pos[2]); t.set(k.tgt[0] + c, k.tgt[1], k.tgt[2]); cam.fov = k.fov; cam.updateProjectionMatrix(); cam.lookAt(t); };
    B.state.auto = false; place(); B.step(1, 1 / 600); place();
  }
  B.renderer.render(B.scene, B.camera);
  return { url: B.renderer.domElement.toDataURL('image/png'), ready };
}
async function compare(o) {   // mittlere Abweichung (0…255, Mittel über RGB) und 99,9-Perzentil der größten Kanalabweichung, dazu eine Wärmekarte
  const load = (src) => new Promise((r, j) => { const im = new Image(); im.onload = () => r(im); im.onerror = () => j(new Error('fehlt: ' + src)); im.src = src; });
  let a, b;
  try { [a, b] = await Promise.all([load(o.now), load(o.base)]); } catch (e) { return { error: e.message }; }
  if (a.width !== b.width || a.height !== b.height) return { error: `Größe ${a.width}×${a.height} statt ${b.width}×${b.height}` };
  const w = a.width, h = a.height, c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(a, 0, 0); const da = x.getImageData(0, 0, w, h).data;
  x.clearRect(0, 0, w, h); x.drawImage(b, 0, 0); const db = x.getImageData(0, 0, w, h).data;
  const hist = new Float64Array(256), heat = new ImageData(w, h); let sum = 0, max = 0;
  for (let i = 0; i < w * h; i++) {
    const k = i * 4, dr = Math.abs(da[k] - db[k]), dg = Math.abs(da[k + 1] - db[k + 1]), dbb = Math.abs(da[k + 2] - db[k + 2]), d = Math.max(dr, dg, dbb);
    sum += (dr + dg + dbb) / 3; hist[d]++; if (d > max) max = d;
    const g = (da[k] + da[k + 1] + da[k + 2]) / 12;
    heat.data[k] = Math.min(255, g + d * 24); heat.data[k + 1] = g; heat.data[k + 2] = g; heat.data[k + 3] = 255;
  }
  let acc = 0, p999 = 0; for (let d = 255; d >= 0; d--) { acc += hist[d]; if (acc > w * h * 0.001) { p999 = d; break; } }
  x.putImageData(heat, 0, 0);
  const blob = await c.convertToBlob({ type: 'image/png' });
  const heatUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  return { mean: sum / (w * h), p999, max, heat: heatUrl };
}

const info = await evaluate(setup, { W, H });
if (args.probe) {   // Messung statt Bildern: --probe "<async Funktionskörper mit B = window.book3d>", Ergebnis als JSON
  const body = String(args.probe);
  const r = await send('Runtime.evaluate', { expression: `(async () => { const B = window.book3d; ${body} })()`, awaitPromise: true, returnByValue: true });
  const v = r.exceptionDetails ? { error: r.exceptionDetails.exception?.description } : r.result.value;
  if (typeof v === 'string' && v.startsWith('data:image/')) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, 'probe.png'), Buffer.from(v.split(',')[1], 'base64')); fs.writeSync(1, `${path.join(OUT, 'probe.png')}\n`); }   // Bild aus der Messung
  else fs.writeSync(1, JSON.stringify(v, null, 1) + '\n');   // synchron: process.exit schneidet gepufferte Ausgabe ab
  done = true; ws.close(); process.exit(r.exceptionDetails ? 1 : 0);
}
fs.mkdirSync(OUT, { recursive: true });
const save = (name, url) => fs.writeFileSync(path.join(OUT, name), Buffer.from(url.split(',')[1], 'base64'));
let commit = ''; try { commit = execSync('git rev-parse --short HEAD', { cwd: REPO }).toString().trim(); } catch {}
const md5 = (f) => { try { return createHash('md5').update(fs.readFileSync(f)).digest('hex').slice(0, 10); } catch { return null; } };
const appjs = md5(path.join(ROOT, PATH, 'app.js')), srcjs = md5(path.join(REPO, 'player/app.js'));
if (appjs && srcjs && appjs !== srcjs) console.warn(`  Hinweis: ${path.join(PATH, 'app.js')} ist nicht player/app.js (${appjs} / ${srcjs}) – für den aktuellen Stand das Buch neu bauen`);
const meta = { chrome: version, url: `${PATH}?${QUERY}`, root: ROOT, size: [W, H], frames: names, commit, appjs, ...info };
let fail = 0;
const baseMeta = BASE && fs.existsSync(path.join(BASE, 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(BASE, 'meta.json'), 'utf8')) : null;
if (BASE && baseMeta && baseMeta.chrome !== version) console.warn(`  Achtung: Referenz mit ${baseMeta.chrome}, jetzt ${version} – bei Abweichung die Referenz vom alten Commit neu rendern`);
if (BASE && baseMeta) console.log(`  Referenz: app.js ${baseMeta.appjs ?? '?'} (${baseMeta.commit ?? '?'}), jetzt ${appjs}`);
if (BASE && baseMeta && (baseMeta.sheets !== info.sheets || baseMeta.pages !== info.pages)) { console.error(`  Buch anders: ${info.pages} Seiten / ${info.sheets} Blätter, Referenz ${baseMeta.pages} / ${baseMeta.sheets}`); fail++; }
console.log(`${PATH} · ${info.pages} Seiten · ${W}×${H} · ${version}${info.hasReady ? '' : ' · ohne ready()'}`);
for (const name of names) {
  const f = FRAMES[name]; if (!f) { console.error(`  unbekannter Zustand ${name}`); fail++; continue; }
  const { url, ready } = await evaluate(shot, f);
  save(`${name}.png`, url);
  if (!ready) fail++;
  if (!BASE) { console.log(`  ${name.padEnd(8)} gespeichert${ready ? '' : ' ✗ nicht ready (Deckel, Rücken, Schnitt oder Seiten fehlen)'}`); continue; }
  const r = await evaluate(compare, { now: url, base: `${HTTP}/__base/${name}.png` });
  if (r.error) { console.log(`  ${name.padEnd(8)} ✗ ${r.error}`); fail++; continue; }
  const ok = r.mean < LIMIT.mean && r.p999 < LIMIT.p999;
  if (!ok) { fail++; save(`${name}-diff.png`, r.heat); }
  console.log(`  ${name.padEnd(8)} ${ok ? '✓' : '✗'} Mittel ${r.mean.toFixed(3)}, 99,9 % ${r.p999}, max ${r.max}${ok ? '' : ` → ${name}-diff.png`}${ready ? '' : ' (nicht ready!)'}`);
}
fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 2));
done = true; ws.close();
process.exit(fail ? 1 : 0);
