// Suit les émulateurs qui apparaissent : une fois par jour, un robot de GitHub relit deux listes publiques, tenues à jour par leurs auteurs, et en tire
// « emulateurs.json ». MaetS relit ce fichier chaque jour : un émulateur sorti après lui y est reconnu sans mise à jour.
//   ES-DE     (licence MIT)  https://gitlab.com/es-de/emulationstation-de   les émulateurs, leurs consoles, et comment leur désigner un jeu
//   Playnite  (licence MIT)  https://github.com/JosefNemec/Playnite         comment les ouvrir en plein écran
//   node suivre.mjs [dossier où trouver ces listes, au lieu de les télécharger]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OUT = path.join(import.meta.dirname, 'emulateurs.json'), FEW = 60;
const given = process.argv[2];

// ---- Lire ----

async function read(system, file) {
  if (given) return fs.readFileSync(path.join(given, `${system}-${file}`), 'utf8');
  const r = await fetch(`https://gitlab.com/es-de/emulationstation-de/-/raw/master/resources/systems/${system}/${file}`, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`ES-DE répond ${r.status} pour ${file}`);
  return r.text();
}
const plain = (t) => t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
const every = (text, tag) => [...text.matchAll(new RegExp(`<${tag}(?:\\s([^>]*))?>([\\s\\S]*?)</${tag}>`, 'g'))].map(([, about = '', inside]) => ({ label: plain(/(?:name|label)="([^"]*)"/.exec(about)?.[1] ?? ''), inside }));
const bare = (xml) => xml.replace(/<!--[\s\S]*?-->/g, '');

/** Pour chaque émulateur : ses programmes, et la première commande que chaque console lui donne. */
async function lists(system) {
  const [rules, consoles] = (await Promise.all([read(system, 'es_find_rules.xml'), read(system, 'es_systems.xml')])).map(bare), out = new Map();
  for (const e of every(rules, 'emulator')) out.set(e.label, { files: every(e.inside, 'entry').map((x) => plain(x.inside)), name: '', uses: [] });
  for (const s of every(consoles, 'system')) {
    const id = plain(every(s.inside, 'name')[0]?.inside ?? ''), seen = new Set();
    for (const c of every(s.inside, 'command')) {
      const command = plain(c.inside), key = /%EMULATOR_([^%]+)%/.exec(command)?.[1], e = out.get(key);
      if (!e || seen.has(key)) continue;
      seen.add(key);
      e.name ||= c.label.replace(/\s*[([].*$/, '').trim();
      e.uses.push({ id, command });
    }
  }
  return out;
}
/** Les réglages de lancement de Playnite : à quel programme ils s'appliquent, et ce qu'on lui dit. */
function playnite() {
  let dir = given && path.join(given, 'playnite'), temp;
  if (!given) {
    dir = temp = fs.mkdtempSync(path.join(os.tmpdir(), 'playnite-'));
    const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: ['ignore', 'ignore', 'inherit'] });
    execFileSync('git', ['clone', '-q', '--depth=1', '--filter=blob:none', '--no-checkout', 'https://github.com/JosefNemec/Playnite.git', dir]);
    git('sparse-checkout', 'set', '--no-cone', '/source/Playnite/Emulation/Emulators/');
    git('checkout', '-q');
  }
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => /\.ya?ml$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
  const line = (t, name) => new RegExp(`^\\s*(?:- )?${name}: *(.*)$`, 'm').exec(t)?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  return files.flatMap((f) => f.split(/^ {2}- Name:/m).slice(1)).flatMap((p) => {
    const [exe, args] = [line(p, 'StartupExecutable'), line(p, 'StartupArguments')];
    try { return exe && args ? [{ exe: new RegExp(exe, 'i'), args }] : []; } catch { return []; }
  });
}

// ---- Traduire ----

const words = (t) => t.match(/(?:[^\s"]|"[^"]*")+/g) ?? [];
/** Ce qui demande le plein écran parmi ces mots, et le reste. */
function full(list) {
  const rest = [], own = [];
  for (let i = 0; i < list.length; i++) {
    if (!/^(--?|\/)(full-?screen|fs|start-?full-?screen)(=\w+)?$/i.test(list[i])) rest.push(list[i]);
    else own.push(list[i], ...(/^(1|on|yes|true)$/i.test(list[i + 1] ?? '') ? [list[++i]] : []));
  }
  return [rest, own];
}
const SAFE = /^(%[rsd]|[-/]{0,2}[A-Za-z0-9][A-Za-z0-9_.:=-]*(%[rsd])?)$/;
/** Pour MaetS : « %r » est le jeu, « %s » son nom sans extension, « %d » son dossier. Rien si cette commande demande autre chose. */
function pc(command) {
  const list = words(command.replace(/%EMULATOR_[^%]+%/, '')).filter((w) => !/^%(STARTDIR%=.*|HIDEWINDOW%|ESCAPESPECIALS%|RUNINBACKGROUND%|INJECT%=%BASENAME%[.\w]*)$/.test(w));
  const out = list.map((w) => w.replace(/^"(.*)"$/, '$1').replace('%ROM%', '%r').replace('%BASENAME%', '%s').replace('%GAMEDIR%', '%d'));
  return out.every((w) => SAFE.test(w)) && out.some((w) => /%[rs]$/.test(w)) ? full(out) : null;
}
/** La même chose pour une appli Android, dans les mots de MaetS. */
function android(command) {
  const out = [];
  for (const w of words(command.replace(/%EMULATOR_[^%]+%/, ''))) {
    const [, key, value = ''] = /^%([^%]+)%(?:=(.*))?$/.exec(w) ?? [];
    const text = value.replace(/%ROM(SAF|PROVIDER)%/, '%u').replace('%ROMRAW%', '%r').replace('%GAMEDIRRAW%', '%d').replace('%BASENAME%', '%s');
    if (!key || /[%\s"'+]/.test(text.replace(/%[urds]/g, ''))) return null;
    const [, kind, name] = /^(EXTRA|EXTRABOOL|EXTRAARRAY)_(.+)$/.exec(key) ?? [];
    if (key === 'ACTIVITY_CLEAR_TASK' || key === 'ACTIVITY_CLEAR_TOP') out.includes('clear') || out.push('clear');
    else if (key === 'ACTION') out.unshift({ 'android.intent.action.VIEW': 'view', 'android.intent.action.MAIN': 'main' }[text] ?? text);
    else if (key === 'DATA') out.push(`data=${text}`);
    else if (kind) out.push(`${name}${{ EXTRA: '', EXTRABOOL: '?', EXTRAARRAY: '[]' }[kind]}=${text}`);
    else if (key !== 'MIMETYPE' && key !== 'ACTIVITY_NO_HISTORY') return null;
  }
  return out.some((w) => /%[urs]/.test(w)) ? out.join(' ') : null;
}

// ---- Réunir ----

const letters = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Un même émulateur ouvre parfois chaque console à sa façon. */
function grouped(uses, about) {
  const by = new Map();
  for (const { id, command } of uses) {
    const how = about(command);
    if (how) by.set(JSON.stringify(how), [...(by.get(JSON.stringify(how)) ?? []), id]);
  }
  return [...by].map(([how, ids]) => [JSON.parse(how), [...new Set(ids)].sort().join(' ')]);
}
const [windows, phones] = await Promise.all([lists('windows'), lists('android')]), hints = playnite();
const list = { pc: [], android: [] };
for (const { files, name, uses } of windows.values()) {
  const exes = [...new Set(files.map((f) => f.split(/[\\/|]/).pop()).filter((f) => /\.exe$/i.test(f)))];
  // Playnite sait mieux que ES-DE comment demander le plein écran.
  const hint = hints.filter((h) => exes.some((e) => h.exe.test(e))).map((h) => full(words(h.args.replace(/\{(ImagePath|ImageNameNoExt)\}/g, '_')))[1]).find((o) => o.length);
  for (const [[args, own], systems] of grouped(uses, pc)) {
    const wide = own.length ? own : hint?.every((w) => SAFE.test(w)) ? hint : [];
    if (name && exes.length) list.pc.push({ name, exes: [...new Set(exes.map((e) => letters(e.slice(0, -4))))].join(' '), systems, args: args.join(' '), full: wide.join(' ') });
  }
}
for (const { files, name, uses } of phones.values()) {
  const apps = files.map((f) => f.split('/')).filter((a) => a.length === 2), of = (i) => [...new Set(apps.map((a) => a[i]))].join(' ');
  for (const [how, systems] of grouped(uses, android)) if (name && apps.length) list.android.push({ name, packages: of(0), screens: of(1), systems, how });
}
for (const l of Object.values(list)) l.sort((a, b) => (a.name + a.systems < b.name + b.systems ? -1 : 1));
// Une liste presque vide veut dire que sa source a changé de forme : mieux vaut garder l'ancienne.
if (list.pc.length < FEW || list.android.length < FEW) throw new Error(`Listes illisibles : ${list.pc.length} émulateurs PC, ${list.android.length} Android.`);

const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}, today = new Date().toISOString().slice(0, 10);
const same = JSON.stringify([old.pc, old.android]) === JSON.stringify([list.pc, list.android]);
// GitHub endort un robot après deux mois sans rien de neuf dans son dépôt : une nouvelle date suffit à le garder éveillé.
const due = !same || !old.date || Date.parse(today) - Date.parse(old.date) > 20 * 86400000;
if (due) {
  const rows = (l) => `[\n${l.map((x) => JSON.stringify(x)).join(',\n')}\n]`;
  fs.writeFileSync(OUT, `{"format":1,"date":"${today}","sources":"ES-DE (MIT, gitlab.com/es-de) et Playnite (MIT, github.com/JosefNemec/Playnite)",\n"pc":${rows(list.pc)},\n"android":${rows(list.android)}}\n`);
}
const added = (k) => list[k].filter((x) => !old[k]?.some((o) => o.name === x.name)).map((x) => x.name);
console.log(`${list.pc.length} émulateurs PC, ${list.android.length} Android ; ${!old.pc ? 'première liste' : same ? 'rien de neuf' : `nouveaux : ${[...added('pc'), ...added('android')].join(', ') || 'aucun, mais d’autres réglages'}`}.`);
