import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../extension/ats/workday.js');
const W = globalThis.CareerOpsWorkday;

test('stepOf', () => {
  assert.equal(W.stepOf(['x', 'applyFlowMyExpPage']), 'myExp');
  assert.equal(W.stepOf(['applyFlowMyInfoPage']), 'myInfo');
  assert.equal(W.stepOf(['applyFlowVoluntaryDisclosuresPage']), null);
});

test('blockNumbers keeps DOM order and dedups', () => {
  const ids = ['workExperience-42--jobTitle', 'workExperience-42--location', 'workExperience-9--jobTitle', 'education-3--schoolName'];
  assert.deepEqual(W.blockNumbers(ids, 'workExperience'), [42, 9]);
});

test('fieldId and dateIds', () => {
  assert.equal(W.fieldId('education', 3, 'degree'), 'education-3--degree');
  assert.deepEqual(W.dateIds('workExperience', 9, 'startDate'), {
    month: 'workExperience-9--startDate-dateSectionMonth-input',
    year: 'workExperience-9--startDate-dateSectionYear-input',
  });
});

test('keys', () => {
  assert.equal(W.workKey(' Acme  SA ', 2017), 'acme sa|2017');
  assert.equal(W.eduKey('', undefined), '');
});

test('pairBlocks: by content (company + title), not by start year; Exemplar twice is told apart by title', () => {
  const want = [
    { name: 'Muster Advisory', sub: 'Senior Analyst - Strategy', y: 2022 },
    { name: 'Exemplar SA', sub: 'Project Manager - Assembly Line', y: 2017 },
    { name: 'Exemplar SA', sub: 'Project Manager - Quality Lab', y: 2015 },
  ];
  const page = [
    { n: 9, name: 'exemplar sa', sub: 'Project Manager - Quality Lab ', y: '' }, // date never committed
    { n: 12, name: 'Muster Advisory', sub: 'Senior Analyst - Strategy', y: 2021 },  // wrong year
    { n: 30, name: 'Exemplar SA', sub: 'Project Manager - Assembly Line', y: 2017 },
  ];
  const r = W.pairBlocks(page, want);
  assert.deepEqual(r.pairs.sort((a, b) => a.wanted - b.wanted), [{ n: 12, wanted: 0 }, { n: 30, wanted: 1 }, { n: 9, wanted: 2 }]);
  assert.deepEqual([r.toAdd, r.unpaired, r.surplus], [[], [], []]);
});

test('pairBlocks: an empty block is reused before Add; Add only when the page has fewer blocks', () => {
  const want = [{ name: 'A', sub: 'x', y: 2020 }, { name: 'B', sub: 'y', y: 2018 }];
  const r = W.pairBlocks([{ n: 120, name: '', sub: '', y: '' }], want);
  assert.deepEqual([r.pairs, r.toAdd], [[{ n: 120, wanted: 0 }], [1]]);
});

test('pairBlocks: surplus on the page -> nothing added, duplicates listed (live Roche: 8 blocks for 5 jobs)', () => {
  const want = [{ name: 'Muster', sub: 'SA', y: 2022 }, { name: 'Exemplar SA', sub: 'PM', y: 2017 }];
  const page = [
    { n: 1, name: 'Muster', sub: 'SA', y: 2022 }, { n: 2, name: 'Muster', sub: 'SA', y: 2022 },
    { n: 3, name: 'Northwind', sub: 'Scout', y: 2021 },
  ];
  const r = W.pairBlocks(page, want);
  assert.deepEqual(r.pairs, [{ n: 1, wanted: 0 }]);
  assert.deepEqual([r.toAdd, r.unpaired, r.surplus], [[], [1], [2, 3]]); // Exemplar not added: the page already has 3 blocks
});

