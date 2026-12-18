#!/usr/bin/env node
// pro/ pipeline Step 5.6: strip invisible Unicode (zero-width, bidi, tag chars, variation selectors, soft
// hyphens, BOM; the pinned tool also drops other format/Cf, private-use and noncharacter code points) from
// the .tex. Engine: the pinned watermarks-remover Layer A script (deterministic, stdlib-only Python); if it
// is not installed, a warning and the in-repo clean-markers.mjs clean (exactly the set verify 0d audits).
// A file is replaced (atomically) only when the cleaned text differs, and keeps its mode and mtime: the
// removed characters are invisible, so this is not a content edit and must not make humanizer_report.json
// look stale to check-humanized.mjs.
// Usage: node strip-watermarks.mjs <file.tex>... | --selftest     exit 0 ok, 1 a file could not be cleaned.
// Env: JOBHUNTER_WATERMARKS_DIR (default ~/.local/share/jobhunter/watermarks-remover, shared with tools/update.sh).
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';

const HERE = fileURLToPath(import.meta.url);
const DIR = process.env.JOBHUNTER_WATERMARKS_DIR || join(homedir(), '.local', 'share', 'jobhunter', 'watermarks-remover');
const SCRIPT = join(DIR, 'skills', 'clean-user-facing-text', 'scripts', 'clean_text.py');
const BUILTIN = join(dirname(HERE), 'clean-markers.mjs');
// --no-normalize-spaces: U+00A0/U+202F are real non-breaking typography in LaTeX source, keep them.
// --strip-bidi / --strip-emoji-glue: the letters are LTR EN/FR/DE with no emoji, so a bidi mark or a joiner
// is never legitimate here, and clean-markers.mjs audit (verify Step 0d) fails on every one of them.
const FLAGS = ['--no-normalize-spaces', '--strip-bidi', '--strip-emoji-glue'];

// Each engine returns the cleaned bytes of a temp copy (or null after printing why); the original is untouched.
function viaTool(tex, T) {
  const out = join(T, 'out.tex');
  const r = spawnSync('python3', ['-I', '-B', SCRIPT, ...FLAGS, '-o', out, tex], { encoding: 'utf8' });
  if (r.status !== 0) { console.error(`${tex}: clean_text.py failed (exit ${r.status}): ${(r.stderr || r.error?.message || '').trim()}`); return null; }
  return readFileSync(out);
}
function viaBuiltin(tex, T) {
  const copy = join(T, 'copy.tex'); copyFileSync(tex, copy); chmodSync(copy, 0o600);   // clean-markers clean rewrites in place
  const r = spawnSync('node', [BUILTIN, 'clean', copy], { encoding: 'utf8' });
  if (r.status !== 0) { console.error(`${tex}: clean-markers.mjs clean failed (exit ${r.status}): ${(r.stdout + r.stderr).trim()}`); return null; }
  return readFileSync(copy);
}

// Same-directory temp file with the original mode and times, renamed over the original.
function replace(tex, after) {
  try { accessSync(tex, constants.W_OK); } catch { console.error(`${tex}: not writable (read-only?); left unchanged`); return false; }
  const st = statSync(tex, { bigint: true });
  const tmp = join(dirname(tex), `.${basename(tex)}.${process.pid}.wm.tmp`);
  try {
    writeFileSync(tmp, after, { flag: 'wx' });
    chmodSync(tmp, Number(st.mode) & 0o7777);
    if (spawnSync('touch', ['-r', tex, tmp]).status !== 0) throw new Error('touch -r failed');
    renameSyncWithRetry(tmp, tex);
  } catch (e) {
    rmSync(tmp, { force: true });
    console.error(`${tex}: could not replace (${e.code || e.message}); left unchanged`);
    return false;
  }
  if (statSync(tex, { bigint: true }).mtimeNs !== st.mtimeNs) {
    console.error(`${tex}: cleaned but its mtime could not be restored; humanizer_report.json is now stale, re-run humanize (Step 5)`);
    return false;
  }
  return true;
}

