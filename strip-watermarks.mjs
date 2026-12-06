#!/usr/bin/env node
// pro/ pipeline Step 5.6: strip invisible-Unicode watermarks (zero-width, bidi, tag chars, variation
// selectors, soft hyphens, BOM) from the .tex with the pinned watermarks-remover Layer A script
// (deterministic, stdlib-only Python). A file is rewritten only when the cleaned text differs, and keeps
// its mtime: the removed characters are invisible, so this is not a content edit and must not make
// humanizer_report.json look stale to check-humanized.mjs.
// Usage: node strip-watermarks.mjs <file.tex>... | --selftest     exit 0 ok, 1 tool missing or failed.
// Env: JOBHUNTER_WATERMARKS_DIR (default ~/.local/share/jobhunter/watermarks-remover, shared with tools/update.sh).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const DIR = process.env.JOBHUNTER_WATERMARKS_DIR || join(homedir(), '.local', 'share', 'jobhunter', 'watermarks-remover');
const SCRIPT = join(DIR, 'skills', 'clean-user-facing-text', 'scripts', 'clean_text.py');
// --no-normalize-spaces: U+00A0/U+202F are real non-breaking typography in LaTeX source, keep them.
// --strip-bidi / --strip-emoji-glue: the letters are LTR EN/FR/DE with no emoji, so a bidi mark or a joiner
// is never legitimate here, and clean-markers.mjs audit (verify Step 0) fails on every one of them.
const FLAGS = ['--no-normalize-spaces', '--strip-bidi', '--strip-emoji-glue'];

function strip(tex, T) {
  const out = join(T, 'out.tex');
  const r = spawnSync('python3', ['-I', '-B', SCRIPT, ...FLAGS, '-o', out, tex], { encoding: 'utf8' });
  if (r.status !== 0) { console.error(`${tex}: clean_text.py failed (exit ${r.status}): ${(r.stderr || r.error?.message || '').trim()}`); return false; }
  const after = readFileSync(out);
  if (readFileSync(tex).equals(after)) { console.log(`${tex}: no hidden characters`); return true; }
  spawnSync('touch', ['-r', tex, out]);            // remember the original times (ns precision)
  writeFileSync(tex, after);                        // same inode and mode
  const t = spawnSync('touch', ['-r', out, tex]);
  if (t.status !== 0) { console.error(`${tex}: could not restore mtime`); return false; }
  console.log(`${tex}: stripped (${r.stderr.trim()})`);
  return true;
}

function main(files) {
  if (!files.length) { console.error('Usage: node strip-watermarks.mjs <file.tex>... | --selftest'); return 1; }
  if (!existsSync(SCRIPT)) {
    console.error(`watermarks-remover not installed (no ${SCRIPT}).\nInstall it from the repo root: bash tools/update.sh watermarks`);
    return 1;
  }
  const T = mkdtempSync(join(tmpdir(), 'strip-wm-'));
  try { let ok = true; for (const f of files) ok = strip(f, T) && ok; return ok ? 0 : 1; }
  finally { rmSync(T, { recursive: true, force: true }); }
}

function selftest() {
  let bad = 0;
  const ok = (c, n) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); if (!c) bad++; };
  const T = mkdtempSync(join(tmpdir(), 'strip-wm-test-'));
  const self = (args, env = {}) => spawnSync('node', [HERE, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  const audit = (f) => spawnSync('node', [join(dirname(HERE), 'clean-markers.mjs'), 'audit', f], { encoding: 'utf8' }).status;
  const ns = (f) => statSync(f, { bigint: true }).mtimeNs;
  // synthetic letter: French non-breaking space + tilde + accents must survive untouched
  const good = '\\item Synthetic bullet about widgets, 12~units.\n\\CLParagraph{Exemple : une phrase « test » éàü.}\n';
  const dirty = good.replace('bullet', 'bul​let').replace('widgets', 'wid⁠gets‎')
    .replace('Exemple', 'Ex﻿emple').replace('phrase', 'phr\u{E0041}ase');
  try {
    const m = self(['x.tex'], { JOBHUNTER_WATERMARKS_DIR: join(T, 'empty') });
    ok(m.status === 1 && m.stderr.includes('bash tools/update.sh watermarks'), 'missing tool: exit 1 with install hint');
    if (!existsSync(SCRIPT)) { ok(false, `tool installed at ${DIR} (bash tools/update.sh watermarks)`); }
    else {
      const a = join(T, 'clean.tex'); writeFileSync(a, good); const a0 = ns(a);
      ok(self([a]).status === 0 && readFileSync(a, 'utf8') === good && ns(a) === a0, 'clean file: bytes and mtime unchanged');
      const b = join(T, 'dirty.tex'); writeFileSync(b, dirty); const b0 = ns(b);
      ok(audit(b) === 1, 'clean-markers audit fails before');
      ok(self([b]).status === 0 && readFileSync(b, 'utf8') === good, 'injected chars removed, nothing else changed');
      ok(ns(b) === b0, 'mtime preserved after a rewrite');
      ok(audit(b) === 0, 'clean-markers audit passes after');
    }
  } finally { rmSync(T, { recursive: true, force: true }); }
  return bad ? 1 : 0;
}

process.exit(process.argv[2] === '--selftest' ? selftest() : main(process.argv.slice(2)));
