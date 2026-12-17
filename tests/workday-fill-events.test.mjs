// Self-check for the Workday trusted-input path without a browser: a minimal fake DOM, and a fake side panel
// (chrome.runtime.sendMessage) that records the input requests and replays a trusted mousedown where it lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class El {
  constructor(attrs = {}, text = '') { this.attrs = attrs; this.text = text; this.kids = []; this.parent = null; this.value = ''; this.labels = []; this.tagName = 'DIV'; }
  add(k) { k.parent = this; this.kids.push(k); return k; }
  contains(n) { for (; n; n = n.parent) if (n === this) return true; return false; }
  get isConnected() { return true; }
  get textContent() { return this.text + this.kids.map((k) => k.textContent).join(''); }
  get id() { return this.attrs.id || ''; }
  get parentElement() { return this.parent; }
  get outerHTML() { return `<div${Object.entries(this.attrs).map(([k, v]) => ` ${k}="${v}"`).join('')}${this.value ? ` value="${this.value}"` : ''}>${this.text}${this.kids.map((k) => k.outerHTML).join('')}</div>`; }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
  setAttribute(a, v) { this.attrs[a] = String(v); }
  matches(sel) { return sel.split(',').some((one) => matches(this, one.trim())); }
  style = { setProperty(k, v) { this[k] = v; } };
  getAttribute(a) { return this.attrs[a] ?? null; }
  getClientRects() { return [1]; }
  getBoundingClientRect() { measured = this; return { left: 100, top: 40, width: 20, height: 10 }; }
  scrollIntoView() { scrolls++; }
  select() { this.selected = true; }
  focus() { document.activeElement = this; }
  closest(sel) { for (let n = this; n; n = n.parent) { if (sel.includes('formField') ? String(n.attrs['data-automation-id'] || '').startsWith('formField-') : matches(n, sel)) return n; } return null; }
  querySelectorAll(sel) { const out = []; const walk = (n) => { for (const k of n.kids) { if (matches(k, sel)) out.push(k); walk(k); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const matches = (n, sel) => sel.split(',').some((one) => {
  one = one.trim();
  if (/^[a-z]+$/.test(one)) return n.tagName === one.toUpperCase();
  if (one === '[data-automation-id]') return 'data-automation-id' in n.attrs;
  const sub = /^\[data-automation-id\*="([^"]+)"( i)?\]$/.exec(one);
  if (sub) return String(n.attrs['data-automation-id'] ?? '').toLowerCase().includes(sub[1].toLowerCase());
  const m = /^\[(data-automation-id|role|aria-expanded)="([^"]+)"\]$/.exec(one);
  return !!m && n.attrs[m[1]] === m[2];
});
const shown = (n) => (n && n.style.display !== 'none' ? n : null);

let picks = [], pickReply = () => ({ choice: null, reason: 'stub' });
let measured = null, scrolls = 0, sent = [], pointTarget = null, landOn = null, onClick = null, reply = () => ({});
const listeners = [];
const root = new El();
Object.assign(globalThis, {
  window: { addEventListener: (t, f) => listeners.push(f), removeEventListener: (t, f) => listeners.splice(listeners.indexOf(f), 1) },
  document: { activeElement: null, body: new El(), documentElement: new El(), elementFromPoint: () => shown(pointTarget) ?? measured, getElementById: () => null, querySelectorAll: (s) => root.querySelectorAll(s), querySelector: (s) => root.querySelector(s) },
  chrome: { runtime: { sendMessage: async ({ cdp, pick }) => {
    if (pick) { picks.push(pick); return pickReply(pick); }
    sent.push(cdp);
    if (cdp.click) { for (const f of [...listeners]) f({ isTrusted: true, target: landOn ?? shown(pointTarget) ?? measured }); onClick?.(); }
    return reply(cdp);
  } } },
});
globalThis.__CAREER_OPS_TEST__ = true; // unlocks CareerOpsFill._test (never set by the extension)
await import('../extension/ats/workday.js');
await import('../extension/fill/workday-fill.js');
const W = globalThis.CareerOpsWorkday;
const { setText, click, promptSelect, rulePrompt, ruleDate, ruleText, fillSchool, newReport, reportOption, guard, traces, setPicker, setDry, setChoices } = globalThis.CareerOpsFill._test;
// Live wait budgets are seconds long; the fake page answers at once, so shrink them (rows arriving at 900 ms still count).
Object.assign(globalThis.CareerOpsFill._test.timing, { results: 1500, settle: 300, emptyStable: 300, chip: 300, close: 200, poll: 20 });
const reset = () => { picks = []; setPicker(false); setDry(false); setChoices({}); sent = []; pointTarget = null; landOn = null; onClick = null; reply = () => ({}); };

test('cdpInput: a click is move/press/release at the given CSS-pixel point', () => {
  const cmds = W.cdpInput({ click: [110, 45] });
  assert.deepEqual(cmds.map(([, p]) => p.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(cmds.every(([m, p]) => m === 'Input.dispatchMouseEvent' && p.x === 110 && p.y === 45));
  assert.equal(cmds[1][1].button, 'left');
});

test('cdpInput: Enter carries text "\\r" (Workday search reacts to keydown/keypress); Tab is a raw key', () => {
  const [[, down], [, up]] = W.cdpInput({ key: 'Enter' });
  assert.deepEqual([down.type, down.key, down.windowsVirtualKeyCode, down.text, up.type], ['keyDown', 'Enter', 13, '\r', 'keyUp']);
  assert.equal(W.cdpInput({ key: 'Tab' })[0][1].type, 'rawKeyDown');
});

test('cdpInput: date digits go key by key with Digit codes; text goes as one insertText', () => {
  const k = W.cdpInput({ keys: '05' });
  assert.deepEqual(k.map(([, p]) => `${p.type}:${p.code}`), ['keyDown:Digit0', 'keyUp:Digit0', 'keyDown:Digit5', 'keyUp:Digit5']);
  assert.deepEqual(W.cdpInput({ text: 'Zürich\nline 2' }), [['Input.insertText', { text: 'Zürich\nline 2' }]]);
});

test('click refuses Next and sends no input', async () => {
  reset();
  await assert.rejects(click(new El({ 'data-automation-id': 'pageFooterNextButton' })), /refused/);
  const del = new El({}, 'Delete'); del.tagName = 'BUTTON';
  await assert.rejects(click(del), /refused/);
  assert.deepEqual(sent, []);
});

test('click sends the centre after scrolling and accepts a landing on an inner node', async () => {
  reset();
  const opt = new El({ 'data-automation-id': 'promptOption' }, 'Python');
  pointTarget = opt.add(new El());
  const s0 = scrolls;
  await click(opt);
  assert.deepEqual(sent, [{ click: [110, 45] }]);
  assert.ok(scrolls > s0);
});

test('click diagnoses an overlay (blocked) and a mis-landed press', async () => {
  reset();
  const btn = new El({ id: 'education-3--degree' });
  pointTarget = new El({ 'data-automation-id': 'toast' }, 'Saved');
  await assert.rejects(click(btn), /click blocked: .*toast/);
  assert.deepEqual(sent, []);
  pointTarget = btn; landOn = new El({ id: 'elsewhere' });
  await assert.rejects(click(btn), /click landed on another element: <div#elsewhere>/);
});

test('a password-manager overlay over the target is hidden, then the click is retried and lands', async () => {
  reset();
  const btn = new El({ id: 'education-3--degree' });
  pointTarget = new El({ 'data-dashlanecreated': 'true' });
  const overlay = pointTarget;
  await click(btn);
  assert.equal(overlay.style.display, 'none');
  assert.deepEqual(sent, [{ click: [110, 45] }]); // landed on btn (spy saw it)
  pointTarget = new El({ src: 'chrome-extension://abcdef/menu.html' }); // any extension, not only Dashlane
  await click(btn);
  assert.equal(pointTarget.style.display, 'none');
});

test('Workday\'s own popups are never hidden, even when their text names a password manager', async () => {
  reset();
  const btn = new El({ id: 'x' });
  const option = new El({ role: 'option', 'aria-label': 'LastPass' });
  pointTarget = option;
  await assert.rejects(click(btn), /click blocked: /);
  assert.equal(option.style.display, undefined);
  const portal = new El({ class: 'dashlane-lookalike' });
  portal.add(new El({ 'data-automation-id': 'promptOption' }));
  pointTarget = portal;
  await assert.rejects(click(btn), /click blocked: /);
  assert.equal(portal.style.display, undefined);
});

test('autofill opt-out attributes are on every field before the first trusted press', async () => {
  reset();
  const field = root.add(new El());
  const a = field.add(new El()); a.tagName = 'INPUT';
  const b = field.add(new El()); b.tagName = 'TEXTAREA';
  let atPress = null;
  onClick = () => { atPress = [a, b].map((e) => e.getAttribute('data-form-type')); };
  pointTarget = a;
  await click(a);
  assert.deepEqual(atPress, ['other', 'other']);
  assert.equal(b.getAttribute('data-lpignore'), 'true');
  root.kids.length = 0;
});

test('setText: trusted click, insertText, Tab, then verify; flags a field Workday marks invalid', async () => {
  reset();
  const el = new El();
  pointTarget = el;
  reply = (c) => { if (c.text) el.value = c.text; return {}; };
  assert.equal(await setText(el, 'Zürich'), '');
  assert.deepEqual(sent, [{ click: [110, 45] }, { text: 'Zürich' }, { key: 'Tab' }]);
  el.value = ''; el.attrs['aria-invalid'] = 'true'; sent = [];
  assert.match(await setText(el, 'Zürich'), /value not committed: Workday flags/);
});

test('setText on a date segment types key by key', async () => {
  reset();
  const el = new El();
  pointTarget = el;
  reply = (c) => { if (c.keys) el.value = c.keys; return {}; };
  assert.equal(await setText(el, '05', (v) => Number(v) === 5, { keys: true }), '');
  assert.deepEqual(sent.map((c) => Object.keys(c)[0]), ['click', 'keys', 'key']);
});

test('promptSelect (Skills): types, Enter, clicks the exact result by coordinates, verifies the chip', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' }));
  document.getElementById = (id) => (id === 'skills--skills' ? input : null);
  const results = [];
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') for (const t of ['Python (Programming Language)', 'Python']) results.push(root.add(new El({ 'data-automation-id': 'promptOption' }, t)));
    return {};
  };
  onClick = () => { if (measured === results[1]) field.add(new El({ 'data-automation-id': 'selectedItem' }, 'Python')); };
  const res = await promptSelect('skills--skills', 'Python', 'Python');
  assert.equal(res.ok, true, res.stage);
  assert.deepEqual(sent.map((c) => (c.click ? 'click' : Object.keys(c)[0] + ':' + Object.values(c)[0])), ['click', 'text:Python', 'key:Enter', 'click', 'key:Escape', 'key:Tab']); // this fake list ignores Escape: Tab out
  root.kids.length = 0;
});

test('promptSelect: result clicked but no chip -> stage "value not committed", matched set', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' }));
  document.getElementById = () => input;
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') root.add(new El({ 'data-automation-id': 'promptOption' }, 'SQL'));
    return {};
  };
  const r = newReport('myExperience');
  let res;
  await guard(r, 'Skill: SQL', 'SQL', async () => { res = await promptSelect('skills--skills', 'SQL', 'SQL'); });
  assert.equal(res.ok, false);
  assert.equal(res.matched, 'SQL');
  assert.match(res.stage, /value not committed: option "SQL" clicked/);
  // the failed prompt left a trace with stages and DOM snapshots
  const t = traces.at(-1);
  assert.deepEqual([t.field, t.kind, t.targetId, t.filled], ['Skill: SQL', 'prompt', 'skills--skills', false]);
  const stages = t.stages.map((x) => x.stage);
  for (const st of ['click', 'insert', 'key', 'after Enter']) assert.ok(stages.includes(st), `${st} in ${stages}`);
  assert.deepEqual(t.stages.find((x) => x.stage === 'after Enter').texts, ['SQL']);
  assert.deepEqual(t.snapshots.map((x) => x.why), ['before option click', 'no chip after option click']);
  const snap = t.snapshots[0];
  assert.match(snap.wrapper, /formField-skills/);
  assert.equal(snap.counts['[data-automation-id="promptOption"]'], 1);
  assert.ok(snap.popups.some((p) => /promptOption/.test(p.what)));
  assert.ok(snap.automationIds.includes('promptOption'));
  assert.deepEqual(snap.point, [110, 45]);
  root.kids.length = 0;
});