function main(files) {
  if (!files.length) { console.error('Usage: node strip-watermarks.mjs <file.tex>... | --selftest'); return 1; }
  let engine = viaTool;
  if (!existsSync(SCRIPT)) {
    console.error(`WARNING: watermarks-remover not installed (no ${SCRIPT}); using the built-in cleaner (clean-markers.mjs clean).\nInstall it from the repo root: bash tools/update.sh watermarks`);
    engine = viaBuiltin;
  }
  const T = mkdtempSync(join(tmpdir(), 'strip-wm-'));
  try {
    let ok = true;
    for (const tex of files) {
      const after = engine(tex, T);
      if (!after) { ok = false; continue; }
      if (readFileSync(tex).equals(after)) { console.log(`${tex}: no hidden characters`); continue; }
      if (replace(tex, after)) console.log(`${tex}: stripped hidden characters`); else ok = false;
    }
    return ok ? 0 : 1;
  } finally { rmSync(T, { recursive: true, force: true }); }
}

function selftest() {
  let bad = 0;
  const ok = (c, n) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); if (!c) bad++; };
  const T = mkdtempSync(join(tmpdir(), 'strip-wm-test-'));
  const self = (args, env = {}) => spawnSync('node', [HERE, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  const audit = (f) => spawnSync('node', [BUILTIN, 'audit', f], { encoding: 'utf8' }).status;
  const ns = (f) => statSync(f, { bigint: true }).mtimeNs;
  const c = (cp) => String.fromCodePoint(cp);   // keeps this source file free of hidden characters
  // synthetic letter: French non-breaking space + tilde + accents must survive untouched
  const good = `\\item Synthetic bullet about widgets, 12~units.\n\\CLParagraph{Exemple${c(0xa0)}: une phrase ${c(0xab)} test ${c(0xbb)} ${c(0xe9)}${c(0xe0)}${c(0xfc)}.}\n`;
  const dirty = good.replace('bullet', `bul${c(0x200b)}let`).replace('widgets', `wid${c(0x2060)}gets${c(0x200e)}`)
    .replace('Exemple', `Ex${c(0xfeff)}emple`).replace('phrase', `phr${c(0xe0041)}ase`);
  const engines = [['built-in', { JOBHUNTER_WATERMARKS_DIR: join(T, 'empty') }]];
  if (existsSync(SCRIPT)) engines.push(['pinned tool', {}]);
  else console.log(`SKIP  pinned-tool cases: not installed at ${DIR} (bash tools/update.sh watermarks)`);
  try {
    for (const [name, env] of engines) {
      const a = join(T, `${name}-clean.tex`); writeFileSync(a, good); const a0 = ns(a);
      const ra = self([a], env);
      ok(ra.status === 0 && readFileSync(a, 'utf8') === good && ns(a) === a0, `${name}: clean file: bytes and mtime unchanged`);
      if (name === 'built-in') ok(/WARNING: .*built-in cleaner/.test(ra.stderr) && ra.stderr.includes('bash tools/update.sh watermarks'), 'built-in: warning names the fallback and the install command');
      const b = join(T, `${name}-dirty.tex`); writeFileSync(b, dirty, { mode: 0o640 }); const b0 = ns(b);
      ok(audit(b) === 1, `${name}: clean-markers audit fails before`);
      ok(self([b], env).status === 0 && readFileSync(b, 'utf8') === good, `${name}: injected chars removed, nothing else changed`);
      ok(ns(b) === b0 && (statSync(b).mode & 0o777) === 0o640, `${name}: mtime and mode preserved after a rewrite`);
      ok(audit(b) === 0, `${name}: clean-markers audit passes after`);
      const r = join(T, `${name}-ro.tex`); writeFileSync(r, dirty); chmodSync(r, 0o444);
      const rr = self([r], env);
      ok(rr.status === 1 && rr.stderr.trim().split('\n').pop().endsWith('not writable (read-only?); left unchanged')
        && readFileSync(r, 'utf8') === dirty, `${name}: read-only file: exit 1, one-line error, original intact`);
    }
  } finally { rmSync(T, { recursive: true, force: true }); }
  return bad ? 1 : 0;
}

process.exit(process.argv[2] === '--selftest' ? selftest() : main(process.argv.slice(2)));
