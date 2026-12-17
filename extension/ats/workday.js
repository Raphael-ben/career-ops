// Workday field map + pure helpers. Classic script: no DOM, no import/export.
(function () {
  const map = {
    steps: { myInfo: 'applyFlowMyInfoPage', myExp: 'applyFlowMyExpPage' },
    never: ['pageFooterNextButton'],
    myInfo: {
      previousWorkerRadio: 'candidateIsPreviousWorker', country: 'country--country',
      firstName: 'name--legalName--firstName', lastName: 'name--legalName--lastName',
      addressLine1: 'address--addressLine1', postalCode: 'address--postalCode', city: 'address--city',
      phoneType: 'phoneNumber--phoneType', countryPhoneCode: 'phoneNumber--countryPhoneCode',
      phoneNumber: 'phoneNumber--phoneNumber',
    },
    // addLabel regexes are provisional: all Add buttons share data-automation-id "add-button".
    work: {
      prefix: 'workExperience', addLabel: /Work Experience/i, title: 'jobTitle', company: 'companyName',
      location: 'location', current: 'currentlyWorkHere', description: 'roleDescription',
      start: 'startDate', end: 'endDate',
    },
    education: {
      prefix: 'education', addLabel: /Education/i, school: 'schoolName', degree: 'degree',
      fieldOfStudy: 'fieldOfStudy', first: 'firstYearAttended', last: 'lastYearAttended',
    },
    // Languages (Roche 2026-12-16): controls not yet seen; blocks are found by id prefix "language-N--" or
    // "languages-N--" (blockNumbers takes a regex) and every control in a block is enumerated before filling.
    languages: { prefix: 'languages?', addLabel: /Language/i },
    skills: 'skills--skills',
    linkedin: 'socialNetworkAccounts--linkedInAccount',
    maxSkills: 10,
    upload: { zone: 'attachments-FileUpload', input: 'file-upload-input-ref', remove: 'delete-file' },
    addButton: 'add-button',
    date: { month: 'dateSectionMonth-input', year: 'dateSectionYear-input' },
    prompt: { option: 'promptOption', chip: 'selectedItem' },
    listboxOption: '[role="option"]',
  };

  const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const alnum = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const key = (name, year) => {
    const n = norm(name), y = year ?? '';
    return n === '' && y === '' ? '' : `${n}|${y}`;
  };

  function stepOf(ids) {
    for (const [step, id] of Object.entries(map.steps)) if (ids.includes(id)) return step;
    return null;
  }

  function blockNumbers(ids, prefix) {
    const re = new RegExp('^' + prefix + '-(\\d+)--');
    const out = [];
    for (const id of ids) {
      const m = re.exec(id);
      if (m && !out.includes(+m[1])) out.push(+m[1]);
    }
    return out;
  }

  const fieldId = (prefix, n, field) => `${prefix}-${n}--${field}`;
  const dateIds = (prefix, n, which) => ({
    month: `${prefix}-${n}--${which}-${map.date.month}`,
    year: `${prefix}-${n}--${which}-${map.date.year}`,
  });

  // Pair page blocks with wanted entries by CONTENT (name = company/school, sub = job title; case/space-insensitive),
  // never by start year alone: a block whose date did not commit was not recognised and got a new block (live
  // Roche 2026-12-16: 8 work blocks for 5 jobs). existing [{ n, name, sub, y }], want [{ name, sub, y }].
  // Adds only up to (wanted - page) blocks; unpaired page blocks come back as surplus (duplicates for the user).
  function pairBlocks(existing, want) {
    const used = new Set(), pairs = [], unpaired = [];
    const same = (a, b) => norm(a) === norm(b);
    const take = (w, test) => {
      const b = existing.find((e) => !used.has(e.n) && test(e));
      if (b) { used.add(b.n); pairs.push({ n: b.n, wanted: w }); }
      return !!b;
    };
    const passes = [
      (w) => (e) => norm(w.name) !== '' && same(e.name, w.name) && same(e.sub, w.sub) && norm(w.sub) !== '' && e.y === w.y, // dates match too
      (w) => (e) => norm(w.name) !== '' && same(e.name, w.name) && same(e.sub, w.sub) && norm(w.sub) !== '',
      (w) => (e) => norm(w.name) !== '' && same(e.name, w.name) && (norm(e.sub) === '' || norm(w.sub) === '') && e.y === w.y,
      (w) => (e) => norm(w.name) !== '' && same(e.name, w.name) && (norm(e.sub) === '' || norm(w.sub) === '') && e.y === '',
      (w) => (e) => norm(e.name) === '' && norm(e.sub) === '' && e.y !== '' && e.y === w.y, // education: school empty, year set
      () => (e) => norm(e.name) === '' && norm(e.sub) === '' && e.y === '',
    ];
    let left = want.map((_, w) => w);
    for (const pass of passes) left = left.filter((w) => !take(w, pass(want[w])));
    const room = Math.max(0, want.length - existing.length);
    const toAdd = left.slice(0, room);
    for (const w of left.slice(room)) unpaired.push(w);
    const surplus = existing.filter((e) => !used.has(e.n)).map((e) => e.n);
    return { pairs, toAdd, unpaired, surplus };
  }

  // School search queries, by rule from the profile data (measured on Roche 2026-12-16: "St. Aldwick" and "NBU" find
  // nothing, "Aldwick" finds "Universität Saint Aldwick": the catalogue writes "Saint", and acronyms are not indexed).
  // Order: the place's distinctive word, the longest distinctive word of the names, the names as written, acronyms.
  // Generic words (University, Institute, of, St./Saint/Sankt, ...) are never a query alone. At most 4.
  // rule: true = the policy may match results against this query; 'exact' = only an exact (case-insensitive) equal
  // option (acronyms: "IMTA" must never match "ITMA"); false = the query only finds rows (Haiku or the name decides).
  const GENERIC = new Set(['university', 'universität', 'universite', 'université', 'universidad', 'of', 'the', 'and', 'for', 'de', 'des', 'du', 'la', 'le', 'et',
    'institute', 'institut', 'school', 'college', 'école', 'ecole', 'st', 'saint', 'sankt', 'ste', 'now', 'formerly', 'former', 'ex',
    'french', 'français', 'francais', 'française', 'swiss', 'german', 'national', 'higher', 'graduate', 'business', 'academy', 'faculty', 'center', 'centre']);
  const isAcronym = (w) => /^[A-Z]{2,6}$/.test(w);
  const words = (t) => String(t || '').replace(/[()—–,/]/g, ' ').replace(/(\p{L})[.-](?=\p{L})/gu, '$1 ').split(/\s+/).map((w) => w.replace(/^[-.'"]+|[-.'"]+$/g, '')).filter(Boolean);
  const distinct = (w) => !isAcronym(w) && w.length >= 4 && !GENERIC.has(w.toLowerCase().replace(/\.$/, ''));
  // Optional bank data: aliases (same institution) give extra queries; successors are never queries here (they are
  // a fallback, see fillSchool). Order: the place word first only when the name itself contains it (NBU: "Aldwick",
  // measured), then acronyms (exact only), each alias's longest distinctive word, the place word if not used yet
  // (broad: "Brevont"), then full aliases (exact) and the names as written. Max 4 (6 with aliases).
  function schoolQueries(school, institution = '', location = '', aliases = []) {
    const out = [];
    const max = aliases.length ? 6 : 4;
    const add = (q, rule) => { q = String(q || '').replace(/\s+/g, ' ').trim(); if (q && out.length < max && !out.some((o) => norm(o.q) === norm(q))) out.push({ q, rule }); };
    const names = [school, institution, ...aliases];
    const nameWords = names.flatMap(words);
    const placeText = location || /\bof\s+([^()]+)/i.exec(String(school || ''))?.[1] || ''; // no location: "University of X"
    const place = String(placeText).split(',')[0].replace(/^(st\.?|saint|sankt|ste\.?)\s+/i, '').split(/[-\s]+/).filter(distinct)[0];
    const placeInName = place && nameWords.some((w) => norm(w) === norm(place));
    if (placeInName) add(place, false);
    for (const w of nameWords.filter(isAcronym)) add(w, 'exact');
    const longest = (t) => words(t).filter(distinct).sort((x, y) => y.length - x.length)[0];
    if (!aliases.length) add(longest(`${school} ${institution}`), false);
    for (const a of aliases) add(longest(a), false);
    if (place && !placeInName) add(place, false);
    for (const a of aliases) if (!isAcronym(a)) add(a, 'exact');
    add(school, true);
    add(institution, true);
    return out;
  }
  // The pick for a school query: never a near-spelling of an acronym.
  // excluded: do_not_confuse (never) and successors (only in the fallback). An option equal to the name or an alias
  // is the institution itself, whatever the query.
  function pickSchool(options, wanted, q, excluded = [], aliases = []) {
    options = options.filter((o) => !excluded.some((d) => norm(d) === norm(o)));
    const exact = options.find((o) => [wanted, ...aliases].some((n) => norm(o) === norm(n)));
    if (exact) return exact;
    if (q?.rule === 'exact') return options.find((o) => norm(o) === norm(q.q)) ?? null;
    if (q?.rule === true) return pickOption(options, q.q);
    return null;
  }

  // Exact (case-insensitive), else the shortest option starting with wanted, else the shortest containing it.
  // Never a fallback "first option": no match -> null.
  function pickOption(options, wanted) {
    const w = norm(wanted);
    if (!w) return null;
    const shortest = (xs) => xs.sort((a, b) => a.length - b.length)[0] ?? null;
    return options.find((o) => norm(o) === w)
      ?? shortest(options.filter((o) => norm(o).startsWith(w)))
      ?? shortest(options.filter((o) => norm(o).includes(w)));
  }

  // Retry query after an empty search: the first two words; a one- or two-word query is retried as is.
  function shorterQuery(text) {
    const words = String(text).trim().split(/\s+/);
    return words.slice(0, 2).join(' ');
  }

  // Language level from the visible options, by rule (CEFR level from the profile: native / C2 / C1 / ...).
  // Shortest option matching the first rule that matches anything; no rule hit -> null (Haiku or the user decides).
  const LEVEL_RULES = {
    native: [/native|mother/i, /bilingual/i, /fluent/i, /\bc2\b/i],
    c2: [/\bc2\b/i, /bilingual|fluent|proficient/i, /advanced|expert/i],
    c1: [/\bc1\b/i, /advanced/i, /fluent/i, /proficient/i],
    b2: [/\bb2\b/i, /upper.?intermediate/i],
    b1: [/\bb1\b/i, /intermediate/i],
    a2: [/\ba2\b/i, /elementary|basic/i],
    a1: [/\ba1\b/i, /beginner|basic/i],
  };
  function pickLevel(options, level) {
    for (const re of LEVEL_RULES[norm(level)] || []) {
      const hits = options.filter((o) => re.test(o) && !/^select\b/i.test(o)).sort((a, b) => a.length - b.length);
      if (hits.length) return hits[0];
    }
    return null;
  }

  // apply.json written before this version's fields fills less without saying why: the side panel keeps Fill
  // disabled while this returns anything.
  const MIN_GENERATED = '2026-12-16T00:00:00Z'; // languages + school details (aliases) appeared in apply.json that day
  function staleApplyData(data) {
    const missing = [];
    if (!(String(data?.generated || '') >= MIN_GENERATED)) missing.push(`generated before ${MIN_GENERATED.slice(0, 10)}`);
    if (!Array.isArray(data?.languages)) missing.push('languages');
    if ((data?.education || []).some((e) => !('institution' in e) || !('aliases' in e))) missing.push('education school details');
    return missing;
  }

  // Degree listbox: the code ("MS"), then the full text, then the option naming the degree level
  // (Roche: "Master / Higher University Degree / Diploma"). Rule-based; never an arbitrary first option.
  const DEGREE_LEVELS = [
    [/^mba$|\bmba\b/i, [/\bmba\b/i, /master/i]],
    [/^m(s|a|sc|as|eng|phil|res)$|\bmaster/i, [/master/i]],
    [/^b(s|a|sc|eng)$|\bbachelor/i, [/bachelor/i]],
    [/^(phd|md|dphil)$|ph\.?\s?d|doctor/i, [/ph\.?\s?d|doctor/i]],
  ];
  function pickDegree(options, code, text) {
    // The code only matches whole: "MA" is inside "Primary Education Degree".
    const direct = options.find((o) => code && norm(o) === norm(code)) ?? pickOption(options, text);
    if (direct) return direct;
    const level = DEGREE_LEVELS.find(([re]) => re.test(String(code ?? '')) || re.test(String(text ?? '')));
    for (const re of level?.[1] || []) {
      const hits = options.filter((o) => re.test(o)).sort((a, b) => a.length - b.length);
      if (hits.length) return hits[0];
    }
    return null;
  }

  function companyMatchesHost(company, host) {
    const first = alnum(String(company).trim().split(/\s+/)[0]);
    return first.length >= 3 && alnum(host).includes(first);
  }

  function formatForClaude(unmatched) {
    const blocks = unmatched.map((u) => [
      `Field: ${u.label || u.field} (${u.field})`,
      `Wanted: ${u.wanted}`,
      ...(u.stage ? [`Stage: ${u.stage}`] : []),
      `Source: ${u.source}`,
      u.options.length ? ['Options:', ...u.options.map((o) => `- ${o}`)].join('\n') : 'Options: (none found on the page)',
    ].join('\n'));
    return ['Workday unmatched options — pick one option per field, verbatim, or "none":', ...blocks].join('\n\n');
  }

  // A fill step's trusted-input request -> the chrome.debugger commands that replay it.
  // { click: [x, y] } (CSS px, main-frame viewport) | { text } (one insertText) | { keys } (one key per char) | { key: name }.
  const NAMED = { Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], ArrowDown: [40] };
  function keyPress(k) {
    let p;
    if (NAMED[k]) p = { key: k, code: k, windowsVirtualKeyCode: NAMED[k][0], text: NAMED[k][1] };
    else {
      const up = k.toUpperCase();
      const code = /\d/.test(k) ? `Digit${k}` : /[a-z]/i.test(k) ? `Key${up}` : '';
      p = { key: k, code, windowsVirtualKeyCode: /[\da-z]/i.test(k) ? up.charCodeAt(0) : 0, text: k };
    }
    const { text, ...rest } = p;
    return [['Input.dispatchKeyEvent', text ? { type: 'keyDown', ...p, unmodifiedText: text } : { type: 'rawKeyDown', ...rest }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', ...rest }]];
  }
  function cdpInput(m) {
    if (m.click) {
      const [x, y] = m.click, at = { x, y, button: 'left', clickCount: 1 };
      return [['Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }],
        ['Input.dispatchMouseEvent', { type: 'mousePressed', ...at, buttons: 1 }],
        ['Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, buttons: 0 }]];
    }
    if (m.text != null) return [['Input.insertText', { text: String(m.text) }]];
    if (m.keys != null) return [...String(m.keys)].flatMap(keyPress);
    if (m.key) return keyPress(m.key);
    throw new Error(`unknown input request ${JSON.stringify(m)}`);
  }

  // Diagnostics: outerHTML clipped to max chars, with every value="…" the filler did not type itself redacted
  // (hidden inputs can carry session tokens; other fields are the owner's data).
  function trimHtml(html, typed = new Set(), max = 20000) {
    const s = String(html ?? '').replace(/\svalue="([^"]*)"/g, (m, v) => (v === '' || typed.has(v) ? m : ' value="[redacted]"'));
    return s.length > max ? `${s.slice(0, max)}…[+${s.length - max} chars]` : s;
  }
  // Keeps every field that did not end filled, plus every listbox/prompt field whatever the outcome.
  function buildDiagnostics({ version, url, zoom, traces = [], input = 'trusted (chrome.debugger)', attach = null, picker = null, plan = null, data = null, created = new Date().toISOString() }) {
    const status = (t) => (t.filled ? 'filled' : t.ok ? 'OK' : t.notAsked ? 'not asked' : 'NOT filled');
    const fields = traces.filter((t) => status(t) === 'NOT filled' || t.kind);
    return {
      kind: 'career-ops workday fill diagnostics', version, created, zoom, input, attach, picker, plan, data,
      url: String(url ?? '').split(/[?#]/)[0], // query/hash can carry tokens
      summary: traces.map((t) => `${status(t)}: ${t.field}${t.kind ? ` [${t.kind} ${t.targetId}]` : ''}${t.reason ? ` (${t.reason})` : ''}`),
      fields,
    };
  }

  // ---- attach-failure forensics ----
  // Injected (ISOLATED world, the executeScript default) on attach failure: every frame-like element in the light
  // DOM and in open AND closed shadow roots (chrome.dom.openOrClosedShadowRoot: content-script API, no permission),
  // with its host chain. Self-contained: executeScript serializes this function's source.
  function collectFrames() {
    const frames = [], customTags = new Set();
    const shadowOf = (e) => { try { return globalThis.chrome?.dom?.openOrClosedShadowRoot?.(e) || e.shadowRoot || null; } catch { return e.shadowRoot || null; } };
    const walk = (root, chain) => {
      for (const e of root.querySelectorAll('*')) {
        const tag = e.tagName.toLowerCase();
        if (tag.includes('-')) customTags.add(tag);
        if (/^(iframe|frame|embed|object|portal)$/.test(tag)) {
          const src = e.src || e.data || e.getAttribute('src') || e.getAttribute('data') || '';
          frames.push({ tag, src: String(src).split(/[?#]/)[0], path: [...chain, tag].join(' > ') });
        }
        const sr = shadowOf(e);
        if (sr) walk(sr, [...chain, tag]);
      }
    };
    walk(document, []);
    return { frames, customTags: [...customTags].sort(), windowFrames: window.frames.length };
  }

  const KNOWN_EXTENSIONS = {
    ghmbeldphafepmbegfdlkpapadhbakde: 'Proton Pass', kbfnbcaeplbcioakkpcpgfkobkghlhen: 'Grammarly',
    fdjamakpfbbddfjaooikfcpapjohcfmg: 'Dashlane', iapifmceeokikomajpccajhjpacjmibe: 'Auto Clicker - AutoFill',
    njgehaondchbmjmajphnhlojfnbfokng: 'Video Downloader PLUS', mlomiejdfkolichcflejclcbmpeaniij: 'Ghostery',
    nkbihfbeogaeaoehlefnkodbefgpgknn: 'MetaMask',
  };
  // Every chrome-extension:// URL among the collected frames / frame hrefs -> [{ id, name, url }] (deduped by URL).
  function extensionFrames(urls) {
    const out = new Map();
    for (const u of urls) {
      const m = /^chrome-extension:\/\/([a-p]{32})(\/[^?#]*)?/.exec(String(u || ''));
      if (m && !out.has(m[0])) out.set(m[0], { id: m[1], name: KNOWN_EXTENSIONS[m[1]] || `unknown extension ${m[1]}`, url: m[0] });
    }
    return [...out.values()];
  }

  globalThis.CareerOpsWorkday = {
    map, stepOf, blockNumbers, fieldId, dateIds, cdpInput, trimHtml, buildDiagnostics, collectFrames, extensionFrames,
    workKey: key, eduKey: key, pairBlocks, schoolQueries, pickSchool, pickLevel, staleApplyData, pickOption, pickDegree, shorterQuery, companyMatchesHost, formatForClaude,
  };
})();