test('debugger unavailable (panel replies synthetic): setText still runs on standard DOM events', async () => {
  reset();
  const fired = [];
  const evt = (C) => class extends Event { constructor(t, o) { super(t, o); fired.push(`${C}:${t}`); } };
  Object.assign(globalThis, { MouseEvent: evt('mouse'), KeyboardEvent: evt('key'), FocusEvent: evt('focus') });
  const el = new El(); el.tagName = 'INPUT';
  const evs = [];
  Object.assign(el, {
    dispatchEvent(e) { evs.push(e.type); if (e.type === 'mousedown') for (const f of [...listeners]) f({ isTrusted: false, target: el }); return true; },
    closest() { return el; }, focus() { document.activeElement = el; }, click() { evs.push('click'); }, blur() { evs.push('blur'); },
  });
  document.execCommand = (cmd, ui, t) => { if (cmd === 'insertText') el.value = t; return true; };
  pointTarget = el;
  reply = () => ({ synthetic: true });
  // the fake panel above fires a trusted mousedown on any click: drop it, the fallback must provide its own
  listeners.length = 0;
  assert.equal(await setText(el, 'Zürich'), '');
  assert.equal(el.value, 'Zürich');
  assert.deepEqual(evs, ['mousedown', 'mouseup', 'click', 'keydown', 'keyup', 'change', 'focusout', 'blur']);
  assert.deepEqual(sent, [{ click: [110, 45] }, { text: 'Zürich' }, { key: 'Tab' }]);
  document.activeElement = null;
});

