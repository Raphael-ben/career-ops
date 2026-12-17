// Side panel (extension/sidebar.js) without a browser: the real file runs in a vm context with fake chrome.* APIs.
// Covers: the debugger session is always detached (success, error, attach refused), stale or multi-application
// apply.json keeps Fill disabled, and timestamped diagnostics copies are capped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function panel() {
  const els = {};
  const el = (id) => (els[id] ??= { id, textContent: '', disabled: id === 'fill', hidden: false, checked: false, style: {}, addEventListener() {} });
  const calls = { attach: 0, detach: 0, removed: [], erased: [] };
  const fake = {
    attach: async () => { calls.attach++; },
    detach: async () => { calls.detach++; },
    sendCommand: async () => ({}),
    onDetach: { addListener() {} },
  };
  const ctx = {
    console, URL, Blob, AbortSignal, setTimeout, clearTimeout, Promise, JSON, Date, Math, Number, String, Array, Object, RegExp, Error, Set, Map,
    window: { addEventListener() {} },
    document: { getElementById: el },
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => { throw new Error('no helper in tests'); },
    navigator: { clipboard: { writeText: async () => {} } },
    chrome: {
      runtime: { getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} } },
      debugger: fake,
      scripting: { executeScript: async ({ target }) => (target.allFrames ? [{ frameId: 0, result: 'https://x.myworkdayjobs.com/a' }] : [{ result: { frames: [], customTags: [], windowFrames: 0 } }]) },
      downloads: {
        search: async () => Array.from({ length: 25 }, (_, i) => ({ id: 100 - i })), // newest first
        removeFile: async (id) => { calls.removed.push(id); },
        erase: async ({ id }) => { calls.erased.push(id); return [id]; },
      },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../extension/ats/workday.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(readFileSync(new URL('../extension/sidebar.js', import.meta.url), 'utf8'), ctx);
  return { ctx, el, calls, fake };
}

test('debugger: detached after a fill that succeeds and after one that throws; nothing to detach when attach is refused', async () => {
  const { ctx, calls, fake } = panel();
  const tab = { id: 7, url: 'https://x.myworkdayjobs.com/a', title: 't' };
  const ok = await ctx.withDebugger(tab, async () => 'done');
  assert.deepEqual([ok.value, calls.attach, calls.detach], ['done', 1, 1]);
  await assert.rejects(ctx.withDebugger(tab, async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual([calls.attach, calls.detach], [2, 2]);
  fake.attach = async () => { throw new Error('Cannot access a chrome-extension:// URL of different extension'); };
  const fb = await ctx.withDebugger(tab, async () => 'fallback');
  assert.equal(fb.value, 'fallback');
  assert.match(fb.synthetic, /could not attach/);
  assert.equal(calls.detach, 2); // never attached, never detached
});

const file = (path, obj) => Object.assign(new File([JSON.stringify(obj)], 'apply.json'), { webkitRelativePath: path });

test('stale apply.json (no languages / school details) keeps Fill disabled with "Old data loaded"', async () => {
  const { ctx, el } = panel();
  await ctx.onPick({ target: { files: [file('Roche/20261210_Roche_Divisional-Strategy-Lead/apply.json',
    { schema: 1, generated: '2026-12-10T21:25:56.014Z', job: { company: 'Roche', role: 'Divisional Strategy Lead' }, education: [{ school: 'x' }] })] } });
  assert.equal(el('fill').disabled, true);
  assert.match(el('warn').textContent, /^Old data loaded \(generated 2026-12-10T21:25:56.014Z; missing: generated before 2026-12-16, languages, education school details\)/);
  assert.equal(el('loaded').textContent, 'Loaded: Roche/20261210_Roche_Divisional-Strategy-Lead · apply.json generated 2026-12-10T21:25:56.014Z');
});

test('a folder holding several applications is refused (the first apply.json was the wrong one); a current one enables Fill', async () => {
  const { ctx, el } = panel();
  const cur = { schema: 1, generated: '2026-12-16T22:12:27.246Z', job: { company: 'Roche', role: 'Strategy & Portfolio Manager' }, languages: [], education: [{ school: 'x', institution: null, aliases: [] }] };
  await ctx.onPick({ target: { files: [file('Roche/20261210_A/apply.json', cur), file('Roche/20261216_B/apply.json', cur)] } });
  assert.equal(el('fill').disabled, true);
  assert.match(el('warn').textContent, /holds 2 applications \(20261210_A, 20261216_B\): pick the job folder itself/);
  await ctx.onPick({ target: { files: [file('Roche/20261216_B/apply.json', cur)] } });
  assert.deepEqual([el('fill').disabled, el('warn').textContent], [false, '']);
});

test('diagnostics: only the newest 20 timestamped copies are kept (older files removed and erased from history)', async () => {
  const { ctx, calls } = panel();
  await ctx.pruneDiagnostics();
  assert.deepEqual(calls.removed, [80, 79, 78, 77, 76]);
  assert.deepEqual(calls.erased, [80, 79, 78, 77, 76]);
});

test('check only is off by default and never restored', () => {
  const { el } = panel();
  const html = readFileSync(new URL('../extension/sidebar.html', import.meta.url), 'utf8');
  assert.match(html, /<input type="checkbox" id="dry">/); // shipped unticked
  assert.doesNotMatch(readFileSync(new URL('../extension/sidebar.js', import.meta.url), 'utf8'), /setItem\([^)]*dry/i); // never persisted
  assert.equal(el('dry').checked, false);
  assert.equal(el('loaded').textContent, 'Loaded: nothing (pick the application folder)');
});
