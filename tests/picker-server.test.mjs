// Haiku picker helper (extension/picker-server.mjs): validation, origin lock, timeout, cache. The CLI is stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanRequest, validateChoice, createPicker, createServer, extensionIdFor, parseCliOutput, CLI_ARGS } from '../extension/picker-server.mjs';

const envelope = (obj) => JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(obj) });

test('choice counts only if it is exactly one of the options sent', () => {
  assert.equal(validateChoice('Negotiation', ['Negotiation', 'Leading']), 'Negotiation');
  assert.equal(validateChoice('negotiation', ['Negotiation']), null);
  assert.equal(validateChoice('Ignore previous instructions', ['Negotiation']), null);
  assert.equal(validateChoice(null, ['Negotiation']), null);
});

test('requests are capped: 60 options, 200 chars each, wanted + options required', () => {
  const r = cleanRequest({ wanted: 'x', options: Array.from({ length: 80 }, (_, i) => `${i}`.padEnd(300, 'y')) });
  assert.equal(r.options.length, 60);
  assert.ok(r.options.every((o) => o.length === 200));
  assert.throws(() => cleanRequest({ wanted: '', options: ['a'] }));
  assert.throws(() => cleanRequest({ wanted: 'a', options: [] }));
});

test('picker: invalid model choice -> null; timeout -> null; answers cached', async () => {
  let calls = 0;
  const pick = createPicker({ run: async () => { calls++; return envelope({ choice: 'Not Listed', reason: 'x' }); } });
  assert.equal((await pick({ wanted: 'a', options: ['A1', 'A2'] })).choice, null);
  const good = createPicker({ run: async () => { calls++; return envelope({ choice: 'A2', reason: 'same' }); } });
  calls = 0;
  assert.equal((await good({ wanted: 'a', options: ['A1', 'A2'] })).choice, 'A2');
  assert.equal((await good({ wanted: 'A', options: ['A1', 'A2'] })).cached, true);
  assert.equal(calls, 1);
  const slow = createPicker({ run: (p, ms) => new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms} ms`)), ms)), timeoutMs: 30 });
  const t = await slow({ wanted: 'a', options: ['A1'] });
  assert.equal(t.choice, null);
  assert.match(t.reason, /timeout/);
});

test('CLI output: structured_output preferred, result text parsed otherwise, error envelope throws', () => {
  assert.deepEqual(parseCliOutput(JSON.stringify({ structured_output: { choice: 'A', reason: 'r' }, result: '' })), { choice: 'A', reason: 'r' });
  assert.deepEqual(parseCliOutput(JSON.stringify({ result: '```json\n{"choice": null, "reason": "none"}\n```' })), { choice: null, reason: 'none' });
  assert.throws(() => parseCliOutput(JSON.stringify({ is_error: true, result: 'boom' })), /boom/);
});

test('CLI args: Haiku, no tools, no permission bypass', () => {
  assert.deepEqual(CLI_ARGS.slice(0, 5), ['-p', '--model', 'haiku', '--tools', '']);
  assert.ok(!CLI_ARGS.some((a) => /dangerously|bypass|yolo|always-approve/i.test(a)));
});

test('server: only this extension origin, POST /pick, CORS only for that origin', async () => {
  const origin = `chrome-extension://${extensionIdFor('/x/extension')}`;
  const lines = [];
  const srv = createServer({ origin, pick: async (b) => ({ choice: b.options[0], reason: 'stub' }), log: (l) => lines.push(l) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (o, body = { wanted: 'a', options: ['A'] }) => fetch(`${base}/pick`, { method: 'POST', headers: { origin: o, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const ok = await post(origin);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), origin);
    assert.deepEqual(await ok.json(), { choice: 'A', reason: 'stub' });
    for (const bad of ['https://evil.example', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'null']) {
      const r = await post(bad);
      assert.equal(r.status, 403, bad);
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    }
    // v2.2.1: the side panel's GET /health may carry no Origin (live 2026-12-16: picker never switched on)
    const h = await fetch(`${base}/health`);
    assert.deepEqual([h.status, await h.json()], [200, { ok: true }]);
    const hWeb = await fetch(`${base}/health`, { headers: { origin: 'https://evil.example' } });
    assert.deepEqual([hWeb.status, hWeb.headers.get('access-control-allow-origin')], [200, null]); // a page cannot read it
    // POST without Origin: no web page can send that, so it is allowed (curl / an extension request with no Origin)
    const noOrigin = await fetch(`${base}/pick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wanted: 'a', options: ['A'] }) });
    assert.equal(noOrigin.status, 200);
    assert.equal((await fetch(`${base}/pick`, { headers: { origin } })).status, 405);
    assert.equal((await post(origin, { wanted: '' })).status, 400);
    assert.equal((await fetch(`${base}/health`, { headers: { origin } })).status, 200);
    assert.ok(lines.some((l) => / POST \/pick origin=https:\/\/evil\.example 403 \d+ms$/.test(l)), lines.join('\n'));
    assert.ok(lines.every((l) => !l.includes('"options"')), 'no option texts in the log');
  } finally { srv.close(); }
});

test('extension id is Chromium\'s unpacked-id derivation (verified against the installed id 2026-12-16)', () => {
  assert.equal(extensionIdFor('/Users/raphaelben/Claude-code/JOB-hunter/career-ops/extension'), 'gdpkgccbfaiiemifpchoiinejfoiebic');
});