test('date segment: a click on Workday\'s own "MM" cover div counts as the field, and the input gets focus', async () => {
  reset();
  const input = new El({ id: 'workExperience-46--startDate-dateSectionMonth-input' }); input.tagName = 'INPUT';
  input.focus = () => { document.activeElement = input; };
  pointTarget = new El({ id: 'workExperience-46--startDate-dateSectionMonth-display' }, 'MM');
  await click(input);
  assert.deepEqual(sent, [{ click: [110, 45] }]);
  assert.equal(document.activeElement, input);
  document.activeElement = null;
  // another field's cover is still a block
  pointTarget = new El({ id: 'workExperience-46--endDate-dateSectionMonth-display' }, 'MM'); sent = [];
  await assert.rejects(click(input), /click blocked/);
});

test('prompt search ignores a stale result list left open by an earlier field', async () => {
  reset();
  root.add(new El({ 'data-automation-id': 'promptOption' }, 'Mechanical Engineering')); // Escape did not close it
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' }));
  document.getElementById = () => input;
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') root.add(new El({ 'data-automation-id': 'promptOption' }, 'Stakeholder Management'));
    return {};
  };
  onClick = () => { if (measured?.text === 'Stakeholder Management') field.add(new El({ 'data-automation-id': 'selectedItem' }, 'Stakeholder Management')); };
  const res = await promptSelect('skills--skills', 'Stakeholder management', 'Stakeholder management');
  assert.equal(res.ok, true, res.stage);
  assert.deepEqual(res.options, ['Stakeholder Management']);
  root.kids.length = 0;
});

test('multiselect (live Roche 2026-12-16): pills over the input, pill labels are not results, a list Escape leaves open is closed via the label', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const label = field.add(new El({}, 'Type to Add Skills')); label.tagName = 'LABEL';
  const input = field.add(new El({ id: 'skills--skills' })); input.tagName = 'INPUT';
  const pill = (t) => field.add(new El({ 'data-automation-id': 'selectedItem' })).add(new El({ 'data-automation-id': 'promptOption' }, t));
  const p1 = pill('Structured Problem Solving');
  document.getElementById = () => input;
  let results = [];
  const openList = (...ts) => { results = ts.map((t) => root.add(new El({ 'data-automation-id': 'promptOption' }, t))); };
  const closeList = () => { root.kids = root.kids.filter((k) => !results.includes(k)); results = []; };
  pointTarget = p1; // the first pill's <p promptOption> sits over the input's centre
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') { openList('Influence', 'Influence without Authority'); pointTarget = null; }
    return {}; // Escape does nothing: the list stays open
  };
  onClick = () => {
    if (results.includes(measured)) { pill(measured.text); input.value = ''; }
    if (measured === label) closeList();
  };
  const res = await promptSelect('skills--skills', 'Influence without authority', 'Influence without authority');
  assert.equal(res.ok, true, res.stage);
  assert.equal(res.matched, 'Influence without Authority');
  assert.deepEqual(res.options, ['Influence', 'Influence without Authority']); // the pill label is not a result
  assert.deepEqual(sent.map((c) => (c.click ? 'click' : Object.keys(c)[0] + ':' + Object.values(c)[0])),
    ['text:Influence without authority', 'key:Enter', 'click', 'key:Escape', 'click']); // input focused by script, option, Escape, label
  assert.equal(results.length, 0, 'list closed before the next skill');
  // next skill starts with a list left open: it is closed first, never "click blocked"
  openList('Leftover'); pointTarget = null; sent = []; // the fake elementFromPoint ignores coordinates: keep the label uncovered
  reply = (c) => { if (c.text) input.value = c.text; if (c.key === 'Enter') { openList('Executive Communication'); pointTarget = null; } return {}; };
  const res2 = await promptSelect('skills--skills', 'Executive communication', 'Executive communication');
  assert.equal(res2.ok, true, res2.stage);
  assert.deepEqual(sent.slice(0, 2).map((c) => (c.click ? 'click' : Object.keys(c)[0])), ['key', 'click']); // Escape, then label click
  assert.ok(!results.some((o) => o.text === 'Leftover'));
  root.kids.length = 0;
});