test('schoolQueries: place word first only when the name contains it (NBU: "Aldwick", measured); acronyms exact; max 4', () => {
  assert.deepEqual(W.schoolQueries('NBU - University of St. Aldwick', 'University of St. Aldwick (NBU)', 'St. Aldwick, Switzerland'), [
    { q: 'Aldwick', rule: false }, { q: 'NBU', rule: 'exact' }, { q: 'NBU - University of St. Aldwick', rule: true }, { q: 'University of St. Aldwick (NBU)', rule: true },
  ]);
  assert.equal(W.schoolQueries('NBU - University of St. Aldwick')[0].q, 'Aldwick'); // also without bank data
  assert.deepEqual(W.schoolQueries('IMTA (now NOVA)', 'IMTA (now NOVA) — French Institute for Fictive Mechanics', 'Brevont-Lac, France').map((q) => q.q),
    ['IMTA', 'NOVA', 'Mechanics', 'Brevont']); // "Brevont" is not in the name: broad, last
});

test('pickSchool: an acronym query accepts only the exact acronym ("ITMA" is not "IMTA"); single words never pick by rule', () => {
  assert.equal(W.pickSchool(['ITMA', 'IMTA Group'], 'IMTA (now NOVA)', { q: 'IMTA', rule: 'exact' }), null);
  assert.equal(W.pickSchool(['ITMA', 'IMTA'], 'IMTA (now NOVA)', { q: 'IMTA', rule: 'exact' }), 'IMTA');
  assert.equal(W.pickSchool(['Universität Saint Aldwick'], 'NBU - University of St. Aldwick', { q: 'Aldwick', rule: false }), null);
});

test('schoolQueries with aliases (coordinator order for IMTA): IMTA, NOVA, Mécanique, Mecanique, ..., Brevont last; max 6', () => {
  const q = W.schoolQueries('IMTA (now NOVA)', 'IMTA (now NOVA) — French Institute for Fictive Mechanics', 'Brevont-Lac, France',
    ['Placeholder Institut Français de Mécanique Fictive', 'Placeholder Institut Francais de Mecanique Fictive', 'IMTA']);
  assert.deepEqual(q.map((x) => x.q), ['IMTA', 'NOVA', 'Placeholder', 'Brevont', 'Placeholder Institut Français de Mécanique Fictive', 'Placeholder Institut Francais de Mecanique Fictive']);
  const real = W.schoolQueries('IMTA (now NOVA)', 'x', 'Brevont-Lac, France', ['Institut Français de Mécanique Fictive', 'Institut Francais de Mecanique Fictive', 'French Institute for Fictive Mechanics', 'IMTA']);
  assert.deepEqual(real.map((x) => x.q), ['IMTA', 'NOVA', 'Mécanique', 'Mecanique', 'Mechanics', 'Brevont']);
  assert.ok(real.every((x) => !/^(institut|university|of|st\.?|saint|français)$/i.test(x.q)));
  assert.equal(W.schoolQueries('NBU - University of St. Aldwick').length, 3); // no aliases: still max 4
});

test('pickSchool: do_not_confuse is never picked, even by an exact query', () => {
  assert.equal(W.pickSchool(['ITMA'], 'IMTA (now NOVA)', { q: 'ITMA', rule: 'exact' }, ['ITMA']), null);
  assert.equal(W.pickSchool(['Placeholder Successor'], 'IMTA', { q: 'Mécanique', rule: false }, ['Placeholder Successor']), null); // successors held back
  assert.equal(W.pickSchool(['Institut Français de Mécanique Fictive'], 'IMTA', { q: 'Mécanique', rule: false }, [], ['Institut Français de Mécanique Fictive']), 'Institut Français de Mécanique Fictive');
});

test('pairBlocks: of several copies of a job, the one whose dates match wins; education pairs by year when the school is empty', () => {
  const want = [{ name: 'Muster', sub: 'SA', y: 2022 }];
  const r = W.pairBlocks([{ n: 8, name: 'Muster', sub: 'SA', y: 2011 }, { n: 1522, name: 'Muster', sub: 'SA', y: 2022 }], want);
  assert.deepEqual([r.pairs, r.surplus], [[{ n: 1522, wanted: 0 }], [8]]);
  const edu = W.pairBlocks([{ n: 93, name: '', sub: '', y: 2020 }, { n: 102, name: '', sub: '', y: 2011 }],
    [{ name: 'NBU', sub: '', y: 2020 }, { name: 'IMTA', sub: '', y: 2011 }]);
  assert.deepEqual([edu.pairs, edu.unpaired], [[{ n: 93, wanted: 0 }, { n: 102, wanted: 1 }], []]); // live 19:58: both were unpaired
});

