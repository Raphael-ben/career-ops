const $ = (id) => document.getElementById(id);
const W = globalThis.CareerOpsWorkday;
let pkg = null; // { data, files }
let lastReport = null;

const warn = (msg) => { $('warn').textContent = msg || ''; };
$('ver').textContent = `v${chrome.runtime.getManifest().version} · trusted input (chrome.debugger)`;
$('loaded').textContent = 'Loaded: nothing (pick the application folder)'; // never restored: a reload needs a new pick

// ---- trusted input: a chrome.debugger session on the Workday tab, held only while a fill runs ----
// workday-fill.js (content script) does the DOM work and sends { cdp: request } here; we replay it as
// real mouse/keyboard input (CDP Input.*), which Workday cannot tell from the owner's own.
// Chromium refuses attach (and drops a live session) while ANY frame in the tab is another extension's
// chrome-extension:// page (debugger_api.cc ExtensionMayAttachToRenderFrameHost -> IsRestrictedUrl), and
// attaching by targetId runs the same check. Then we reply { synthetic: true } and the content script
// falls back to standard (untrusted) DOM events for the rest of the run.
let session = null; // { tabId, lost: reason | null, synthetic: reason | null }

// Panel closed mid-fill: release the tab (best effort; the browser may not finish the call before the page is gone).
window.addEventListener('pagehide', () => { if (session) chrome.debugger.detach({ tabId: session.tabId }).catch(() => {}); });

chrome.debugger.onDetach.addListener((src, reason) => {
  if (!session || src.tabId !== session.tabId) return;
  if (reason === 'canceled_by_user') session.lost = 'The debugging banner was dismissed, so the fill stopped. Click Fill again and leave the banner open until it finishes.';
  else session.synthetic = `the debugger was detached (${reason})`;
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg?.cdp || !session || sender.tab?.id !== session.tabId) return false; // only the tab being filled
  (async () => {
    if (session.lost) throw new Error(session.lost);
    if (session.synthetic) return { synthetic: true };
    for (const [method, params] of W.cdpInput(msg.cdp)) await chrome.debugger.sendCommand({ tabId: session.tabId }, method, params);
    return {};
  })().then(reply, (e) => reply(session?.synthetic && !session.lost ? { synthetic: true }
    : { error: session?.lost || e.message, fatal: !!session?.lost || /detached|not attached|no tab/i.test(e.message) }));
  return true;
});