test('already in the wanted state is reported OK with a reason, not as NOT filled', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-fos' }));
  const input = field.add(new El({ id: 'education-1--fieldOfStudy' })); input.tagName = 'INPUT';
  field.add(new El({ 'data-automation-id': 'selectedItem' }, 'Business Administration/Management'));
  document.getElementById = () => input;
  const r = newReport('myExperience');
  await guard(r, 'HSG: Field of Study', 'Business Administration', () => rulePrompt(r, 'HSG: Field of Study', 'Field of Study', 'education-1--fieldOfStudy', 'Business Administration', 'Business Administration'));
  assert.deepEqual(r.ok, [{ field: 'HSG: Field of Study', why: 'already selected: "Business Administration/Management"' }]);
  assert.deepEqual([r.filled.length, r.skipped.length, sent.length], [0, 0, 0]);
  const t = traces.at(-1);
  assert.deepEqual([t.ok, t.reason], [true, 'already selected: "Business Administration/Management"']);
  document.getElementById = () => null;
  await guard(r, 'LinkedIn', 'x', () => rulePrompt(r, 'LinkedIn', 'LinkedIn', 'nope', 'x', 'x'));
  assert.deepEqual([traces.at(-1).notAsked, traces.at(-1).reason], [true, 'not asked on this form']);
  root.kids.length = 0;
});

test('prompt search: a "No Items." row shown before the server answers is not the result; real rows arriving late are', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' })); input.tagName = 'INPUT';
  document.getElementById = () => input;
  let rows = [];
  const show = (...ts) => { root.kids = root.kids.filter((k) => !rows.includes(k)); rows = ts.map((t) => root.add(new El({ 'data-automation-id': 'promptOption' }, t))); };
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') { show('No Items.'); setTimeout(() => show('Change Management', 'Organizational Change Management'), 900); }
    if (c.key === 'Escape') show();
    return {};
  };
  onClick = () => { if (rows.includes(measured)) field.add(new El({ 'data-automation-id': 'selectedItem' }, measured.text)); };
  const r = newReport('myExperience');
  let res;
  const T = globalThis.CareerOpsFill._test.timing, keep = T.emptyStable;
  T.emptyStable = 1200; // the live 2 s window: a placeholder shown before real rows (900 ms here) must not end the wait
  await guard(r, 'Skill: Change management', 'Change management', async () => { res = await promptSelect('skills--skills', 'Change management', 'Change management'); });
  T.emptyStable = keep;
  assert.equal(res.ok, true, res.stage);
  assert.equal(res.matched, 'Change Management');
  const after = traces.at(-1).stages.find((x) => x.stage === 'after Enter');
  assert.deepEqual(after.texts, ['Change Management', 'Organizational Change Management']);
  assert.ok(after.waitedMs >= 800, `waited ${after.waitedMs} ms`);
  root.kids.length = 0;
});

test('prompt search: nothing found -> one retry with the first two words, both queries recorded', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' })); input.tagName = 'INPUT';
  document.getElementById = () => input;
  let rows = [];
  const show = (...ts) => { root.kids = root.kids.filter((k) => !rows.includes(k)); rows = ts.map((t) => root.add(new El({ 'data-automation-id': 'promptOption' }, t))); };
  const queries = [];
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') { queries.push(input.value); show('No Items.'); }
    if (c.key === 'Escape') show();
    return {};
  };
  const res = await promptSelect('skills--skills', 'Cross-workstream coordination at scale', 'Cross-workstream coordination at scale');
  assert.equal(res.ok, false);
  assert.deepEqual(queries, ['Cross-workstream coordination at scale', 'Cross-workstream coordination']);
  assert.equal(res.stage, 'no option matched "Cross-workstream coordination at scale" (also tried "Cross-workstream coordination"): Workday returned no items');
  root.kids.length = 0;
});

test('Haiku picker: rules find nothing -> helper choice is clicked through the normal path and reported', async () => {
  reset();
  setPicker(true);
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' })); input.tagName = 'INPUT';
  document.getElementById = () => input;
  let rows = [];
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') rows = ['Influencing Without Authority', 'Influencing Skills', 'Leading by Influence'].map((t) => root.add(new El({ 'data-automation-id': 'promptOption' }, t)));
    if (c.key === 'Escape') { root.kids = root.kids.filter((k) => !rows.includes(k)); rows = []; }
    return {};
  };
  onClick = () => { if (rows.includes(measured)) field.add(new El({ 'data-automation-id': 'selectedItem' }, measured.text)); };
  pickReply = (p) => ({ choice: p.options[0], reason: 'same skill' });
  const res = await promptSelect('skills--skills', 'Influence without authority', 'Influence without authority');
  assert.deepEqual(picks.map((p) => [p.kind, p.wanted, p.options.length]), [['prompt', 'Influence without authority', 3]]);
  assert.equal(res.ok, true, res.stage);
  assert.deepEqual([res.matched, res.haiku], ['Influencing Without Authority', true]);
  const r = newReport('myExperience');
  reportOption(r, 'Skill: Influence without authority', 'Skill', 'prompt', 'skills--skills', 'Influence without authority', 'Influence without authority', res);
  assert.deepEqual(r.filled, ['Skill: Influence without authority: picked by Haiku: Influencing Without Authority (wanted Influence without authority)']);
  // helper says null -> the 2.1.7 no-match reason, with the Haiku note
  root.kids.length = 0; field.kids = [input]; root.add(field);
  pickReply = () => ({ choice: null, reason: 'no equivalent' });
  const res2 = await promptSelect('skills--skills', 'Curiosity', 'Curiosity');
  assert.equal(res2.ok, false);
  assert.match(res2.stage, /^no option matched "Curiosity" in the results \(Haiku: no equivalent\)$/);
  // a choice that is not one of the listed options is ignored
  pickReply = () => ({ choice: 'Something Else' });
  assert.equal((await promptSelect('skills--skills', 'Curiosity', 'Curiosity')).ok, false);
  root.kids.length = 0;
});

test('Haiku picker off (helper down): no request, 2.1.7 behaviour unchanged', async () => {
  reset();
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' })); input.tagName = 'INPUT';
  document.getElementById = () => input;
  reply = (c) => { if (c.text) input.value = c.text; if (c.key === 'Enter') root.add(new El({ 'data-automation-id': 'promptOption' }, 'Influencing Skills')); return {}; };
  const res = await promptSelect('skills--skills', 'Curiosity', 'Curiosity');
  assert.deepEqual(picks, []);
  assert.equal(res.stage, 'no option matched "Curiosity" in the results');
  root.kids.length = 0;
});