test('pickLevel: CEFR / native by rule from the visible options; no rule hit -> null', () => {
  const opts = ['Select One', 'Beginner', 'Intermediate', 'Advanced', 'Fluent', 'Native'];
  assert.deepEqual(['native', 'C2', 'C1'].map((l) => W.pickLevel(opts, l)), ['Native', 'Fluent', 'Advanced']);
  assert.equal(W.pickLevel(['A1', 'B2', 'C2'], 'C2'), 'C2');
  assert.equal(W.pickLevel(['1', '2', '3'], 'C1'), null);
});

test('pickOption', () => {
  assert.equal(W.pickOption(['BS', 'MS', 'MBA'], 'mba'), 'MBA');
  // live 2026-12-16 Roche: exact, else shortest starting with, else shortest containing; never an arbitrary first
  const fos = ['Convention Business Administration', 'Business Administration/Management', 'Technology and Management-oriented Business Administration'];
  assert.equal(W.pickOption(fos, 'Business Administration'), 'Business Administration/Management');
  assert.equal(W.pickOption(['Engineering Mechanics', 'Mechanical Engineering', 'Precision mechanical engineering'], 'mechanical engineering'), 'Mechanical Engineering');
  assert.equal(W.pickOption(['Applied Python Programming', 'Python (Programming Language)'], 'python'), 'Python (Programming Language)');
  assert.equal(W.pickOption(['Big Data Analytics', 'Data Analytics Tools'], 'analytics'), 'Big Data Analytics'); // no prefix match: shortest containing
  assert.equal(W.pickOption(['Bachelors Degree', 'Post University Degree/MBA'], 'Master of Business Administration (MBA)'), null);
  assert.equal(W.pickOption(['A'], ''), null);
  assert.equal(W.pickOption([], 'x'), null);
});

test('shorterQuery', () => {
  assert.equal(W.shorterQuery('Influence without authority'), 'Influence without');
  assert.equal(W.shorterQuery('Change management'), 'Change management');
  assert.equal(W.shorterQuery('Curiosity'), 'Curiosity');
});

test('companyMatchesHost', () => {
  assert.equal(W.companyMatchesHost('Salesforce', 'salesforce.wd12.myworkdayjobs.com'), true);
  assert.equal(W.companyMatchesHost('Hitachi Energy', 'hitachienergy.wd3.myworkdayjobs.com'), true);
  assert.equal(W.companyMatchesHost('Salesforce', 'hitachienergy.wd3.myworkdayjobs.com'), false);
});

test('formatForClaude', () => {
  const out = W.formatForClaude([
    { field: 'degree', label: 'Degree', wanted: 'MBA', source: 'education[0].degree', options: ['BS', 'MS', 'MBA'] },
    { field: 'skills', label: 'Skills', wanted: 'Python', source: 'skills[0]', options: [] },
  ]);
  assert.equal(out, [
    'Workday unmatched options — pick one option per field, verbatim, or "none":',
    '',
    'Field: Degree (degree)',
    'Wanted: MBA',
    'Source: education[0].degree',
    'Options:',
    '- BS',
    '- MS',
    '- MBA',
    '',
    'Field: Skills (skills)',
    'Wanted: Python',
    'Source: skills[0]',
    'Options: (none found on the page)',
  ].join('\n'));
});

