// SPIKE RESULTS: pending (engine built with per-primitive verify + fallback; see controller ledger)
//
// Workday in-page fill engine. Classic script, one IIFE, injected after ats/workday.js
// into the ISOLATED world by sidebar.js. Fills the current step only and returns a Report.
// All clicks and keystrokes are trusted input replayed by sidebar.js through chrome.debugger (see input()).
// It never clicks Next / Save and Continue / Submit and never deletes a block (click() refuses them).
//
// Add-button strategy: all Add / Add Another buttons share data-automation-id "add-button".
// A button belongs to a section when its aria-label + text matches map.<section>.addLabel,
// else when the nearest heading (h2-h4 / role=heading) BEFORE it in document order matches
// (section heading "Work Experience" / "Education", or block heading "Work Experience 3").
// clickAdd then proves it by the blockNumbers diff of that section's prefix.
(function () {
  const W = globalThis.CareerOpsWorkday;
  const M = W.map;
  const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const byId = (id) => document.getElementById(id);
  const visible = (el) => el.getClientRects().length > 0;
  const auto = (id) => `[data-automation-id="${id}"]`;
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));

  // Wait budgets (ms). Tests shrink them through _test.timing; the live fill uses these.
  const T = { results: 5000, settle: 2000, emptyStable: 2000, chip: 2000, close: 1000, schoolBudget: 90000, fillBudget: 600000, poll: 100 };
  let fillDeadline = Infinity; // set by run(): every input() past it aborts the fill with a reason

  async function waitFor(pred, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) { // bounded by ms
      const v = pred();
      if (v) return v;
      if (Date.now() >= end) return null;
      await sleep(T.poll);
    }
  }

  // ---- trusted input ----
  // Workday ignores synthetic (isTrusted=false) events, so every click and keystroke goes through the side
  // panel, which holds a chrome.debugger session on this tab and replays it as real input (CDP Input.*).
  // A dead panel/session aborts the whole fill (e.abort) instead of failing every field one by one.
  let aborted = null;
  let dry = false; // "Check only": detection, matching and read-back only; input()/click() refuse, rules plan instead
  let synth = false; // the panel could not get trusted input (debugger attach refused): standard events instead
  async function input(req) {
    if (dry) throw new Error('check-only: input refused'); // safety net: a rule that forgot its would() never acts
    if (aborted) throw aborted;
    if (Date.now() > fillDeadline) { aborted = Object.assign(new Error(`fill time budget (${Math.round(T.fillBudget / 60000)} min) reached: stopped`), { abort: true }); throw aborted; }
    let res;
    try { res = await chrome.runtime.sendMessage({ cdp: req }); } catch (e) { res = { error: `side panel unreachable (${e.message}); reopen it`, fatal: true }; }
    if (!res) res = { error: 'side panel did not answer; reopen it and click Fill again', fatal: true };
    if (res.error) {
      const e = new Error(res.error);
      if (res.fatal) { e.abort = true; aborted = e; }
      throw e;
    }
    if (res.synthetic) { synth = true; synthetic(req); }
  }

  // Fallback input: the pre-2.1.1 untrusted DOM events (focus/click, execCommand insertText, keydown/keyup,
  // blur). Workday ignores some of these, so a field can stay uncommitted; setText/listbox report it as such.
  const NAMED_KEYS = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowDown: 40 };
  const isEditable = (el) => !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName);
  function nativeSet(el, v) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  }
  function insert(el, t) {
    if (document.execCommand('insertText', false, t)) return;
    nativeSet(el, el.selectionStart === 0 && el.selectionEnd === el.value.length ? t : el.value + t); // replaces a full selection
    fire(el, 'input');
  }
  function synthKey(el, k) {
    const keyCode = NAMED_KEYS[k] ?? k.toUpperCase().charCodeAt(0);
    for (const type of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, { key: k, code: k in NAMED_KEYS ? k : '', keyCode, which: keyCode, bubbles: true }));
  }
  function synthetic(req) {
    const el = document.activeElement || document.body;
    if (req.click) {
      const t = document.elementFromPoint(req.click[0], req.click[1]);
      if (!t) return;
      const at = { clientX: req.click[0], clientY: req.click[1], bubbles: true, cancelable: true, view: window };
      for (const type of ['mousedown', 'mouseup']) t.dispatchEvent(new MouseEvent(type, at));
      t.closest('input, textarea, select, button, [tabindex]')?.focus();
      t.click();
    } else if (req.text != null) { if (isEditable(el)) insert(el, String(req.text)); }
    else if (req.keys != null) { for (const ch of String(req.keys)) { synthKey(el, ch); if (isEditable(el)) insert(el, ch); } }
    else if (req.key) {
      synthKey(el, req.key);
      if (req.key === 'Backspace' && isEditable(el) && !document.execCommand('delete')) { nativeSet(el, ''); fire(el, 'input'); }
      if (req.key === 'Tab' && isEditable(el)) { fire(el, 'change'); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); el.blur(); }
    }
  }
  const centre = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; };
  const press = (k) => { log('key', { key: k }); return input({ key: k }); };
  const describe = (n) => !n ? 'nothing' : `<${n.tagName?.toLowerCase()}${n.id ? '#' + n.id : ''}${n.getAttribute?.('data-automation-id') ? ` ${n.getAttribute('data-automation-id')}` : ''}> "${(n.textContent || '').trim().slice(0, 40)}"`;

  // ---- diagnostics: per-field trace (stages + DOM snapshots), built into JSON by W.buildDiagnostics ----
  const T0 = Date.now();
  const typed = new Set(); // values this filler typed: the only input values snapshots keep
  const traces = [];
  let cur = null; // trace of the field guard() is filling
  const log = (stage, data = {}) => { if (cur) cur.stages.push({ t: Date.now() - T0, stage, ...data }); };
  const POPUPS = '[role="listbox"], [data-automation-id*="prompt"], [data-automation-id*="popup" i], [data-automation-id="menuItem"], [role="option"], [role="dialog"], [aria-expanded="true"]';
  function snapshot(why, field, point) {
    if (!cur) return;
    const html = (e, max) => (e ? W.trimHtml(e.outerHTML, typed, max) : null);
    const linked = field ? ['aria-controls', 'aria-owns', 'aria-activedescendant'].map((a) => field.getAttribute(a) && byId(field.getAttribute(a))).filter(Boolean) : [];
    const cands = [...new Set([...linked, ...[...document.querySelectorAll(POPUPS)].filter(visible)])];
    const tops = cands.filter((e) => !cands.some((o) => o !== e && o.contains(e))); // outermost only
    const under = point && document.elementFromPoint(point[0], point[1]);
    const count = (sel) => document.querySelectorAll(sel).length;
    cur.snapshots.push({
      t: Date.now() - T0, why, point: point || null,
      wrapper: field ? html(wrapperOf(field)) : null,
      popups: tops.slice(0, 4).map((e) => ({ what: describe(e), html: html(e) })),
      activeElement: { what: describe(document.activeElement), html: html(document.activeElement, 2000) },
      underPoint: under ? { what: describe(under), html: html(under, 2000) } : null,
      automationIds: [...new Set([...document.querySelectorAll('[data-automation-id]')].map((e) => e.getAttribute('data-automation-id')))].sort(),
      counts: Object.fromEntries(['[data-automation-id="promptOption"]', '[data-automation-id="promptLeafNode"]', '[data-automation-id="menuItem"]', '[role="option"]', '[data-automation-id="selectedItem"]'].map((q) => [q, count(q)])),
      iframes: count('iframe'),
      env: { devicePixelRatio: window.devicePixelRatio, viewport: [window.innerWidth, window.innerHeight], scroll: [window.scrollX, window.scrollY] },
    });
  }

  // Refuses anything that could leave the step or submit. Nothing here should ever hit it.
  const FORBIDDEN = /^(next|submit|save and continue|continue|apply|delete|remove)\b/i;
  function refuse(el) {
    const a = el.getAttribute('data-automation-id') || '';
    const label = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.trim();
    if (M.never.includes(a) || a === M.upload.remove || (el.tagName === 'BUTTON' && FORBIDDEN.test(label))) {
      throw new Error(`refused to click "${label || a}"`);
    }
  }

  // Trusted click at the target's centre. Coordinates are re-measured right before the click, the point is
  // checked with elementFromPoint (scroll + retry if something covers it), and a capture listener proves where
  // the real mousedown landed. Errors carry the stage: "click blocked" / "click not delivered" / "click landed on".
  // Password managers open an autofill menu over a field as soon as it gets real focus. Opt every field out
  // before each click (React re-renders and new blocks/popups drop or lack the attributes). Left in place:
  // Workday ignores unknown data-* attributes and they are not submitted with the form.
  const OPT_OUT = { 'data-form-type': 'other', 'data-lpignore': 'true', 'data-1p-ignore': 'true' }; // Dashlane, LastPass, 1Password
  function optOutAutofill() {
    for (const f of document.querySelectorAll('input, textarea, select')) {
      for (const [a, v] of Object.entries(OPT_OUT)) if (f.getAttribute(a) !== v) f.setAttribute(a, v);
    }
  }

  // An overlay injected by another extension (password manager etc.), never Workday's own UI: Workday's popups
  // and portals carry data-automation-id / listbox roles, so anything holding or inside those is never foreign.
  const EXT_HINT = /dashlane|1password|onepassword|lastpass|bitwarden|keeper|nordpass|protonpass|roboform|enpass/i;
  function foreignOverlay(n) {
    if (!n || n === document.body || n === document.documentElement) return null;
    let host = n;
    while (host.parentElement && host.parentElement !== document.body && host.parentElement !== document.documentElement) host = host.parentElement;
    const own = '[data-automation-id], [role="listbox"], [role="option"], [role="dialog"]';
    const isOwn = (e) => !!(e.matches?.(own) || e.querySelector?.(own) || e.parentElement?.closest?.('[role="listbox"], [role="option"]'));
    const looks = (e) => /^(chrome|moz)-extension:/.test(e.getAttribute?.('src') || '')
      || [...(e.attributes || [])].some((a) => EXT_HINT.test(a.name) || EXT_HINT.test(a.value))
      || (e.tagName?.includes('-') && !!e.shadowRoot);
    for (let e = n; e; e = e.parentElement) {
      if (looks(e)) return !isOwn(host) ? host : !isOwn(e) ? e : null; // whole injected layer, else just the injected node
      if (e === host) break;
    }
    return null;
  }

  async function click(el) {
    if (dry) throw new Error('check-only: click refused');
    refuse(el);
    if (!el.isConnected) throw new Error(`click target detached (list re-rendered): ${describe(el)}`);
    optOutAutofill(); // sets attributes only where missing, so an open prompt input is not touched again
    const target = el.getClientRects().length || !el.labels?.[0] ? el : el.labels[0]; // hidden radio/checkbox: click its label
    // Date segments: Workday's "MM"/"YYYY" <div id="…-display"> covers its own <input id="…-input">; a hit on it is the field.
    const stem = (n) => (n?.id || '').replace(/-(input|display)$/, '');
    const inside = (n) => !!n && (target.contains(n) || el.contains(n) || (n.contains(target) && n !== document.body && n !== document.documentElement)
      || (/-input$/.test(el.id || '') && stem(n) === stem(el)));
    let hit = null, closedOnce = false;
    for (let i = 0; i < 4; i++) { // at most 4 attempts
      // Scroll only when off-screen or under the sticky header/footer: a page scroll can close an open popup.
      const r0 = target.getBoundingClientRect();
      if (i > 0 || r0.top < 80 || r0.bottom > window.innerHeight - 80) { target.scrollIntoView({ block: 'center', behavior: 'instant' }); await sleep(150); }
      const b = target.getBoundingClientRect();
      const x = b.left + b.width / 2, y = b.top + b.height / 2;
      hit = document.elementFromPoint(x, y);
      if (!inside(hit) && isEditable(el) && hit && wrapperOf(el).contains(hit)) {
        // The field's own parts (multiselect pills) sit over the input's centre: focus it by script instead.
        log('focus by script', { target: describe(el), cover: describe(hit) });
        el.focus();
        return;
      }
      if (!inside(hit) && !closedOnce && openListOf(hit)) {
        // A Workday list left open by another field (live 2026-12-16: Field of Study's browse tree over the To year).
        closedOnce = true;
        log('click point covered by an open list', { target: describe(el), under: describe(hit) });
        await closeOpenLists(el);
        continue;
      }
      if (!inside(hit)) {
        // Hide (not Escape: that would also close Workday's own popup) and retry.
        const host = foreignOverlay(hit);
        log('click point covered', { target: describe(el), under: describe(hit), hiding: host ? describe(host) : null });
        if (host) host.style.setProperty('display', 'none', 'important');
        continue;
      }
      let landed = null;
      const spy = (e) => { if (e.isTrusted || synth) landed = e.target; };
      window.addEventListener('mousedown', spy, true);
      try { await input({ click: [Math.round(x), Math.round(y)] }); } finally { window.removeEventListener('mousedown', spy, true); }
      log('click', { target: describe(el), point: [Math.round(x), Math.round(y)], landed: describe(landed) });
      if (!landed) throw new Error(`click not delivered at ${Math.round(x)},${Math.round(y)} (page zoom not 100%?)`);
      if (!inside(landed)) throw new Error(`click landed on another element: ${describe(landed)}`);
      if (isEditable(el) && document.activeElement !== el) el.focus(); // a click on a date segment's cover div may not focus its input
      return;
    }
    throw new Error(foreignOverlay(hit)
      ? `click blocked by password-manager/extension overlay ${describe(foreignOverlay(hit))} (hiding it did not help) over ${describe(el)}`
      : `click blocked: ${describe(hit)} covers ${describe(el)}`);
  }

  // Workday lists (search results, browse trees, dropdowns). One that does not hold `keep` is closed by: Escape, then a
  // click on a neutral point outside every open list, then Tab; each step is checked. Never throws.
  const LISTS = '[data-automation-id="activeListContainer"], [data-automation-id="promptLeafNode"], [role="listbox"]:not([data-automation-id="selectedItemList"])';
  const openListOf = (n) => n?.closest?.(LISTS) || null;
  const openLists = (keep) => [...document.querySelectorAll(LISTS)].filter((p) => visible(p) && !p.closest('[data-automation-id="selectedItemList"]') && !(keep && (p.contains(keep) || keep.contains?.(p))));
  async function closeOpenLists(keep = null) {
    if (!openLists(keep).length) return true;
    const gone = () => waitFor(() => !openLists(keep).length, T.close);
    await press('Escape');
    if (await gone()) { log('open list closed', { by: 'Escape' }); return true; }
    const boxes = openLists(keep).map((p) => p.getBoundingClientRect());
    const outside = (x, y) => boxes.every((b) => x < b.left || x > b.right || y < b.top || y > b.bottom);
    const heading = document.querySelector('[data-automation-id="jobTitleHeading"], h2');
    const cands = [heading && centre(heading), [8, Math.round(window.innerHeight / 2)], [Math.round(window.innerWidth - 8), Math.round(window.innerHeight / 2)]].filter(Boolean);
    for (const [x, y] of cands) {
      const n = document.elementFromPoint(x, y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !outside(x, y) || !n || openListOf(n)
        || n.closest?.('a, button, input, select, textarea, label, [role="button"], [role="option"], [tabindex]')) continue; // only an inert point
      await input({ click: [x, y] });
      if (await gone()) { log('open list closed', { by: 'neutral click', point: [x, y] }); return true; }
      break;
    }
    await press('Tab');
    if (await gone()) { log('open list closed', { by: 'Tab' }); return true; }
    log('open list still open', { left: openLists(keep).length });
    return false;
  }

  // Trusted click into the field, replace its content with real typing, leave with a real Tab (Workday commits
  // on blur). Returns '' when committed, else the reason. { keys: true } types key by key (date segments listen
  // for keydown); { leave: false } keeps focus (prompt search needs Enter next).
  async function setText(el, value, ok = (v) => norm(v) === norm(value), { leave = true, keys = false } = {}) {
    const want = String(value);
    await click(el);
    if (el.value) el.select();
    if (want === '') { if (el.value) await press('Backspace'); }
    else { typed.add(want); log('insert', { text: want, keys }); await input(keys ? { keys: want } : { text: want }); }
    log('value after insert', { value: typed.has(el.value) ? el.value : '[not typed by filler]' });
    if (leave) await press('Tab');
    await sleep(200);
    let why = '';
    if (!ok(el.value)) why = `value not committed: field shows "${el.value}"`;
    else if (leave && el.getAttribute('aria-invalid') === 'true') why = 'value not committed: Workday flags the field invalid after leaving it';
    if (why) snapshot(why, el);
    return why;
  }

  // Month typed as two digits; Workday reads "05" back as "5", hence Number() compare.
  // Date segments (measured live on Roche 2026-12-16): the real inputs "…-dateSectionMonth-input" / "…-Year-input" are 0x0
  // spinbuttons; the visible boxes are "…-display" divs, month LEFT of year. The group's centre lies on the YEAR box,
  // so clicking it typed the month into the year ("11" -> 2011). Click the segment's own display, check that its input
  // has focus, type. MM + YYYY typed in one go after the month click auto-advances and overwrites; Tab commits.
  // Read-back: value / aria-valuenow, not zero-padded ("6"); empty = "" (aria-valuetext "MM"/"YYYY").
  const displayOf = (el) => (el?.id ? byId(el.id.replace(/-input$/, '-display')) : null);
  function segValue(el) {
    if (!el) return '';
    const raw = String(el.getAttribute('aria-valuenow') || el.value || '').trim();
    return /^\d+$/.test(raw) ? Number(raw) : '';
  }
  async function focusSegment(el) {
    const disp = displayOf(el);
    for (let i = 0; i < 2 && document.activeElement !== el; i++) {
      await click(disp || el);
      await sleep(150);
    }
    log('segment focus', { want: el.id, active: describe(document.activeElement) });
    return document.activeElement === el ? '' : `focus went to ${describe(document.activeElement)}, not ${el.id}: nothing typed`;
  }
  async function setDate(monthEl, yearEl, month, year) {
    const first = monthEl && month != null ? monthEl : yearEl;
    const why = await focusSegment(first);
    if (why) return why;
    const text = (first === monthEl ? String(month).padStart(2, '0') : '') + String(year);
    typed.add(text);
    log('insert', { text, keys: true });
    await input({ keys: text });
    await press('Tab');
    await sleep(300);
    const gotM = first === monthEl ? segValue(monthEl) : null, gotY = segValue(yearEl);
    log('date shown', { month: gotM, year: gotY });
    if (gotM !== null && gotM !== month) { snapshot('month not committed', monthEl); return `month not committed: field shows "${gotM || 'MM'}"`; }
    if (gotY !== year) { snapshot('year not committed', yearEl); return `year not committed: field shows "${gotY || 'YYYY'}"`; }
    return '';
  }

  async function setCheckbox(el, checked) {
    if (el.checked === checked) return true;
    await click(el);
    await sleep(200);
    return el.checked === checked;
  }

  const radioLabel = (r) => (r.labels?.[0]?.textContent || r.getAttribute('aria-label') || r.value || '').trim();
  const radios = (name) => [...document.querySelectorAll(`input[type="radio"][name="${name}"]`)];

  async function setRadio(name, labelText) {
    const r = radios(name).find((x) => norm(radioLabel(x)) === norm(labelText));
    if (!r) return false;
    if (r.checked) return true;
    await click(r);
    await sleep(200);
    return r.checked;
  }

  // ---- Haiku picker: asked (through the side panel and the local helper) only after the rule-based match found
  // nothing. Off unless the side panel saw the helper up at fill start. Returns the chosen option text or null.
  let pickerOn = false;
  async function askHaiku(kind, wanted, options, context = '') {
    log('ask Haiku', { kind, wanted, options: options.length, context });
    let res;
    try { res = await chrome.runtime.sendMessage({ pick: { kind, field: cur?.field || '', wanted: String(wanted), options, context } }); } catch (e) { res = { choice: null, reason: e.message }; }
    const choice = res && options.includes(res.choice) ? res.choice : null; // the helper checks this too
    log('Haiku answer', { choice, reason: res?.reason || 'no answer' });
    return choice;
  }

  // ---- listbox (button opening [role=option]s) ----
  const btnText = (b) => (b.textContent || '').trim();
  const isPlaceholder = (t) => t === '' || /^select\b/i.test(t); // ponytail: English placeholder only; other tenant languages report "page has"
  function openOptions(btn) {
    const lb = btn.getAttribute('aria-controls') && byId(btn.getAttribute('aria-controls'));
    return [...(lb || document).querySelectorAll(M.listboxOption)].filter(visible);
  }
  const optText = (o) => (o.textContent || '').trim();
  async function closePopup() {
    await press('Escape');
    await sleep(200);
  }

  // Result { ok, options, matched?, stage? }; stage says where it stopped.
  async function selectListbox(buttonId, text, pick = (o) => W.pickOption(o, text), desc = `"${text}"`, askAs = text, kind = 'listbox') {
    const btn = byId(buttonId);
    if (cur) Object.assign(cur, { kind: 'listbox', targetId: buttonId });
    if (!btn) return { ok: false, options: [], stage: 'not found' };
    if (norm(btnText(btn)) === norm(text)) return { ok: true, options: [] };
    const open = async () => { await click(btn); return (await waitFor(() => { const o = openOptions(btn); return o.length ? o : null; }, 3000)) || []; };
    let opts = await open();
    log('popup', { options: opts.length });
    if (!opts.length) { snapshot('popup never opened', btn); return { ok: false, options: [], stage: 'popup never opened (no [role=option] appeared within 3 s)' }; }
    let hit = pick(opts.map(optText));
    if (!hit) {
      // Virtualised list: type-ahead the first letters (keys go to the focused, open listbox), then re-read.
      await input({ keys: String(text).slice(0, 3) });
      await sleep(400);
      opts = openOptions(btn);
      hit = pick(opts.map(optText));
    }
    const options = opts.map(optText);
    let haiku = null;
    if (!hit && pickerOn) {
      haiku = await askHaiku(kind, askAs, options.filter((o) => !isPlaceholder(o) && !(kind === 'school' && OTHER.test(o))));
      if (haiku) { hit = haiku; if (!openOptions(btn).length) await open(); }
    }
    if (!hit) { snapshot('option not found', btn); await closePopup(); return { ok: false, options, stage: `no option matched ${desc} in the open list${pickerOn ? ' (Haiku: no equivalent)' : ''}` }; }
    const opt = openOptions(btn).find((o) => optText(o) === hit) || opts.find((o) => optText(o) === hit);
    snapshot('before option click', btn, centre(opt));
    await click(opt);
    if (await waitFor(() => norm(btnText(btn)) === norm(hit), 1500)) return { ok: true, options, matched: hit, haiku: !!haiku };
    // Fallback (worked live 2026-10-18): reopen if closed, type the option + Enter.
    if (!openOptions(btn).length) await open();
    await input({ keys: hit });
    await press('Enter');
    const ok = !!(await waitFor(() => norm(btnText(btn)) === norm(hit), 1500));
    if (!ok) { snapshot('value not committed', btn); await closePopup(); }
    return { ok, options, matched: hit, haiku: !!haiku, stage: ok ? undefined : `value not committed: option clicked, then typed + Enter, button still shows "${btnText(btn)}"` };
  }

  // ---- prompt search (type, Enter, pick promptOption, chip) ----
  const wrapperOf = (el) => el.closest('[data-automation-id^="formField-"]') || el.parentElement?.parentElement || el;
  const chips = (input) => [...wrapperOf(input).querySelectorAll(auto(M.prompt.chip))].map((c) => (c.textContent || '').trim());
  // Selected pills carry a <p data-automation-id="promptOption"> label too (live Roche 2026-12-16): those are not results.
  const inPill = (n) => { for (; n; n = n.parentElement) if (n.getAttribute?.('data-automation-id') === M.prompt.chip) return true; return false; };
  // "No Items." is Workday's empty-list row (live Roche 2026-12-16: shown by the click into the box, read as the result).
  const PLACEHOLDER = /^(no items\.?|no results\.?|loading\b.*|searching\b.*)$/i;
  const promptOpts = () => [...document.querySelectorAll(auto(M.prompt.option))].filter((o) => visible(o) && !inPill(o) && !PLACEHOLDER.test(optText(o)));
  const placeholderShown = () => [...document.querySelectorAll(auto(M.prompt.option))].some((o) => visible(o) && !inPill(o) && PLACEHOLDER.test(optText(o)));
  // Close a prompt's result list and check it is gone: Escape, else a trusted click on the field's own label.
  async function closeResults(input) {
    if (!promptOpts().length) return;
    await closePopup();
    if (await waitFor(() => !promptOpts().length, T.close)) return;
    // Escape failed (live: focus sits in Workday's activeListContainer) and the list can cover the field's label:
    // click something outside the list (the label if uncovered, else the page's job title heading), then Tab out.
    for (const [what, el] of [['label', wrapperOf(input).querySelector('label')], ['heading', document.querySelector('[data-automation-id="jobTitleHeading"], h2')]]) {
      if (!el || !promptOpts().length) continue;
      log(`close list: click ${what}`);
      await click(el).catch((e) => log('close list failed', { what, message: e.message }));
      if (await waitFor(() => !promptOpts().length, T.close)) return;
    }
    if (promptOpts().length) { log('close list: Tab out'); input.focus(); await press('Tab'); await waitFor(() => !promptOpts().length, T.close); }
    if (promptOpts().length) log('result list still open', { left: promptOpts().length });
    else log('result list closed');
  }

  // Resolves { opts } (result list), { chip } (Enter auto-selected a unique result) or { why } (text did not stick).
  async function search(input, query) {
    await closeResults(input);
    // A list Escape did not close (seen live 2026-12-16: an earlier field's results read as this field's) is not ours.
    const stale = new Set(promptOpts());
    const live = () => promptOpts().filter((o) => !stale.has(o));
    const before = chips(input);
    const why = await setText(input, query, undefined, { leave: false });
    if (why) return { why };
    await press('Enter');
    const tEnter = Date.now();
    let emptySince = null; // "No Items." alone this long = Workday's answer, not a loading state (measured: real rows came at ~1.1 s)
    const got = (await waitFor(() => {
      const o = live();
      if (o.length) return { opts: o };
      const fresh = chips(input).find((c) => !before.includes(c));
      if (fresh) return { chip: fresh };
      if (!placeholderShown()) { emptySince = null; return null; }
      emptySince ??= Date.now();
      return Date.now() - emptySince >= T.emptyStable ? { opts: [], empty: true } : null;
    }, T.results)) || { opts: [] };
    // Results can stream in / re-render after the first row: wait until the count is stable, then re-read.
    if (got.opts?.length) { let n = -1; await waitFor(() => { const m = live().length; const same = m === n; n = m; return same; }, T.settle); got.opts = live(); }
    log('after Enter', { query, waitedMs: Date.now() - tEnter, placeholder: placeholderShown(), results: got.opts?.length ?? 0, stale: stale.size, chip: got.chip || null, texts: (got.opts || []).slice(0, 15).map(optText) });
    return got;
  }

  // Result { ok, options, matched?, stage? }.
  // Remove a chip: its own x, else Backspace in the box (Workday: "press delete to clear value"); verified gone.
  async function removeChip(input, text) {
    const has = () => chips(input).some((c) => norm(c) === norm(text));
    const pill = [...wrapperOf(input).querySelectorAll(auto(M.prompt.chip))].find((c) => norm((c.textContent || '').trim()) === norm(text));
    const x = pill?.querySelector('[data-automation-id="DELETE_charm"]');
    if (x) { await click(x).catch((e) => log('remove chip failed', { message: e.message })); if (await waitFor(() => !has(), T.chip)) { log('chip removed', { chip: text, by: 'x' }); return true; } }
    input.focus();
    await press('Backspace');
    const ok = !!(await waitFor(() => !has(), T.chip));
    log(ok ? 'chip removed' : 'chip NOT removed', { chip: text, by: 'Backspace' });
    return ok;
  }

  // more: further queries [{ q, rule }] tried in order while a search returns no rows (default: one shorter query).
  // kind goes to the Haiku picker ('school' has its own equivalence rule there).
  const OTHER = /^(other|others|not listed|not available|none of the above)\b/i;
  // Remembered picks (side panel localStorage via run opts): host + field (block number stripped) + wanted.
  let choices = {};
  const choiceKey = (inputId, wanted) => `${globalThis.location?.host ?? ""}|${String(inputId).replace(/-\d+--/, '--')}|${norm(wanted)}`;
  async function promptSelect(inputId, query, exact, { more = null, kind = 'prompt', context = '', allowOther = false, report = null, pick = null, exclude = [] } = {}) {
    const el0 = byId(inputId);
    if (cur) Object.assign(cur, { kind: 'prompt', targetId: inputId });
    if (!el0) return { ok: false, options: [], stage: 'not found' };
    if (chips(el0).some((c) => norm(c) === norm(exact))) return { ok: true, options: [], already: true };
    const hasChip = (t) => chips(el0).some((c) => norm(c) === norm(t));
    // Excluded (do_not_confuse / held successors): equal, or an excluded acronym standing as a word ("IFAM Business School").
    const isExcluded = (o) => exclude.some((x) => norm(x) === norm(o) || (/^[A-Z]{2,6}$/.test(x) && new RegExp(`\\b${x}\\b`).test(o)));
    // Workday auto-selects a search's only result as a chip, with no list (live 2026-12-16: "IFMA" -> "IFAM Business
    // School"). Kept only if the rule / alias policy or Haiku accepts it; otherwise removed at once and checked gone.
    async function judgeChip(input, chip, q) {
      const excluded = isExcluded(chip) || (OTHER.test(chip) && !allowOther);
      let ok = !excluded && !!(pick ? pick([chip]) : W.pickOption([chip], exact));
      let haiku = false;
      const acronymQuery = /^[A-Z]{2,6}$/.test(q); // an acronym's single hit is a look-alike more often than not: rule only
      if (!ok && !excluded && pickerOn && !acronymQuery) ok = haiku = !!(await askHaiku(kind, exact, [chip], context));
      log('auto-selected chip', { chip, query: q, accepted: ok, haiku });
      if (ok) { if (report) report.choices[choiceKey(inputId, exact)] = chip; return { ok: true, options: [chip], matched: chip, haiku }; }
      const gone = await removeChip(input, chip);
      return { ok: false, options: [chip], stage: `Enter auto-selected "${chip}"${gone ? ': rejected and removed' : ': rejected, and it could NOT be removed: clear it by hand'}`, removedChip: gone, badChip: !gone && chip };
    }
    const s = await search(el0, query);
    if (s.why) return { ok: false, options: [], stage: `search text not accepted: ${s.why}` };
    // ponytail: a wrong auto-selected chip is reported (options = [chip]) but not removed; the user fixes it.
    if (s.chip) return judgeChip(el0, s.chip, query);
    let opts = s.opts;
    let hit = pick ? pick(opts.map(optText)) : W.pickOption(opts.map(optText), exact);
    const tried = [];
    if (!hit && !opts.length) {
      // Workday matches its own names, and a slow first search can come back empty: try the next query(ies),
      // stopping at the first that returns rows. Skills: once, with the first two words.
      for (const { q, rule } of more ?? [{ q: W.shorterQuery(query), rule: true }]) {
        tried.push(q);
        const s2 = await search(el0, q);
        if (s2.why) return { ok: false, options: [], stage: `search text not accepted: ${s2.why}` };
        if (s2.chip) return judgeChip(el0, s2.chip, q);
        opts = s2.opts || [];
        if (!opts.length) continue;
        hit = W.pickOption(opts.map(optText), exact) ?? (rule && q !== query ? W.pickOption(opts.map(optText), q) : null);
        break;
      }
    }
    if (hit && OTHER.test(hit) && !allowOther) hit = null; // an "Other" catch-all is the user's call, never picked by rule
    // Best list = the first that had rows; nothing listed -> nothing to ask about. "Other" rows are not offered.
    let haiku = null;
    const real = opts.filter((o) => !OTHER.test(optText(o)) && !isExcluded(optText(o))); // do_not_confuse never offered
    if (!hit && real.length && pickerOn) haiku = hit = await askHaiku(kind, exact, real.map(optText), context);
    if (hit && hasChip(hit)) { // clicking a selected row toggles it OFF (seen live 2026-12-16): leave it
      log('already a pill', { option: hit });
      await closeResults(el0);
      if (report) report.choices[choiceKey(inputId, exact)] = hit;
      return { ok: true, options: opts.map(optText), matched: hit, already: true };
    }
    if (hit) {
      const options = opts.map(optText);
      const pillsBefore = chips(el0).length;
      let el = promptOpts().find((o) => optText(o) === hit) || opts.find((o) => optText(o) === hit); // fresh node
      snapshot('before option click', el0, centre(el));
      await click(el);
      let ok = !!(await waitFor(() => hasChip(hit), T.chip));
      log('pills', { before: pillsBefore, after: chips(el0).length, chip: ok });
      // Nested level: the click opened a sub-list (category) holding the same exact text.
      if (!ok) {
        const sub = promptOpts().find((o) => o !== el && norm(optText(o)) === norm(hit));
        if (sub) { el = sub; await click(sub); ok = !!(await waitFor(() => hasChip(hit), T.chip)); }
      }
      if (!ok && el.isConnected) {
        // Multiselect rows: the checkbox/label is usually a sibling of promptOption inside the leaf row.
        const row = el.closest('[data-automation-id="promptLeafNode"]') || el.parentElement || el;
        const radio = row.querySelector('input[type="radio"], input[type="checkbox"]') || row.querySelector('label');
        if (radio) { await click(radio); ok = !!(await waitFor(() => hasChip(hit), T.chip)); }
      }
      let stage;
      if (!ok) {
        const ticked = el.isConnected && el.querySelector('input:checked, [aria-checked="true"], [aria-selected="true"]');
        snapshot('no chip after option click', el0);
        stage = ticked ? `option "${hit}" ticked, but no chip found next to the field` : `value not committed: option "${hit}" clicked (click landed on it), no chip appeared`;
      }
      await closeResults(el0);
      if (ok && report) report.choices[choiceKey(inputId, exact)] = hit;
      return { ok, options, matched: hit, haiku: !!haiku, stage };
    }
    const options = opts.map(optText);
    const also = tried.length ? ` (also tried ${tried.map((q) => `"${q}"`).join(', ')})` : '';
    const haikuNote = pickerOn && real.length ? ' (Haiku: no equivalent)' : '';
    const otherNote = options.some((o) => OTHER.test(o)) ? `; "${options.find((o) => OTHER.test(o))}" available` : '';
    const what = kind === 'school' ? 'no school matched' : `no option matched "${exact}" in the results`;
    const stage = options.length ? `${what}${also}${haikuNote}${otherNote}` : `no option matched "${query}"${also}: Workday returned no items`;
    snapshot(stage, el0);
    await closeResults(el0);
    await setText(el0, '').catch(() => {});
    return { ok: false, options, stage };
  }

  // ---- uploads ----
  const deleteBtn = (name) => [...document.querySelectorAll(auto(M.upload.remove))].find((b) => b.getAttribute('aria-label') === `Delete ${name}`);
  function toFile({ name, type, base64 }) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type: type || 'application/pdf' });
  }
  const uploadInput = () => document.querySelector(`${auto(M.upload.zone)} input[type="file"]${auto(M.upload.input)}`);

  // Returns per file 'already' | 'uploaded' | 'failed'.
  async function upload(input, files) {
    const out = {};
    for (const f of files) {
      if (deleteBtn(f.name)) { out[f.name] = 'already'; continue; }
      const el = input?.isConnected ? input : uploadInput();
      if (!el) { out[f.name] = 'failed'; continue; }
      const dt = new DataTransfer();
      dt.items.add(toFile(f));
      el.files = dt.files;
      fire(el, 'input'); fire(el, 'change');
      out[f.name] = (await waitFor(() => deleteBtn(f.name), 15000)) ? 'uploaded' : 'failed';
    }
    return out;
  }

  // ---- add buttons ----
  const HEADINGS = 'h2, h3, h4, [role="heading"]';
  function headingBefore(el) {
    let last = '';
    for (const h of document.querySelectorAll(HEADINGS)) {
      if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) last = h.textContent || '';
      else break;
    }
    return last;
  }
  const allIds = () => [...document.querySelectorAll('[id]')].map((e) => e.id);

  async function clickAdd(section) {
    const cfg = M[section];
    const buttons = [...document.querySelectorAll(auto(M.addButton))].filter(visible);
    const btn = buttons.find((b) => cfg.addLabel.test(`${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`))
      || buttons.find((b) => cfg.addLabel.test(headingBefore(b)));
    if (!btn) return null;
    const before = W.blockNumbers(allIds(), cfg.prefix);
    await click(btn);
    return waitFor(() => W.blockNumbers(allIds(), cfg.prefix).find((n) => !before.includes(n)) ?? null, 4000);
  }

  // ---- fill rules + report ----
  const NOT_ASKED = 'not asked on this form'; // the tenant's form has no such field: not a failure
  function newReport(step) { return { step, filled: [], ok: [], skipped: [], unmatchedOptions: [], plan: [], choices: {}, seen: new Set() }; }
  // Already in the wanted state (or holds what the match policy would pick): counted OK, not filled, not failed.
  const okAs = (r, field, why) => { r.ok.push({ field, why }); };
  // Check-only: record what would be done and stop the rule (returns true); a normal run continues (false).
  const would = (r, field, action) => { if (!dry) return false; r.plan.push({ field, action }); log('would', { action }); return true; };

  async function guard(r, field, wanted, fn) {
    const prev = cur, before = r.filled.length, skippedBefore = r.skipped.length, okBefore = r.ok.length, unBefore = r.unmatchedOptions.length;
    const t = cur = { field, wanted: String(wanted ?? ''), stages: [], snapshots: [] };
    try { await fn(); } catch (e) {
      log('error', { message: e.message });
      snapshot(`error: ${e.message}`, t.targetId && byId(t.targetId));
      if (e.abort) throw e;
      r.skipped.push({ field, wanted: String(wanted ?? ''), reason: `error: ${e.message}` });
    } finally {
      t.filled = r.filled.length > before;
      if (t.filled) { const f = r.filled.at(-1); if (f !== field) t.reason = f.startsWith(`${field}: `) ? f.slice(field.length + 2) : f; }
      if (!t.filled) {
        if (r.skipped.length > skippedBefore) t.reason = r.skipped.at(-1).reason;
        else if (r.unmatchedOptions.length > unBefore) t.reason = r.unmatchedOptions.at(-1).stage || 'no option matched';
        else if (r.ok.length > okBefore) { t.ok = true; t.reason = r.ok.at(-1).why; }
        else t.reason = 'nothing to do';
        t.notAsked = t.reason === NOT_ASKED;
      }
      traces.push(t);
      cur = prev;
    }
  }

  // Equal → leave; empty → fill; different → skipped `page has "<value>"`.
  async function ruleText(r, field, id, wanted) {
    if (wanted == null || wanted === '') return;
    const el = byId(id);
    r.seen.add(id);
    if (!el) { log('absent', { tried: [`#${id}`] }); r.skipped.push({ field, wanted: String(wanted), reason: NOT_ASKED }); return; }
    if (norm(el.value) === norm(wanted)) { okAs(r, field, 'already correct'); return; } // trusted input commits: no retyping
    if (el.value.trim() !== '') { r.skipped.push({ field, wanted: String(wanted), reason: `page has "${el.value}"` }); return; }
    if (would(r, field, `type "${wanted}"`)) return;
    const why = await setText(el, wanted);
    if (!why) r.filled.push(field);
    else r.skipped.push({ field, wanted: String(wanted), reason: why });
  }

  async function ruleDate(r, field, ids, month, year) {
    if (year == null) return;
    const m = month != null ? byId(ids.month) : null;
    const y = byId(ids.year);
    r.seen.add(ids.month); r.seen.add(ids.year);
    const want = month != null ? `${String(month).padStart(2, '0')}/${year}` : String(year);
    if (!y || (month != null && !m)) { log('absent', { tried: [`#${ids.year}`, ...(month != null ? [`#${ids.month}`] : [])] }); r.skipped.push({ field, wanted: want, reason: NOT_ASKED }); return; }
    if (cur) Object.assign(cur, { kind: 'date', targetId: ids.month && m ? ids.month : ids.year, wanted: want });
    const pm = m ? segValue(m) : null, py = segValue(y);
    const before = [pm, py].filter((v) => v !== null && v !== '').join('/') || 'empty';
    log('date before', { month: pm, year: py });
    if ((!m || pm === month) && py === year) { okAs(r, field, `already ${want}`); return; } // month compared too
    // Dates are ours to set: a wrong or half value is overwritten, before -> after recorded.
    if (would(r, field, `type ${want} (page has ${before})`)) return;
    const why = await setDate(m, y, month, year);
    if (!why) r.filled.push(before === 'empty' ? field : `${field}: overwrote ${before} -> ${want}`);
    else r.skipped.push({ field, wanted: want, reason: why });
  }

  async function ruleListbox(r, field, label, id, wanted, source = wanted, pick = (o) => W.pickOption(o, wanted), desc, kind) {
    if (!wanted) return;
    const btn = byId(id);
    r.seen.add(id);
    if (!btn) { log('absent', { tried: [`#${id}`] }); r.skipped.push({ field, wanted, reason: NOT_ASKED }); return; }
    const cur = btnText(btn);
    if (!isPlaceholder(cur) && pick([cur])) { okAs(r, field, `page already has "${cur}"`); return; }
    if (!isPlaceholder(cur)) { r.skipped.push({ field, wanted, reason: `page has "${cur}"` }); return; }
    if (would(r, field, `open the list and pick ${desc || `"${wanted}"`} (rule${pickerOn ? ', then Haiku' : ''})`)) return;
    reportOption(r, field, label, 'listbox', id, wanted, source, await selectListbox(id, wanted, pick, desc, source, kind));
  }

  async function rulePrompt(r, field, label, id, query, exact, single = true) {
    if (!exact) return;
    const input = byId(id);
    r.seen.add(id);
    if (!input) { log('absent', { tried: [`#${id}`] }); r.skipped.push({ field, wanted: exact, reason: NOT_ASKED }); return; }
    const cur = chips(input);
    const have = W.pickOption(cur, exact); // a pill the match policy would pick is already there
    if (have) { okAs(r, field, `already selected: "${have}"`); return; }
    const stored = choices[choiceKey(id, exact)]; // an earlier run's Haiku pick for this wanted value
    if (stored && cur.some((c) => norm(c) === norm(stored))) { okAs(r, field, `already selected: "${stored}" (picked earlier)`); return; }
    if (single && cur.length) { r.skipped.push({ field, wanted: exact, reason: `page has "${cur[0]}"` }); return; }
    if (would(r, field, `search "${query}", pick by rule${pickerOn ? ' or Haiku' : ''}`)) return;
    reportOption(r, field, label, 'prompt', id, exact, exact, await promptSelect(id, query, exact, { report: r }));
    if (!(await closeOpenLists())) log('list left open after the field');
  }

  // matched-but-not-committed -> skipped with its stage; no match -> unmatchedOptions (with stage) for Claude.
  function reportOption(r, field, label, kind, targetId, wanted, source, res) {
    if (res.ok) {
      if (res.already) okAs(r, field, 'already selected');
      else r.filled.push(res.haiku ? `${field}: picked by Haiku: ${res.matched} (wanted ${source})` : field);
    }
    else if (res.matched) r.skipped.push({ field, wanted, reason: `${res.stage}; pick it by hand` });
    else if (res.stage === 'not found') r.skipped.push({ field, wanted, reason: NOT_ASKED });
    else r.unmatchedOptions.push({ field, label, kind, targetId, wanted, source, options: res.options, stage: res.stage });
  }

  function labelOf(el) {
    const id = el.id;
    const l = id && document.querySelector(`label[for="${CSS.escape(id)}"]`);
    return ((l && l.textContent) || el.getAttribute('aria-label') || id || el.tagName).replace(/\*/g, '').trim();
  }

  // Every aria-required control still empty after filling, that no rule already reported.
  function sweepRequired(r, root) {
    for (const el of root.querySelectorAll('[aria-required="true"]')) {
      if (el.id && r.seen.has(el.id)) continue;
      let empty;
      if (el.matches('input[type="radio"], input[type="checkbox"]')) continue;
      if (el.matches('[role="radiogroup"], fieldset')) empty = !el.querySelector('input:checked');
      else if (el.tagName === 'BUTTON') empty = isPlaceholder(btnText(el));
      else if ('value' in el) empty = el.value.trim() === '' && !chips(el).length;
      else continue;
      if (empty) r.skipped.push({ field: labelOf(el), wanted: '', reason: 'no source in apply.json' });
    }
  }

  async function fillMyInfo(r, data) {
    const c = data.candidate, f = M.myInfo;
    const wantRadio = c.previouslyWorked ? 'Yes' : 'No';
    await guard(r, 'Previously worked here', wantRadio, async () => {
      const rs = radios(f.previousWorkerRadio);
      if (!rs.length) return;
      const checked = rs.find((x) => x.checked);
      if (checked && norm(radioLabel(checked)) === norm(wantRadio)) return;
      if (checked) { r.skipped.push({ field: 'Previously worked here', wanted: wantRadio, reason: `page has "${radioLabel(checked)}"` }); return; }
      if (would(r, 'Previously worked here', `choose "${wantRadio}"`)) return;
      if (await setRadio(f.previousWorkerRadio, wantRadio)) r.filled.push('Previously worked here');
      else r.skipped.push({ field: 'Previously worked here', wanted: wantRadio, reason: 'value not committed: radio clicked, still unchecked' });
    });
    await guard(r, 'Country', c.country, async () => {
      const before = r.filled.length;
      await ruleListbox(r, 'Country', 'Country', f.country, c.country);
      if (r.filled.length > before) { await sleep(500); await waitFor(() => byId(f.addressLine1), 4000); }
    });
    const texts = [['First Name', f.firstName, c.firstName], ['Last Name', f.lastName, c.lastName],
      ['Address Line 1', f.addressLine1, c.addressLine1], ['Postal Code', f.postalCode, c.postalCode], ['City', f.city, c.city]];
    for (const [field, id, v] of texts) await guard(r, field, v, () => ruleText(r, field, id, v));
    await guard(r, 'Phone Device Type', c.phoneType, () => ruleListbox(r, 'Phone Device Type', 'Phone Device Type', f.phoneType, c.phoneType));
    await guard(r, 'Country Phone Code', c.countryPhoneCode, () => rulePrompt(r, 'Country Phone Code', 'Country Phone Code', f.countryPhoneCode, 'Switzerland', c.countryPhoneCode));
    await guard(r, 'Phone Number', c.phone, () => ruleText(r, 'Phone Number', f.phoneNumber, c.phone));
  }


  // wantParts(w) / pageParts(n) -> { name, sub, y }. Pairs by content (W.pairBlocks); adds only when the page has fewer
  // blocks than the profile; never deletes (Workday's Delete is destructive): surplus blocks are listed for the user.
  async function blocks(r, section, wanted, wantParts, pageParts, fillOne, label) {
    const cfg = M[section];
    const existing = W.blockNumbers(allIds(), cfg.prefix).map((n) => ({ n, ...pageParts(n) }));
    const want = wanted.map(wantParts);
    const { pairs, toAdd, unpaired, surplus } = W.pairBlocks(existing, want);
    let added = 0;
    if (dry && toAdd.length) r.plan.push({ field: `${label}: blocks`, action: `click Add ${toAdd.length}x for: ${toAdd.map((w) => [want[w].name, want[w].sub].filter(Boolean).join(' ')).join('; ')}` });
    for (const w of dry ? [] : toAdd) {
      const n = await clickAdd(section);
      if (n == null) { r.skipped.push({ field: `${label} ${w + 1}`, wanted: want[w].name, reason: 'Add button not found or no new block appeared' }); continue; }
      added++;
      pairs.push({ n, wanted: w });
    }
    await guard(r, `${label}: blocks`, `${want.length}`, async () => {
      log('blocks', { page: existing.map((e) => `#${e.n} ${e.name} | ${e.sub} | ${e.y}`), added, expected: want.length });
      for (const w of unpaired) r.skipped.push({ field: `${label}: ${want[w].name} ${want[w].sub}`.trim(), wanted: want[w].name, reason: `no block for it and not adding one: the page already has ${existing.length} ${label} blocks for ${want.length} entries` });
      for (const n of surplus) {
        const e = existing.find((x) => x.n === n);
        r.skipped.push({ field: `${label}: duplicate block: ${[e.name, e.sub].filter(Boolean).join(' ') || '(empty)'} (#${n})`, wanted: '', reason: 'not in the profile or a second copy: delete it by hand (the filler never deletes blocks)' });
      }
      const total = existing.length + added;
      if (total === want.length && !unpaired.length) okAs(r, `${label}: blocks`, `${total} on page, ${want.length} expected`);
      else if (unpaired.length) r.skipped.push({ field: `${label}: blocks`, wanted: String(want.length), reason: `${unpaired.length} of ${want.length} ${label} entries could not be matched to the ${existing.length} blocks on the page` });
      else r.skipped.push({ field: `${label}: blocks`, wanted: String(want.length), reason: `${total} ${label} blocks on page, ${want.length} expected` });
    });
    for (const { n, wanted: w } of pairs.sort((a, b) => a.wanted - b.wanted)) await fillOne(n, wanted[w]);
  }

  async function fillWork(r, data) {
    const c = M.work, P = c.prefix, id = (n, f) => W.fieldId(P, n, f);
    await blocks(r, 'work', data.work, (w) => ({ name: w.company, sub: w.title, y: w.startYear }),
      (n) => ({ name: byId(id(n, c.company))?.value ?? '', sub: byId(id(n, c.title))?.value ?? '', y: segValue(byId(W.dateIds(P, n, c.start).year)) }),
      async (n, w) => {
        const tag = `${w.company} (${w.startYear})`;
        for (const [name, f, v] of [['Job Title', c.title, w.title], ['Company', c.company, w.company], ['Location', c.location, w.location]]) {
          await guard(r, `${tag}: ${name}`, v, () => ruleText(r, `${tag}: ${name}`, id(n, f), v));
        }
        await guard(r, `${tag}: I currently work here`, String(w.current), async () => {
          const box = byId(id(n, c.current));
          r.seen.add(id(n, c.current));
          if (!box) { log('absent', { tried: [`#${id(n, c.current)}`] }); r.skipped.push({ field: `${tag}: I currently work here`, wanted: String(w.current), reason: NOT_ASKED }); return; }
          if (w.current && !box.checked) {
            if (would(r, `${tag}: I currently work here`, 'tick the box')) return;
            if (await setCheckbox(box, true)) { r.filled.push(`${tag}: I currently work here`); await sleep(300); }
            else r.skipped.push({ field: `${tag}: I currently work here`, wanted: 'checked', reason: 'value not committed: checkbox clicked, still unchecked' });
          } else if (!w.current && box.checked) {
            r.skipped.push({ field: `${tag}: I currently work here`, wanted: 'unchecked', reason: 'page has "checked"' });
          } else okAs(r, `${tag}: I currently work here`, `already ${box.checked ? 'checked' : 'unchecked'}`);
        });
        await guard(r, `${tag}: From`, `${w.startMonth ?? ''}/${w.startYear}`, () => ruleDate(r, `${tag}: From`, W.dateIds(P, n, c.start), w.startMonth, w.startYear));
        if (!w.current) await guard(r, `${tag}: To`, `${w.endMonth ?? ''}/${w.endYear}`, () => ruleDate(r, `${tag}: To`, W.dateIds(P, n, c.end), w.endMonth, w.endYear));
        await guard(r, `${tag}: Role Description`, '…', () => ruleText(r, `${tag}: Role Description`, id(n, c.description), w.description));
      }, 'work');
  }

  // School control of education block n. Salesforce: text input "education-N--schoolName". Roche (live 2026-12-16):
  // a [data-automation-id="formField-school"] wrapper, control not yet seen. Looked up by id, then by the wrapper
  // tagged with this block (data-fkit-id), then by the one formField-school sharing a container with this block's
  // Degree. Returns { el, kind: 'text'|'prompt'|'listbox', tried }.
  function schoolControl(n) {
    const tried = [];
    for (const f of [M.education.school, 'school']) {
      const id = W.fieldId(M.education.prefix, n, f);
      tried.push(`#${id}`);
      if (byId(id)) return withKind(byId(id), tried);
    }
    const tagSel = `[data-automation-id="formField-school"][data-fkit-id^="${M.education.prefix}-${n}--"]`;
    tried.push(tagSel);
    let wrap = document.querySelector(tagSel);
    if (!wrap) {
      tried.push('formField-school next to this block\'s Degree');
      const anchor = byId(W.fieldId(M.education.prefix, n, M.education.degree)) || byId(W.fieldId(M.education.prefix, n, M.education.fieldOfStudy));
      for (let a = anchor?.parentElement; a && !wrap; a = a.parentElement) {
        const ws = a.querySelectorAll('[data-automation-id="formField-school"]');
        if (ws.length === 1) wrap = ws[0];
        if (ws.length > 1) break; // reached a container holding several blocks
      }
    }
    const el = wrap?.querySelector('input, textarea, button') || null;
    return withKind(el, tried);
  }
  function withKind(el, tried) {
    if (!el) return { el: null, kind: null, tried };
    const prompt = el.tagName === 'INPUT' && (el.getAttribute('data-uxi-widget-type') === 'selectinput' || !!el.closest?.('[data-automation-id="multiSelectContainer"]') || el.getAttribute('data-automation-id') === 'searchBox');
    return { el, kind: el.tagName === 'BUTTON' ? 'listbox' : prompt ? 'prompt' : 'text', tried };
  }
  function schoolShown(n) {
    const { el, kind } = schoolControl(n);
    if (!el) return '';
    return kind === 'prompt' ? (chips(el)[0] || '') : kind === 'listbox' ? (isPlaceholder(btnText(el)) ? '' : btnText(el)) : el.value || '';
  }

  // School (Roche: "education-N--school", a searchable prompt; measured 2026-12-16). Queries from W.schoolQueries, in
  // order, until one gives a rule match or a Haiku pick (Haiku gets the full name and place as context). Nothing
  // found + the page says to type "Not Available" -> that row, reported for the user to decide.
  const NOT_AVAILABLE_HINT = /type\s+["“'‘]?not available["”'’]?/i;
  async function fillSchool(r, field, n, e) {
    const wanted = e.school;
    if (!wanted) return;
    const { el, kind, tried } = schoolControl(n);
    log('school control', { tried, found: el ? describe(el) : null, kind });
    if (!el) { r.skipped.push({ field, wanted, reason: NOT_ASKED }); return; }
    if (!el.id) { r.skipped.push({ field, wanted, reason: `school ${kind} has no id: fill it by hand` }); return; }
    if (kind === 'text') { await ruleText(r, field, el.id, wanted); return; }
    const aliases = e.aliases || [], successors = e.successors || [], dnc = e.doNotConfuse || [];
    const queries = W.schoolQueries(wanted, e.institution, e.location, aliases);
    const context = [e.institution, e.location, aliases.length && `aliases (same institution): ${aliases.join(' | ')}`,
      successors.length && `successors (not offered here): ${successors.join(' | ')}`, dnc.length && `do not confuse with: ${dnc.join(' | ')}`].filter(Boolean).join('; ');
    const held = [...dnc, ...successors]; // never picked or offered in the main pass
    if (kind === 'listbox') {
      const pick = (o) => queries.map((q) => W.pickSchool(o, wanted, q, held, aliases)).find(Boolean)
        ?? o.find((x) => successors.some((n) => norm(n) === norm(x)) && !dnc.some((d) => norm(d) === norm(x))) ?? null; // successor last
      await ruleListbox(r, field, 'School', el.id, wanted, wanted, pick, queries.map((q) => `"${q.q}"`).join(' / '), 'school');
      return;
    }
    let have = chips(el);
    const stored = choices[choiceKey(el.id, wanted)];
    const placeholderPill = have.length === 1 && OTHER.test(have[0]);
    if (placeholderPill && (aliases.length || successors.length)) {
      // "Not Available" was our fallback: with aliases/successors in the profile now, look again. Its pill is removed
      // (its own x), the search runs, and the fallback re-selects "Not Available" if nothing genuine turns up.
      if (would(r, field, `remove "${have[0]}" and search ${queries.map((q) => `"${q.q}"`).join(', ')} again`)) return;
      const pill = [...wrapperOf(el).querySelectorAll(auto(M.prompt.chip))].find((c) => OTHER.test((c.textContent || '').trim()));
      const x = pill?.querySelector('[data-automation-id="DELETE_charm"]');
      log('replace placeholder', { pill: have[0], charm: !!x });
      if (!x) { r.skipped.push({ field, wanted, reason: `page has "${have[0]}"; its remove button was not found: clear it by hand to search again` }); return; }
      await click(x);
      if (!(await waitFor(() => !chips(el).some((c) => OTHER.test(c)), 2000))) { r.skipped.push({ field, wanted, reason: `"${have[0]}" could not be removed` }); return; }
      have = chips(el);
    }
    if (have.length) {
      const ok = have.find((c) => norm(c) === norm(wanted) || (stored && norm(c) === norm(stored)));
      if (ok) okAs(r, field, `already selected: "${ok}"${stored && norm(ok) === norm(stored) ? ' (picked earlier)' : ''}`);
      else r.skipped.push({ field, wanted, reason: `page has "${have[0]}"` });
      return;
    }
    if (would(r, field, `search ${queries.map((q) => `"${q.q}"`).join(', ')} in turn; pick by rule${pickerOn ? ' or Haiku' : ''}`)) return;
    const done = [], seen = []; // seen: successor rows met in the main pass, with their query
    const isSuccessor = (o) => successors.some((n) => norm(n) === norm(o));
    const counted = (q, res) => `"${q}" (${(res.options || []).filter((o) => !PLACEHOLDER.test(o)).length} rows)`;
    const t0 = Date.now();
    const overBudget = () => Date.now() - t0 > T.schoolBudget;
    const finalNote = (expected) => {
      const fin = chips(el);
      log('final chips', { chips: fin, expected });
      if (fin.length === 1 && (!expected || norm(fin[0]) === norm(expected))) return ` · final value "${fin[0]}"`;
      r.skipped.push({ field: `${field}: final value`, wanted: expected || '', reason: `the field holds ${fin.length ? fin.map((c) => `"${c}"`).join(' + ') : 'nothing'}, expected exactly "${expected}": fix it by hand` });
      return '';
    };
    const finish = async (expected) => { await closeOpenLists(); const note = finalNote(expected); if (note && r.filled.length) r.filled[r.filled.length - 1] += note; };
    for (const q of queries) { // at most 6 queries
      if (overBudget()) { log('budget reached', { what: 'school queries', ms: T.schoolBudget, left: queries.length - done.length }); done.push('(time budget reached)'); break; }
      const res = await promptSelect(el.id, q.q, wanted, { more: [], kind: 'school', context, report: r, pick: (o) => W.pickSchool(o, wanted, q, held, aliases), exclude: held });
      done.push(res.removedChip ? `"${q.q}" (auto-selected "${res.options[0]}": rejected, removed)` : counted(q.q, res));
      if (res.badChip) { r.skipped.push({ field, wanted, reason: `${res.stage}` }); return; }
      if (res.ok) { reportOption(r, field, 'School', 'prompt', el.id, wanted, wanted, res); await finish(res.matched); return; }
      if (res.matched) { r.skipped.push({ field, wanted, reason: `${res.stage}; pick it by hand` }); return; } // picked, not committed
      for (const o of res.options || []) if (isSuccessor(o) && !seen.some((x) => x.o === o)) seen.push({ o, q: q.q });
    }
    // Fallback: no alias or original name anywhere -> a successor name, reported as such. Met rows first, else the
    // first two successor names searched as written (exact match only).
    const tries = seen.length ? seen : successors.slice(0, 2).map((n) => ({ o: n, q: n }));
    for (const { o, q } of tries.slice(0, 2)) { // at most 2 successor searches
      if (overBudget()) { log('budget reached', { what: 'successor searches', ms: T.schoolBudget }); break; }
      const res = await promptSelect(el.id, q, wanted, { more: [], kind: 'school', report: r, pick: (opts) => opts.find((x) => norm(x) === norm(o) && isSuccessor(x)) ?? null });
      if (!seen.length) done.push(counted(q, res));
      if (res.ok) { r.filled.push(`${field}: picked successor name: ${res.matched} (query "${q}")`); await finish(res.matched); return; }
    }
    const hint = NOT_AVAILABLE_HINT.test(document.body?.innerText || document.body?.textContent || '');
    if (hint) {
      const res = await promptSelect(el.id, 'Not Available', 'Not Available', { more: [], kind: 'school', allowOther: true });
      if (res.ok) { r.filled.push(`${field}: school not in catalogue: selected "Not Available" (tried ${done.join(', ')})`); await finish(res.matched); return; }
    }
    r.unmatchedOptions.push({ field, label: 'School', kind: 'prompt', targetId: el.id, wanted, source: wanted, options: [],
      stage: `no school matched (tried ${done.join(', ')})${hint ? '; "Not Available" could not be selected' : ''}` });
  }

  async function fillEducation(r, data) {
    const c = M.education, P = c.prefix, id = (n, f) => W.fieldId(P, n, f);
    await blocks(r, 'education', data.education, (e) => ({ name: e.school, sub: '', y: e.startYear }),
      (n) => ({ name: schoolShown(n), sub: '', y: segValue(byId(W.dateIds(P, n, c.first).year)) }),
      async (n, e) => {
        const tag = e.school;
        await guard(r, `${tag}: School`, e.school, () => fillSchool(r, `${tag}: School`, n, e));
        await guard(r, `${tag}: Degree`, e.degreeText, async () => {
          const bid = id(n, c.degree);
          if (e.degreeCode) {
            const pick = (o) => W.pickDegree(o, e.degreeCode, e.degreeText);
            await ruleListbox(r, `${tag}: Degree`, 'Degree', bid, e.degreeCode, e.degreeText, pick, `"${e.degreeCode}" / "${e.degreeText}" / its degree level`);
            return;
          }
          // No code: read the tenant's options (an exact degreeText hit still fills) and hand them over.
          const btn = byId(bid);
          r.seen.add(bid);
          if (!btn) { log('absent', { tried: [`#${bid}`] }); r.skipped.push({ field: `${tag}: Degree`, wanted: e.degreeText, reason: NOT_ASKED }); return; }
          const cur = btnText(btn);
          if (!isPlaceholder(cur) && W.pickOption([cur], e.degreeText)) { okAs(r, `${tag}: Degree`, `page already has "${cur}"`); return; }
          if (!isPlaceholder(cur)) { r.skipped.push({ field: `${tag}: Degree`, wanted: e.degreeText, reason: `page has "${cur}"` }); return; }
          if (would(r, `${tag}: Degree`, `open the list and pick "${e.degreeText}"`)) return;
          reportOption(r, `${tag}: Degree`, 'Degree', 'listbox', bid, e.degreeText, e.degreeText, await selectListbox(bid, e.degreeText));
        });
        await guard(r, `${tag}: Field of Study`, e.fieldOfStudy, () => rulePrompt(r, `${tag}: Field of Study`, 'Field of Study', id(n, c.fieldOfStudy), e.fieldOfStudy, e.fieldOfStudy));
        await guard(r, `${tag}: From`, e.startYear, () => ruleDate(r, `${tag}: From`, W.dateIds(P, n, c.first), null, e.startYear));
        await guard(r, `${tag}: To`, e.endYear, () => ruleDate(r, `${tag}: To`, W.dateIds(P, n, c.last), null, e.endYear));
      }, 'education');
  }

  // ---- Languages (Roche 2026-12-16: a "Languages" section with an Add button; its controls were never seen) ----
  // Every control of a block is listed (id, kind, label, required) and filled by its label: the language name,
  // a fluent/native checkbox, and level lists (Comprehension / Overall / Reading / Speaking / Writing / ...).
  function blockControls(n) {
    const re = new RegExp(`^languages?-${n}--`);
    const els = [...document.querySelectorAll('[id]')].filter((e) => re.test(e.id) && /^(INPUT|BUTTON|TEXTAREA|SELECT)$/.test(e.tagName) && e.type !== 'hidden');
    const withButton = new Set(els.filter((e) => e.tagName === 'BUTTON').map((b) => wrapperOf(b)));
    return els.filter((e) => e.tagName === 'BUTTON' || !withButton.has(wrapperOf(e))).map((el) => {
      const kind = el.type === 'checkbox' ? 'checkbox' : withKind(el, []).kind;
      const label = (labelOf(el) || '').replace(/\*\s*$/, '').trim();
      return { el, id: el.id, kind, label, required: el.getAttribute('aria-required') === 'true' || /\*/.test(labelOf(el) || '') };
    });
  }
  const FLUENT_LEVELS = ['native', 'c2', 'c1']; // the user's rule (2026-12-16): C1 counts as fluent
  const isNameControl = (c) => /^language\b/i.test(c.label) || /--languages?$/i.test(c.id);
  function languageShown(n) {
    const c = blockControls(n).find(isNameControl);
    if (!c) return '';
    return c.kind === 'listbox' ? (isPlaceholder(btnText(c.el)) ? '' : btnText(c.el)) : c.kind === 'prompt' ? (chips(c.el)[0] || '') : c.el.value || '';
  }
  async function fillLanguages(r, data) {
    const langs = data.languages || [];
    if (!langs.length) { // never silent (v2.2.4 skipped without a word when apply.json predated the field)
      await guard(r, 'Languages', '', async () => { r.skipped.push({ field: 'Languages', wanted: '', reason: Array.isArray(data.languages) ? 'languages: none in the profile' : 'languages: none in the loaded apply.json (regenerate it and re-pick the folder)' }); });
      return;
    }
    await guard(r, 'Languages', langs.map((l) => l.language).join(', '), async () => {
      okAs(r, 'Languages', `languages: ${langs.length} in profile (${langs.map((l) => `${l.language} ${l.level}`).join(', ')}), ${W.blockNumbers(allIds(), M.languages.prefix).length} blocks on page`);
    });
    const section = document.querySelector('[aria-labelledby="Languages-section"]')
      || [...document.querySelectorAll(HEADINGS)].find((h) => /^\s*languages?\s*$/i.test(h.textContent || ''));
    if (!section && !W.blockNumbers(allIds(), M.languages.prefix).length) {
      await guard(r, 'Languages', langs.map((l) => l.language).join(', '), async () => { log('absent', { tried: ['[aria-labelledby="Languages-section"]', 'heading "Languages"', '#language(s)-N--…'] }); r.skipped.push({ field: 'Languages', wanted: '', reason: NOT_ASKED }); });
      return;
    }
    if (dry && !W.blockNumbers(allIds(), M.languages.prefix).length) r.plan.push({ field: 'Languages', action: `0 blocks; would add ${langs.length}: ${langs.map((l) => `${l.language} (${l.level})`).join(', ')}; controls unknown until a block exists` });
    await blocks(r, 'languages', langs, (l) => ({ name: l.language, sub: '', y: '' }), (n) => ({ name: languageShown(n), sub: '', y: '' }),
      async (n, l) => {
        const tag = `Language ${l.language}`;
        const ctrls = blockControls(n);
        await guard(r, `${tag}: controls`, '', async () => {
          log('language controls', { controls: ctrls.map(({ id, kind, label, required }) => ({ id, kind, label, required })) });
          okAs(r, `${tag}: controls`, ctrls.map((c) => `${c.label || c.id} (${c.kind}${c.required ? ', required' : ''})`).join('; ') || 'none found');
        });
        for (const c of ctrls) {
          const field = `${tag}: ${c.label || c.id}`;
          if (isNameControl(c)) {
            if (c.kind === 'listbox') await guard(r, field, l.language, () => ruleListbox(r, field, c.label, c.id, l.language));
            else if (c.kind === 'prompt') await guard(r, field, l.language, () => rulePrompt(r, field, c.label, c.id, l.language, l.language));
            else await guard(r, field, l.language, () => ruleText(r, field, c.id, l.language));
          } else if (c.kind === 'checkbox') {
            const want = /fluent|native|mother/i.test(c.label) ? FLUENT_LEVELS.includes(norm(l.level)) : null;
            await guard(r, field, String(want), async () => {
              if (want === null) { if (c.required) r.skipped.push({ field, wanted: '', reason: 'required checkbox with no rule for it: decide by hand' }); return; }
              if (c.el.checked === want) { okAs(r, field, `already ${want ? 'checked' : 'unchecked'} (level ${l.level})`); return; }
              if (!want) { r.skipped.push({ field, wanted: 'unchecked', reason: `page has "checked" (level ${l.level})` }); return; }
              if (would(r, field, `tick the box (level ${l.level})`)) return;
              if (await setCheckbox(c.el, true)) r.filled.push(`${field}: ticked (level ${l.level})`);
              else r.skipped.push({ field, wanted: 'checked', reason: 'value not committed: checkbox clicked, still unchecked' });
            });
          } else if (c.kind === 'listbox') {
            const pick = (o) => W.pickLevel(o, l.level);
            await guard(r, field, l.level, () => ruleListbox(r, field, c.label, c.id, `${l.level} (CEFR)`, `${l.language}: ${l.level} (CEFR)`, pick, `level "${l.level}"`, 'language-level'));
          } else if (c.required) {
            await guard(r, field, '', async () => { r.skipped.push({ field, wanted: '', reason: `required ${c.kind} with no source in apply.json` }); });
          }
        }
      }, 'languages');
  }

  async function fillSkills(r, data) {
    if (!byId(M.skills)) return;
    for (const s of (data.skills || []).slice(0, M.maxSkills)) {
      await guard(r, `Skill: ${s}`, s, async () => {
        const before = r.unmatchedOptions.length;
        await rulePrompt(r, `Skill: ${s}`, 'Skill not in catalog', M.skills, s, s, false);
        if (r.unmatchedOptions.length > before) r.unmatchedOptions[before].field = `skill "${s}"`;
      });
    }
  }

  async function fillUploads(r, data, files) {
    const names = Object.values(data.files || {}).filter(Boolean);
    if (!names.length) return;
    const input = uploadInput();
    const have = names.map((n) => files.find((f) => f.name === n)).filter(Boolean);
    for (const n of names) if (!have.some((f) => f.name === n)) r.skipped.push({ field: `Upload ${n}`, wanted: n, reason: 'file not passed to the filler' });
    if (!have.length) return;
    const pending = have.filter((f) => !deleteBtn(f.name));
    for (const f of have) if (deleteBtn(f.name)) okAs(r, `Upload ${f.name}`, 'already uploaded');
    if (!pending.length) return;
    if (would(r, 'Uploads', `upload ${pending.map((f) => f.name).join(', ')}`)) return;
    const res = await upload(input, pending);
    for (const [n, s] of Object.entries(res)) {
      if (s === 'uploaded') r.filled.push(`Upload ${n}`);
      else if (s === 'failed') r.skipped.push({ field: `Upload ${n}`, wanted: n, reason: 'Workday did not accept the file; drop it by hand' });
    }
  }

  async function run(data, files = [], opts = {}) {
    pickerOn = !!opts.picker;
    fillDeadline = Date.now() + T.fillBudget;
    dry = !!opts.dryRun;
    choices = opts.choices || {};
    const step = W.stepOf([...document.querySelectorAll('[data-automation-id]')].map((e) => e.getAttribute('data-automation-id')));
    if (!step) return { step: null, filled: [], skipped: [], unmatchedOptions: [] };
    const r = newReport(step);
    const section = async (name, fn) => {
      try { await fn(); } catch (e) { if (e?.abort) throw e; r.skipped.push({ field: name, wanted: '', reason: 'error: ' + (e && e.message || e) }); }
    };
    try {
      if (step === 'myInfo') await section('My Information', () => fillMyInfo(r, data));
      else {
        await section('Work Experience', () => fillWork(r, data));
        await section('Education', () => fillEducation(r, data));
        await section('Languages', () => fillLanguages(r, data));
        await section('Skills', () => fillSkills(r, data));
        await section('LinkedIn', () => guard(r, 'LinkedIn', data.candidate.linkedin, () => ruleText(r, 'LinkedIn', M.linkedin, data.candidate.linkedin)));
        await section('Uploads', () => guard(r, 'Uploads', '', () => fillUploads(r, data, files)));
      }
    } catch (e) { r.aborted = e.message; } // trusted-input session lost: report what was done so far
    await section('Required sweep', async () => {
      const root = document.querySelector(auto(M.steps[step]));
      if (root) sweepRequired(r, root);
    });
    const { seen, ...report } = r;
    return { ...report, diagnostics: { url: location.href, traces } };
  }

  async function applyOption(entry, text) {
    const res = entry.kind === 'listbox' ? await selectListbox(entry.targetId, text) : await promptSelect(entry.targetId, text, text);
    return { ok: res.ok, options: res.options };
  }

  globalThis.CareerOpsFill = { run, applyOption };
  // Test hooks: only when a test harness sets this flag before loading the file. The extension never sets it, and the
  // page cannot (this script runs in the extension's isolated world).
  if (globalThis.__CAREER_OPS_TEST__ === true) globalThis.CareerOpsFill._test = { setText, click, selectListbox, promptSelect, rulePrompt, ruleDate, ruleText, fillSchool, fillLanguages, newReport, setDry: (v) => { dry = v; }, timing: T, setChoices: (c) => { choices = c; }, reportOption, guard, traces, setPicker: (v) => { pickerOn = v; } };
})();