// ---- dates, as measured live on Roche 2026-12-16 ----
function dateFixture(prefix, withMonth = true) {
  const seg = (kind) => {
    const i = new El({ id: `${prefix}-dateSection${kind}-input` }); i.tagName = 'INPUT';
    i.getClientRects = () => []; // 0x0 spinbutton: not clickable
    const d = new El({ id: `${prefix}-dateSection${kind}-display` }, kind === 'Month' ? 'MM' : 'YYYY');
    return [i, d];
  };
  const [mIn, mDisp] = withMonth ? seg('Month') : [null, null];
  const [yIn, yDisp] = seg('Year');
  const all = [mIn, mDisp, yIn, yDisp].filter(Boolean);
  document.getElementById = (id) => all.find((e) => e.id === id) || null;
  const set = (el, v) => { el.value = v === '' ? '' : String(Number(v)); el.setAttribute('aria-valuenow', el.value); };
  // Workday: a click on a display focuses that segment; 2 month digits auto-advance to the year; Tab commits.
  let focusOnClick = (d) => (d === mDisp ? mIn : d === yDisp ? yIn : null);
  onClick = () => { const f = focusOnClick(measured); if (f) document.activeElement = f; };
  reply = (c) => {
    if (c.keys != null) {
      let k = String(c.keys);
      if (document.activeElement === mIn) { set(mIn, k.slice(0, 2)); k = k.slice(2); document.activeElement = yIn; }
      if (k && document.activeElement === yIn) set(yIn, k.length === 2 ? `20${k}` : k);
    }
    return {};
  };
  return { mIn, mDisp, yIn, yDisp, set, ids: { month: mIn?.id, year: yIn.id }, focusVia: (fn) => { focusOnClick = fn; } };
}

test('date: click on the MONTH display (not the group centre), focus checked, MM+YYYY in one go, numeric read-back', async () => {
  reset();
  const f = dateFixture('workExperience-7--startDate');
  const r = newReport('myExperience');
  await guard(r, 'PwC: From', '11/2022', () => ruleDate(r, 'PwC: From', f.ids, 11, 2022));
  assert.deepEqual(r.filled, ['PwC: From']);
  assert.deepEqual(sent, [{ click: [110, 45] }, { keys: '112022' }, { key: 'Tab' }]);
  const stages = traces.at(-1).stages;
  assert.match(stages.find((x) => x.stage === 'click').target, /dateSectionMonth-display/); // the month box itself
  assert.deepEqual(stages.find((x) => x.stage === 'date shown'), { ...stages.find((x) => x.stage === 'date shown'), month: 11, year: 2022 });
  assert.equal(f.mIn.value, '11');
  document.activeElement = null;
});

test('date: focus lands on the year -> one retry, then the date fails and NOTHING is typed', async () => {
  reset();
  const f = dateFixture('workExperience-7--startDate');
  f.focusVia(() => f.yIn); // the bug seen live: the click focused the year segment
  const r = newReport('myExperience');
  await guard(r, 'PwC: From', '11/2022', () => ruleDate(r, 'PwC: From', f.ids, 11, 2022));
  assert.equal(sent.filter((c) => c.click).length, 2);
  assert.equal(sent.filter((c) => c.keys || c.key).length, 0);
  assert.match(r.skipped.at(-1).reason, /^focus went to .*Year-input.*not workExperience-7--startDate-dateSectionMonth-input: nothing typed$/);
  document.activeElement = null;
});

test('date: a wrong date is overwritten (ours to set) with before -> after; the same date is already correct', async () => {
  reset();
  const f = dateFixture('workExperience-7--startDate');
  f.set(f.mIn, '6'); f.set(f.yIn, '2006'); // what the 20+MM bug left on the page
  const r = newReport('myExperience');
  await guard(r, 'Freelance: From', '06/2026', () => ruleDate(r, 'Freelance: From', f.ids, 6, 2026));
  assert.deepEqual(r.filled, ['Freelance: From: overwrote 6/2006 -> 06/2026']);
  assert.deepEqual([f.mIn.value, f.yIn.value], ['6', '2026']); // value not zero-padded, compared numerically
  sent = [];
  await guard(r, 'Freelance: From', '06/2026', () => ruleDate(r, 'Freelance: From', f.ids, 6, 2026));
  assert.deepEqual([r.ok.at(-1).why, sent], ['already 06/2026', []]);
  document.activeElement = null;
});

test('date: education is year-only (firstYearAttended): click the year display, type YYYY, Tab, verify', async () => {
  reset();
  const f = dateFixture('education-12--firstYearAttended', false);
  const r = newReport('myExperience');
  await guard(r, 'HSG: From', '2020', () => ruleDate(r, 'HSG: From', { year: f.ids.year }, null, 2020));
  assert.deepEqual(r.filled, ['HSG: From']);
  assert.deepEqual(sent.filter((c) => !c.click), [{ keys: '2020' }, { key: 'Tab' }]);
  assert.match(traces.at(-1).stages.find((x) => x.stage === 'click').target, /dateSectionYear-display/);
  document.activeElement = null;
});

// ---- school, as measured live on Roche 2026-12-16 ----
function schoolFixture(rowsFor) {
  const block = root.add(new El());
  const wrap = block.add(new El({ 'data-automation-id': 'formField-school' }));
  const input = wrap.add(new El({ id: 'education-12--school', 'data-automation-id': 'searchBox' })); input.tagName = 'INPUT';
  document.getElementById = (id) => (id === 'education-12--school' ? input : null);
  let rows = [];
  const show = (...ts) => { root.kids = root.kids.filter((k) => !rows.includes(k)); rows = ts.map((t) => root.add(new El({ 'data-automation-id': 'promptOption' }, t))); };
  const queries = [];
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') { queries.push(input.value); show(...(rowsFor(input.value) || ['No Items.'])); }
    if (c.key === 'Escape') show();
    return {};
  };
  onClick = () => { if (rows.includes(measured)) wrap.add(new El({ 'data-automation-id': 'selectedItem' }, measured.text)); };
  return { wrap, input, queries };
}
const HSG = { school: 'HSG - University of St. Gallen', institution: 'University of St. Gallen (HSG)', location: 'St. Gallen, Switzerland' };