test('collectFrames walks light DOM + open and closed shadow roots, with the host chain', () => {
  const mk = (tag, attrs = {}, kids = [], shadow = null) => ({ tagName: tag.toUpperCase(), attrs, kids, shadow, closed: false,
    getAttribute(a) { return this.attrs[a] ?? null; }, get src() { return this.attrs.src || ''; }, data: '',
    get shadowRoot() { return this.closed ? null : this.shadow; },
    querySelectorAll() { const out = []; const w = (n) => { for (const k of n.kids) { out.push(k); w(k); } }; w(this); return out; } });
  const root = (kids) => ({ kids, querySelectorAll: mk('x').querySelectorAll });
  const pp = mk('protonpass-root-1635', {}, [], root([mk('div', {}, [mk('iframe', { src: 'chrome-extension://ghmbeldphafepmbegfdlkpapadhbakde/dropdown.html?tab=1' })])]));
  pp.closed = true; // invisible to .shadowRoot, reachable only via chrome.dom.openOrClosedShadowRoot
  const gr = mk('grammarly-desktop-integration', {}, [], root([mk('span')]));
  const doc = root([mk('body', {}, [pp, mk('iframe', { src: 'https://www.google.com/recaptcha/x' })]), gr]);
  const saved = { document: globalThis.document, window: globalThis.window, chrome: globalThis.chrome };
  Object.assign(globalThis, { document: doc, window: { frames: { length: 2 } }, chrome: { dom: { openOrClosedShadowRoot: (e) => e.shadow } } });
  try {
    const r = W.collectFrames();
    assert.deepEqual(r.frames, [
      { tag: 'iframe', src: 'chrome-extension://ghmbeldphafepmbegfdlkpapadhbakde/dropdown.html', path: 'protonpass-root-1635 > iframe' },
      { tag: 'iframe', src: 'https://www.google.com/recaptcha/x', path: 'iframe' },
    ]);
    assert.deepEqual(r.customTags, ['grammarly-desktop-integration', 'protonpass-root-1635']);
    assert.equal(r.windowFrames, 2);
    // without chrome.dom the closed root is missed (what v2.1.3/2.1.4 saw: framesInTopDocument [])
    globalThis.chrome = {};
    assert.equal(W.collectFrames().frames.length, 1);
  } finally { Object.assign(globalThis, saved); }
});

test('extensionFrames names known ids from the URL only, dedupes, ignores web frames', () => {
  assert.deepEqual(W.extensionFrames([
    'chrome-extension://ghmbeldphafepmbegfdlkpapadhbakde/dropdown.html', 'https://x.myworkdayjobs.com/',
    'chrome-extension://ghmbeldphafepmbegfdlkpapadhbakde/dropdown.html', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/a.html', '',
  ]), [
    { id: 'ghmbeldphafepmbegfdlkpapadhbakde', name: 'Proton Pass', url: 'chrome-extension://ghmbeldphafepmbegfdlkpapadhbakde/dropdown.html' },
    { id: 'abcdefghijklmnopabcdefghijklmnop', name: 'unknown extension abcdefghijklmnopabcdefghijklmnop', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/a.html' },
  ]);
});

test('pickDegree: code, full text, then the degree level (Roche options, live 2026-12-16)', () => {
  const roche = ['Select One', 'Primary Education Degree', 'High School Diploma', 'Professional / Technical Degree', 'Associates Degree',
    'Further Education Degree', 'Bachelors Degree', 'Master / Higher University Degree / Diploma', 'Ph.D / M.D. / Doctor', 'Post University Degree/MBA'];
  assert.equal(W.pickDegree(roche, 'MS', 'Master of Mechanical Engineering'), 'Master / Higher University Degree / Diploma');
  assert.equal(W.pickDegree(roche, 'MA', 'Master of Arts'), 'Master / Higher University Degree / Diploma'); // not "Primary…" (contains "ma")
  assert.equal(W.pickDegree(roche, 'MBA', 'Master of Business Administration (MBA)'), 'Post University Degree/MBA');
  assert.equal(W.pickDegree(roche, 'BS', 'Bachelor of Science'), 'Bachelors Degree');
  assert.equal(W.pickDegree(roche, 'PhD', 'Doctor of Philosophy'), 'Ph.D / M.D. / Doctor');
  assert.equal(W.pickDegree(['BS', 'MS', 'MBA'], 'MS', 'Master of Science'), 'MS'); // Salesforce-style codes still exact
  assert.equal(W.pickDegree(roche, 'GED', 'General Educational Development'), null); // no rule -> no guess
});

test("staleApplyData: an apply.json without this version's fields keeps Fill disabled (live 2026-12-16: a 2026-12-10 file was loaded)", () => {
  const old = { generated: '2026-12-10T21:25:56.014Z', education: [{ school: 'x' }] };
  assert.deepEqual(W.staleApplyData(old), ['generated before 2026-12-16', 'languages', 'education school details']);
  assert.deepEqual(W.staleApplyData({ generated: '2026-12-16T22:12:27.246Z', languages: [], education: [{ school: 'x', institution: null, aliases: [] }] }), []);
});