// ---- Haiku picker: local helper (picker-server.mjs) asked only when the rule-based match finds nothing ----
const PICKER = 'http://127.0.0.1:8765';
let picker = { reachable: false, probeStatus: null, probeError: null, calls: 0 }; // recorded in the diagnostics
async function pickerStatus() {
  picker = { reachable: false, probeStatus: null, probeError: null, calls: 0 };
  try {
    const r = await fetch(`${PICKER}/health`, { signal: AbortSignal.timeout(1500) });
    Object.assign(picker, { reachable: r.ok, probeStatus: r.status });
  } catch (e) { picker.probeError = `${e.name}: ${e.message}`; }
  $('picker').textContent = picker.reachable ? 'Haiku picker: on'
    : `Haiku picker: off (${picker.probeStatus ? `HTTP ${picker.probeStatus}` : picker.probeError}; start: node career-ops/extension/picker-server.mjs)`;
  return picker.reachable;
}
pickerStatus();
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg?.pick || !session || sender.tab?.id !== session.tabId) return false; // only the tab being filled
  picker.calls++;
  fetch(`${PICKER}/pick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msg.pick), signal: AbortSignal.timeout(35000) })
    .then((r) => (r.ok ? r.json() : { choice: null, reason: `picker HTTP ${r.status}` }))
    .then(reply, (e) => reply({ choice: null, reason: `picker unreachable: ${e.message}` }));
  return true;
});

// Resolves { value, synthetic, attachInfo }: synthetic is why trusted input was unavailable (null when it ran).
async function withDebugger(tab, fn) {
  const target = { tabId: tab.id };
  const s = session = { tabId: tab.id, lost: null, synthetic: null };
  let attachInfo = null;
  try {
    await chrome.debugger.attach(target, '1.3');
  } catch (e) {
    s.synthetic = /already attached/i.test(e.message)
      ? 'another debugger is attached to this tab (DevTools open on it, or another extension)'
      : `could not attach to the tab: ${e.message}`;
    attachInfo = await attachFailureInfo(tab, e.message);
  }
  try {
    // The side panel has focus, not the page: emulate page focus so focus/blur (and Workday's commit on blur) fire.
    if (!s.synthetic) await chrome.debugger.sendCommand(target, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    return { value: await fn(), synthetic: s.synthetic, attachInfo };
  } finally {
    session = null;
    if (!attachInfo && !s.lost) await chrome.debugger.detach(target).catch(() => {});
  }
}

// What the diagnostics need to name the frame that blocks attach (no "webNavigation"/"management" permission):
// light DOM + open/closed shadow roots of the top document, plus location.href of every frame we can script.
async function attachFailureInfo(tab, error) {
  const info = { error, tabId: tab.id, url: String(tab.url || '').split(/[?#]/)[0], title: tab.title || '' };
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: W.collectFrames });
    Object.assign(info, { framesInTopDocument: result.frames, customTags: result.customTags, windowFrames: result.windowFrames });
  } catch (e) { info.framesInTopDocument = `not readable: ${e.message}`; }
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => location.href });
    info.frameHrefs = res.map((r) => ({ frameId: r.frameId, href: String(r.result || '').split(/[?#]/)[0] }));
  } catch (e) { info.frameHrefs = `error: ${e.message}`; }
  const urls = [...(Array.isArray(info.framesInTopDocument) ? info.framesInTopDocument.map((f) => f.src) : []),
    ...(Array.isArray(info.frameHrefs) ? info.frameHrefs.map((f) => f.href) : [])];
  info.blockers = W.extensionFrames(urls);
  return info;
}

const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});

async function loadFolder(fileList) {
  const all = [...fileList];
  // A folder picker lists every file under the picked folder, subfolders included: picking the company folder gave
  // the first application's apply.json (live 2026-12-16: Roche 2026-12-10 instead of 2026-12-16). One only.
  const applies = all.filter((f) => f.name === 'apply.json');
  if (applies.length > 1) throw new Error(`This folder holds ${applies.length} applications (${applies.map((f) => (f.webkitRelativePath || f.name).split('/').slice(-2, -1)[0] || f.name).join(', ')}): pick the job folder itself.`);
  const apply = applies[0];
  if (!apply) throw new Error('apply.json not found — run: node apply-data.mjs <folder>');
  const data = JSON.parse(await apply.text());
  if (data.schema !== 1) throw new Error(`Unsupported apply.json schema: ${data.schema}`);
  const files = [];
  for (const name of Object.values(data.files || {}).filter(Boolean)) {
    const f = all.find((x) => x.name === name);
    if (!f) throw new Error(`File named in apply.json is missing: ${name}`);
    files.push({ name: f.name, type: f.type || 'application/pdf', base64: await toBase64(f) });
  }
  const source = (apply.webkitRelativePath || apply.name).split('/').slice(0, -1).join('/') || '(files picked one by one)';
  return { data, files, applyFile: apply, applyText: await apply.text(), source };
}

async function onPick(ev) {
  warn('');
  $('report').textContent = '';
  pkg = null;
  $('fill').disabled = true;
  $('pkg').textContent = '';
  $('loaded').textContent = 'Loaded: nothing (pick the application folder)';
  try {
    pkg = await loadFolder(ev.target.files);
    const { job, generated } = pkg.data;
    $('pkg').textContent = `${job.company} — ${job.role}`;
    $('loaded').textContent = `Loaded: ${pkg.source} · apply.json generated ${generated}`;
    const missing = W.staleApplyData(pkg.data);
    if (missing.length) {
      warn(`Old data loaded (generated ${generated}; missing: ${missing.join(', ')}). Regenerate it if needed (node career-ops/apply-data.mjs <folder>) and pick the application folder again.`);
      return; // Fill stays disabled: a real fill must not start on stale data
    }
    $('fill').disabled = false;
  } catch (e) {
    warn(e.message);
  }
}

async function fillStep() {
  warn('');
  $('report').textContent = '';
  $('copyClaude').hidden = true;
  $('diag').textContent = '';
  const pkgLine = $('pkg').textContent;
  $('fill').disabled = true;
  $('pkg').textContent = 'Filling… (this can take a minute)';
  try {
    // The folder was read when picked: if apply.json changed on disk since, the browser refuses the old File (or the
    // text differs). Stop rather than fill from stale data. (Brave disables showDirectoryPicker: no live handle.)
    let now = null;
    try { now = await pkg.applyFile.text(); } catch { now = null; }
    if (now !== pkg.applyText) throw new Error('apply.json changed on disk since you picked the folder: pick the folder again, then Fill.');
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) throw new Error('No active tab');
    const host = new URL(tab.url).hostname;
    if (!W.companyMatchesHost(pkg.data.job.company, host)) {
      warn(`Warning: tab host ${host} does not look like ${pkg.data.job.company}. Continuing anyway.`);
    }
    const zoom = await chrome.tabs.getZoom(tab.id);
    if (zoom !== 1) warn(`Page zoom is ${Math.round(zoom * 100)}%: set it to 100% (Cmd+0) if clicks land on the wrong element.`);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['ats/workday.js', 'fill/workday-fill.js'],
    });
    const pickerOn = await pickerStatus();
    const dryRun = $('dry').checked;
    // Picks remembered across runs (wanted -> chosen, per site and field): side panel localStorage, no extra permission.
    const choices = JSON.parse(localStorage.getItem('careerOpsChoices') || '{}');
    const runFill = () => chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (data, files, opts) => globalThis.CareerOpsFill.run(data, files, opts),
      args: [pkg.data, pkg.files, { picker: pickerOn, dryRun, choices }],
    });
    // Check only reads the page: no debugger session (no banner, no focus emulation), no input of any kind.
    const { value: [res], synthetic, attachInfo } = dryRun ? { value: await runFill(), synthetic: null, attachInfo: null } : await withDebugger(tab, runFill);
    lastReport = res.result;
    if (!dryRun && res.result?.choices) localStorage.setItem('careerOpsChoices', JSON.stringify({ ...choices, ...res.result.choices }));
    renderReport(res.result);
    if (pickerOn) $('picker').textContent = `Haiku picker: on · ${picker.calls} call(s) this fill`;
    const notes = [];
    if (res.result?.aborted) notes.push(`Fill stopped: ${res.result.aborted}`);
    const blockers = attachInfo?.blockers || [];
    if (blockers.length) notes.push(`Trusted input blocked by ${blockers.map((b) => `${b.name} (${b.url})`).join(', ')}. Turn it off for this site, reload the page, Fill again. Used standard input this time.`);
    else if (synthetic) notes.push(`Trusted input unavailable: ${synthetic}${attachInfo ? ' (blocking frame not found)' : ''}; used standard input (some fields may not commit, check the report).`);
    if (notes.length) warn(notes.join(' '));
    await saveDiagnostics(res.result, zoom, synthetic, attachInfo);
  } catch (e) {
    warn(`Fill failed: ${e.message}`);
  } finally {
    $('pkg').textContent = pkgLine;
    $('fill').disabled = false;
  }
}

function renderReport(report) {
  const root = $('report');
  root.textContent = '';
  const add = (text, hint) => {
    const d = document.createElement('div');
    d.className = 'item';
    d.textContent = text;
    if (hint) {
      const h = document.createElement('div');
      h.className = 'hint';
      h.textContent = hint;
      d.appendChild(h);
    }
    root.appendChild(d);
    return d;
  };
  if (report == null) { warn('Fill returned no report — check the page console'); return; }
  if (report.step === null) { add('Nothing to fill on this step.'); return; }
  if (report.plan?.length || $('dry').checked) {
    add(`Check only: nothing was clicked or typed. ${report.plan.length} planned action(s):`, report.plan.map((p) => `${p.field}: ${p.action}`).join('\n') || 'none');
  }
  const ok = report.ok || [];
  const notAsked = report.skipped.filter((s) => s.reason === 'not asked on this form');
  add(`Filled ${report.filled.length} field(s) on ${report.step}${ok.length ? `; ${ok.length} already correct` : ''}.`, ok.map((o) => `${o.field}: ${o.why}`).join('\n') || undefined);
  for (const s of report.skipped) if (!notAsked.includes(s)) add(`Skipped: ${s.field}`, `wanted: ${s.wanted} — ${s.reason}`);
  if (notAsked.length) add(`Not asked on this form: ${notAsked.map((s) => s.field).join(', ')}`);
  for (const u of report.unmatchedOptions) {
    const row = add(`No option match: ${u.label || u.field}`, `wanted: ${u.wanted}\nstage: ${u.stage || '-'}\noptions: ${u.options.join(' | ')}`);
    row.querySelector('.hint').style.whiteSpace = 'pre-wrap';
  }
  $('copyClaude').hidden = !report.unmatchedOptions.length;
}

// Diagnostics: written to ~/Downloads/career-ops/workday-fill-diagnostics.json (overwritten each fill), and
// copyable. The package folder is not writable: it is picked with <input webkitdirectory> (no File System
// Access handle), and Brave disables showDirectoryPicker by default.
let lastDiag = null;
// Timestamped copies are capped: the newest KEEP_DIAG stay, older ones this browser downloaded are deleted (file and
// download-history entry). Copies made outside this browser's download history cannot be reached: clear by hand.
const KEEP_DIAG = 20;
async function pruneDiagnostics() {
  const items = await chrome.downloads.search({ filenameRegex: 'workday-fill-diagnostics-\\d{8}-\\d{6}', orderBy: ['-startTime'], exists: true, state: 'complete' });
  for (const it of items.slice(KEEP_DIAG)) {
    await chrome.downloads.removeFile(it.id).catch(() => {});
    await chrome.downloads.erase({ id: it.id }).catch(() => {});
  }
}
async function saveDiagnostics(report, zoom, synthetic, attachInfo) {
  const d = report?.diagnostics;
  if (!d) return;
  const input = synthetic ? `standard (untrusted) events: trusted input unavailable: ${synthetic}` : 'trusted (chrome.debugger)';
  lastDiag = JSON.stringify(W.buildDiagnostics({ version: chrome.runtime.getManifest().version, url: d.url, zoom, traces: d.traces, input, attach: attachInfo, picker, plan: report.plan?.length ? report.plan : null,
    data: pkg && { generated: pkg.data.generated, hasLanguages: Array.isArray(pkg.data.languages), hasAliases: (pkg.data.education || []).every((e) => 'aliases' in e), source: pkg.source } }), null, 1);
  $('copyDiag').hidden = false;
  const url = URL.createObjectURL(new Blob([lastDiag], { type: 'application/json' }));
  try {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15); // YYYYMMDD-HHMMSS (UTC)
    await chrome.downloads.download({ url, filename: `career-ops/workday-fill-diagnostics-${stamp}.json`, conflictAction: 'uniquify', saveAs: false });
    const id = await chrome.downloads.download({ url, filename: 'career-ops/workday-fill-diagnostics.json', conflictAction: 'overwrite', saveAs: false });
    await pruneDiagnostics().catch(() => {});
    let path = '';
    for (let i = 0; i < 20 && !path; i++) { path = (await chrome.downloads.search({ id }))[0]?.filename || ''; if (!path) await new Promise((r) => setTimeout(r, 100)); }
    $('diag').textContent = `Diagnostics saved: ${path || 'Downloads/career-ops/workday-fill-diagnostics.json'}`;
  } catch (e) {
    $('diag').textContent = `Diagnostics not saved (${e.message}); use Copy diagnostics.`;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

async function copyForClaude(report) {
  await navigator.clipboard.writeText(W.formatForClaude(report.unmatchedOptions));
  warn(`Copied ${report.unmatchedOptions.length} fields for Claude — paste them into the /jobhunter apply chat.`);
}

$('folder').addEventListener('change', onPick);
$('pick').addEventListener('change', onPick);
$('fill').addEventListener('click', fillStep);
$('copyDiag').addEventListener('click', () => navigator.clipboard.writeText(lastDiag)
  .then(() => warn(`Copied diagnostics (${Math.round(lastDiag.length / 1024)} kB): paste them into the Claude chat.`), (e) => warn(`Copy failed: ${e.message}`)));
$('copyClaude').addEventListener('click', () => copyForClaude(lastReport).catch((e) => warn(`Copy failed: ${e.message}`)));