test('school: id "--school", first query "Gallen", Haiku kind "school" with context picks the university, not the FH/PH', async () => {
  reset();
  setPicker(true);
  const f = schoolFixture((q) => (q === 'Gallen' ? ['Saint Gallen Hochschule für Angewandte Wissenschaften', 'Universität Saint Gallen', 'Pedagogische Hochschulen des Kantons Saint Gallen'] : null));
  pickReply = (p) => ({ choice: p.options.find((o) => o.startsWith('Universität')) || null });
  const r = newReport('myExperience');
  await guard(r, 'HSG: School', HSG.school, () => fillSchool(r, 'HSG: School', 12, HSG));
  assert.deepEqual(f.queries, ['Gallen']);
  assert.deepEqual(picks.map((p) => [p.kind, p.context]), [['school', 'University of St. Gallen (HSG); St. Gallen, Switzerland']]);
  assert.deepEqual(r.filled, ['HSG: School: picked by Haiku: Universität Saint Gallen (wanted HSG - University of St. Gallen) · final value "Universität Saint Gallen"']);
  assert.equal(Object.values(r.choices)[0], 'Universität Saint Gallen');
  assert.equal(traces.at(-1).stages.find((x) => x.stage === 'school control').kind, 'prompt');
  root.kids.length = 0;
});

test('school: nothing matches -> "Not Available" only when the page tells you to type it', async () => {
  reset();
  const IFMA = { school: 'IFMA (now SIGMA)', institution: 'IFMA (now SIGMA) — French Institute for Advanced Mechanics', location: 'Clermont-Ferrand, France' };
  let f = schoolFixture((q) => (q === 'IFMA' ? ['IFAM'] : q === 'Not Available' ? ['Not Available'] : null));
  const r = newReport('myExperience');
  await guard(r, 'IFMA: School', IFMA.school, () => fillSchool(r, 'IFMA: School', 12, IFMA));
  assert.deepEqual(f.queries, ['IFMA', 'SIGMA', 'Mechanics', 'Clermont']); // "IFAM" never accepted for "IFMA"
  assert.equal(r.filled.length, 0);
  assert.equal(r.unmatchedOptions[0].stage, 'no school matched (tried "IFMA" (1 rows), "SIGMA" (0 rows), "Mechanics" (0 rows), "Clermont" (0 rows))');
  root.kids.length = 0;
  document.body.text = 'To find your school, start typing the school name and press enter. If you do not find your school, please type "Not Available" in the field.';
  f = schoolFixture((q) => (q === 'Not Available' ? ['Not Available'] : null));
  const r2 = newReport('myExperience');
  await guard(r2, 'IFMA: School', IFMA.school, () => fillSchool(r2, 'IFMA: School', 12, IFMA));
  assert.equal(f.queries.at(-1), 'Not Available');
  assert.match(r2.filled[0], /^IFMA: School: school not in catalogue: selected "Not Available" \(tried /);
  document.body.text = '';
  root.kids.length = 0;
});

test('school: successors only when no alias/original appears; do_not_confuse never offered; reported as successor', async () => {
  reset();
  setPicker(true);
  const E = { school: 'IFMA (now SIGMA)', institution: 'x', location: 'Clermont-Ferrand, France',
    aliases: ['Placeholder Alias Mécanique'], successors: ['Placeholder Successor'], doNotConfuse: ['IFAM'] };
  const f = schoolFixture((q) => (q === 'Clermont' ? ['IFAM', 'Clermont Business School', 'Placeholder Successor'] : null));
  pickReply = () => ({ choice: null });
  const r = newReport('myExperience');
  await guard(r, 'IFMA: School', E.school, () => fillSchool(r, 'IFMA: School', 12, E));
  assert.deepEqual(picks.map((p) => p.options), [['Clermont Business School']]); // IFAM and the successor held back
  assert.match(picks[0].context, /aliases \(same institution\): Placeholder Alias Mécanique; successors \(not offered here\): Placeholder Successor; do not confuse with: IFAM/);
  assert.equal(f.queries.at(-1), 'Clermont'); // the successor was met under "Clermont": searched again there
  assert.deepEqual(r.filled, ['IFMA: School: picked successor name: Placeholder Successor (query "Clermont") · final value "Placeholder Successor"']);
  root.kids.length = 0;
});

test('school: our earlier "Not Available" is removed and searched again when the profile now has other names', async () => {
  reset();
  const E = { school: 'IFMA (now SIGMA)', institution: 'x', location: 'Clermont-Ferrand, France', aliases: ['Institut Français de Mécanique Avancée'], successors: [], doNotConfuse: [] };
  const f = schoolFixture((q) => (q === 'Mécanique' ? ['Institut Français de Mécanique Avancée', 'Arts et Métiers'] : null));
  const pill = f.wrap.add(new El({ 'data-automation-id': 'selectedItem' }, 'Not Available'));
  const x = pill.add(new El({ 'data-automation-id': 'DELETE_charm' }));
  const before = onClick;
  onClick = () => { if (measured === x) f.wrap.kids = f.wrap.kids.filter((k) => k !== pill); before(); };
  const r = newReport('myExperience');
  await guard(r, 'IFMA: School', E.school, () => fillSchool(r, 'IFMA: School', 12, E));
  assert.equal(sent[0].click && measured !== null, true);
  assert.deepEqual(f.queries, ['IFMA', 'SIGMA', 'Mécanique']);
  assert.deepEqual(r.filled, ['IFMA: School · final value "Institut Français de Mécanique Avancée"']); // the alias row, by rule
  assert.ok(f.wrap.kids.some((k) => k.text === 'Institut Français de Mécanique Avancée') && !f.wrap.kids.includes(pill));
  root.kids.length = 0;
});

test('languages: never silent: a stale apply.json without languages is reported', async () => {
  reset();
  const { run } = globalThis.CareerOpsFill;
  void run; // fillLanguages is reached through run(); its first guard is checked through the trace
  const r = newReport('myExperience');
  await globalThis.CareerOpsFill._test.fillLanguages(r, {});
  assert.deepEqual(r.skipped.at(-1), { field: 'Languages', wanted: '', reason: 'languages: none in the loaded apply.json (regenerate it and re-pick the folder)' });
  await globalThis.CareerOpsFill._test.fillLanguages(r, { languages: [] });
  assert.equal(r.skipped.at(-1).reason, 'languages: none in the profile');
});

test('school: the query loop stops at its time budget and says so; a "No Items." answer ends a search early', async () => {
  reset();
  const T = globalThis.CareerOpsFill._test.timing;
  const keep = T.schoolBudget;
  T.schoolBudget = 200; // one empty search exhausts it
  const f = schoolFixture(() => null);
  const r = newReport('myExperience');
  const t0 = Date.now();
  await guard(r, 'IFMA: School', 'x', () => fillSchool(r, 'IFMA: School', 12, { school: 'IFMA (now SIGMA)', institution: 'x', location: 'Clermont-Ferrand, France' }));
  T.schoolBudget = keep;
  assert.deepEqual(f.queries, ['IFMA']);
  assert.match(r.unmatchedOptions[0].stage, /\(time budget reached\)/);
  assert.ok(traces.at(-1).stages.some((x) => x.stage === 'budget reached'));
  assert.ok(Date.now() - t0 < 6000, `took ${Date.now() - t0} ms`);
  const after = traces.at(-1).stages.find((x) => x.stage === 'after Enter');
  assert.ok(after.waitedMs < 1000 && after.placeholder === true, JSON.stringify(after)); // ended by the "No Items." window, not the 1.5 s cap
  root.kids.length = 0;
});

test('school absent: "not asked" carries every selector tried', async () => {
  reset();
  document.getElementById = () => null;
  const r = newReport('myExperience');
  await guard(r, 'IFMA: School', 'IFMA (now SIGMA)', () => fillSchool(r, 'IFMA: School', 33, { school: 'IFMA (now SIGMA)' }));
  const t = traces.at(-1);
  assert.deepEqual([t.notAsked, t.stages[0].tried.length], [true, 4]);
});

// ---- skills: never toggle a selected row off; remembered picks ----
test('skills: the picked row is already a pill -> no click on it (a click would toggle it off)', async () => {
  reset();
  setPicker(true);
  const field = root.add(new El({ 'data-automation-id': 'formField-skills' }));
  const input = field.add(new El({ id: 'skills--skills' })); input.tagName = 'INPUT';
  field.add(new El({ 'data-automation-id': 'selectedItem' }, 'Influencing Without Authority'));
  document.getElementById = () => input;
  let rows = [];
  reply = (c) => {
    if (c.text) input.value = c.text;
    if (c.key === 'Enter') rows = ['Influencing Without Authority', 'Influencing Skills'].map((t) => root.add(new El({ 'data-automation-id': 'promptOption' }, t)));
    if (c.key === 'Escape') { root.kids = root.kids.filter((k) => !rows.includes(k)); rows = []; }
    return {};
  };
  pickReply = () => ({ choice: 'Influencing Without Authority' });
  const r = newReport('myExperience');
  await guard(r, 'Skill: Influence without authority', 'x', () => rulePrompt(r, 'Skill: Influence without authority', 'Skill', 'skills--skills', 'Influence without authority', 'Influence without authority', false));
  assert.equal(sent.filter((c) => c.click).length, 1); // only the click into the search box
  assert.deepEqual(r.ok.at(-1), { field: 'Skill: Influence without authority', why: 'already selected' });
  // next run: the remembered pick short-cuts the search and Haiku entirely
  sent = []; picks = [];
  setChoices({ [`${globalThis.location?.host ?? ''}|skills--skills|influence without authority`]: 'Influencing Without Authority' });
  const r2 = newReport('myExperience');
  await guard(r2, 'Skill: Influence without authority', 'x', () => rulePrompt(r2, 'Skill: Influence without authority', 'Skill', 'skills--skills', 'Influence without authority', 'Influence without authority', false));
  assert.deepEqual([sent, picks, r2.ok.at(-1).why], [[], [], 'already selected: "Influencing Without Authority" (picked earlier)']);
  root.kids.length = 0;
});

// ---- check only ----
test('check only: rules plan instead of acting; click() and input() refuse; zero clicks and keys', async () => {
  reset();
  setDry(true);
  const txt = new El({ id: 'workExperience-7--jobTitle' }); txt.tagName = 'INPUT';
  const f = dateFixture('workExperience-7--startDate');
  const all = [txt, f.mIn, f.mDisp, f.yIn, f.yDisp];
  document.getElementById = (id) => all.find((e) => e.id === id) || null;
  const r = newReport('myExperience');
  await guard(r, 'PwC: Job Title', 'x', () => ruleText(r, 'PwC: Job Title', txt.id, 'Senior Associate'));
  await guard(r, 'PwC: From', '11/2022', () => ruleDate(r, 'PwC: From', f.ids, 11, 2022));
  await guard(r, 'HSG: School', 'x', () => { document.getElementById = () => null; return fillSchool(r, 'HSG: School', 12, HSG); });
  assert.deepEqual(r.plan.map((p) => p.action), ['type "Senior Associate"', 'type 11/2022 (page has empty)']);
  assert.deepEqual(sent, []);
  await assert.rejects(click(txt), /check-only/);
  assert.deepEqual(sent, []);
  setDry(false);
});

// ---- v2.2.7 ----
test('a list left open by another field covers the click target: it is closed (Escape) and the click retried once', async () => {
  reset();
  const f = dateFixture('education-512--lastYearAttended', false);
  const tree = root.add(new El({ 'data-automation-id': 'promptLeafNode' }, 'African-American Studies')); // Field of Study browse list
  pointTarget = tree;
  reply = (c) => { if (c.key === 'Escape') { root.kids = root.kids.filter((k) => k !== tree); pointTarget = null; } return {}; };
  await click(f.yDisp);
  assert.deepEqual(sent.map((c) => (c.click ? 'click' : c.key)), ['Escape', 'click']);
  root.kids.length = 0;
});

test('an open list that Escape does not close: neutral click outside it, then Tab; never an endless retry', async () => {
  reset();
  const btn = new El({ id: 'education-1--degree' });
  const tree = root.add(new El({ 'data-automation-id': 'activeListContainer' }, 'Rows'));
  pointTarget = tree; // stays open whatever happens
  reply = () => ({});
  await assert.rejects(click(btn), /click blocked/);
  const keys = sent.filter((c) => c.key).map((c) => c.key);
  assert.deepEqual(keys, ['Escape', 'Tab']); // the neutral point is also covered in this fake: skipped, then Tab
  assert.equal(sent.filter((c) => c.click).length, 0);
  root.kids.length = 0;
});

test('school: a chip Workday auto-selects on Enter ("IFMA" -> "IFAM Business School") is rejected, removed, and the final chip checked', async () => {
  reset();
  setPicker(true);
  const E = { school: 'IFMA (now SIGMA)', institution: 'x', location: 'Clermont-Ferrand, France', aliases: [], successors: [], doNotConfuse: ['IFAM'] };
  const f = schoolFixture(() => null);
  const autoChip = (t) => { const c = f.wrap.add(new El({ 'data-automation-id': 'selectedItem' }, t)); c.add(new El({ 'data-automation-id': 'DELETE_charm' })); return c; };
  const base = reply;
  reply = (c) => {
    if (c.key === 'Enter' && f.input.value === 'IFMA') { f.queries.push('IFMA'); autoChip('IFAM Business School'); return {}; }
    if (c.key === 'Enter' && f.input.value === 'SIGMA') { f.queries.push('SIGMA'); autoChip('Hochschule Albstadt-Sigmaringen'); return {}; }
    return base(c);
  };
  onClick = () => { if (measured?.attrs?.['data-automation-id'] === 'DELETE_charm') f.wrap.kids = f.wrap.kids.filter((k) => !k.kids.includes(measured)); };
  const r = newReport('myExperience');
  await guard(r, 'IFMA: School', E.school, () => fillSchool(r, 'IFMA: School', 12, E));
  assert.deepEqual(picks, []); // acronym queries: rule only, Haiku never asked about the look-alike
  assert.equal(f.wrap.kids.filter((k) => k.attrs['data-automation-id'] === 'selectedItem').length, 0); // both removed
  assert.match(r.unmatchedOptions[0].stage, /"IFMA" \(auto-selected "IFAM Business School": rejected, removed\), "SIGMA" \(auto-selected "Hochschule Albstadt-Sigmaringen": rejected, removed\)/);
  root.kids.length = 0;
});

test('school: the final chip is asserted: exactly one, equal to the choice, else reported', async () => {
  reset();
  setPicker(true);
  const f = schoolFixture((q) => (q === 'Gallen' ? ['Universität Saint Gallen'] : null));
  const stray = f.wrap.add(new El({ 'data-automation-id': 'selectedItem' }, 'Stray School')); void stray;
  // a stray chip is already there: the step reports "page has" and does not search
  const r0 = newReport('myExperience');
  await guard(r0, 'HSG: School', 'x', () => fillSchool(r0, 'HSG: School', 12, HSG));
  assert.equal(r0.skipped.at(-1).reason, 'page has "Stray School"');
  f.wrap.kids = f.wrap.kids.filter((k) => k !== stray);
  // clean field: the alias row is picked by rule and the final value is reported
  const r = newReport('myExperience');
  await guard(r, 'HSG: School', 'x', () => fillSchool(r, 'HSG: School', 12, { ...HSG, aliases: ['Universität Saint Gallen'] }));
  assert.deepEqual(r.filled, ['HSG: School · final value "Universität Saint Gallen"']);
  root.kids.length = 0;
});

test('a lost debugger session aborts the fill (e.abort) and later input fails fast', async () => {
  reset();
  const el = new El(); pointTarget = el;
  reply = () => ({ error: 'The debugging banner was dismissed, so the fill stopped.', fatal: true });
  await assert.rejects(click(el), (e) => e.abort === true && /banner was dismissed/.test(e.message));
  sent = [];
  await assert.rejects(click(el), /banner was dismissed/);
  assert.deepEqual(sent, []);
});

test('trimHtml redacts values the filler did not type and clips long HTML', () => {
  const html = '<input type="hidden" value="csrf-123"><input value="Zürich"><input value="">';
  assert.equal(W.trimHtml(html, new Set(['Zürich'])), '<input type="hidden" value="[redacted]"><input value="Zürich"><input value="">');
  assert.equal(W.trimHtml('x'.repeat(30), new Set(), 10), `${'x'.repeat(10)}…[+20 chars]`);
});

test('buildDiagnostics keeps failures and every list/prompt field, strips the URL query', () => {
  const traces = [
    { field: 'City', filled: true, stages: [], snapshots: [] },
    { field: 'Postal Code', filled: false, stages: [], snapshots: [] },
    { field: 'Skill: SQL', filled: true, kind: 'prompt', targetId: 'skills--skills', stages: [], snapshots: [] },
  ];
  traces.push({ field: 'IFMA: Field of Study', filled: false, ok: true, reason: 'already selected: "Mechanical Engineering"', stages: [], snapshots: [] },
    { field: 'LinkedIn', filled: false, notAsked: true, reason: 'not asked on this form', stages: [], snapshots: [] });
  const d = W.buildDiagnostics({ version: '2.2.7', url: 'https://roche.wd3.myworkdayjobs.com/x/apply?token=abc#f', zoom: 1, traces, created: 'T', picker: { reachable: false, probeStatus: 403, probeError: null, calls: 0 } });
  assert.equal(d.url, 'https://roche.wd3.myworkdayjobs.com/x/apply');
  assert.deepEqual(d.fields.map((f) => f.field), ['Postal Code', 'Skill: SQL']);
  assert.deepEqual(d.summary, ['filled: City', 'NOT filled: Postal Code', 'filled: Skill: SQL [prompt skills--skills]', 'OK: IFMA: Field of Study (already selected: "Mechanical Engineering")', 'not asked: LinkedIn (not asked on this form)']);
  assert.equal(d.version, '2.2.7');
  assert.deepEqual(d.picker, { reachable: false, probeStatus: 403, probeError: null, calls: 0 });
  assert.equal(d.input, 'trusted (chrome.debugger)');
  assert.equal(d.attach, null);
});
