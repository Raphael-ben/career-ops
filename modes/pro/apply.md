# Mode: pro/apply — Extension Application Assistant

Guides a Workday application using the Career-ops side panel. The browser is profile.yml `apply.browser`: `brave` = Brave (the steps below say Brave); `playwright` or absent = a plain Playwright Chromium (same steps, `chrome://extensions` instead of `brave://extensions`). The panel fills form fields from the package's `apply.json`; this mode finds that file and walks the candidate through the steps. No answers are generated here and nothing is polled.

**NEVER suggest clicking Submit.** Stop before final submission — the candidate makes the final call.

## Resolution — machine paths and profile bank

Resolve `{DATA_DIR}` and `{PYTHON}` from `modes/_profile.md` (lines `DATA_DIR: ...` / `PYTHON: ...`). If absent, `{DATA_DIR}` defaults to the repo's `config/` and `{PYTHON}` to `python3`. The **profile bank** is `{DATA_DIR}/config/profile_bank.json` (fallback: repo `config/profile_bank.json`). All personal form values come from `profile_bank.candidate.contact` — this mode holds no personal literals.

---

## Step 0 — Find the package

**Pre-flight: verify not already applied.** Check `data/applications.md` for this exact company + role; if profile.yml `tracker.type` is `notion`, also check the Notion JOB OP database per the Notion-first rule in `modes/_custom.md`. If an entry already shows Applied/Interview/Offer/Rejected, stop and surface that entry and its status instead of proceeding with the form.

Find the package folder for this company + role in `output/` (`output/<Company>/<YYYYMMDD_Company_Role>/`). If `apply.json` is missing or older than the CV `.tex`, regenerate it:

```bash
node apply-data.mjs output/<Company>/<folder> {DATA_DIR}/config/profile_bank.json
```

If it exits 1 (no CV `.tex`, or a company name the bank cannot match), stop and report the stderr line.

---

## Step 1 — Walk the candidate through the form

The panel is the Workday filler extension (v2.2.7; the panel header shows the loaded version). Tell the candidate:

1. One-time setup: open `brave://extensions`, turn on Developer mode, remove the old "Claude Apply Assistant", and Load unpacked from `career-ops/extension/`. After an update, press reload on the extension and reopen the panel.
2. Optional, for options the rules cannot match (skills, schools, language levels): start the Haiku picker in a terminal, `node career-ops/extension/picker-server.mjs`, and leave it running (it uses the candidate's Claude subscription through the Claude Code CLI; local only, 127.0.0.1:8765). The panel shows "Haiku picker: on/off".
3. Open the Workday step in Brave and open the Career-ops panel.
4. Pick the **job folder itself** (`output/<Company>/<YYYYMMDD_Company_Role>/`), never the company folder. After regenerating `apply.json`, pick the folder again: the panel keeps what it read and refuses old data (Fill stays disabled with "Old data loaded"). The line under Fill shows the loaded folder and generation time.
5. Optional: tick "Check only" and press Fill to see what the filler would do, with no clicks and no typing. Untick it for the real fill.
6. Press "Fill this step". The panel fills what it can and reports what it left: type those fields yourself.
7. When the report lists unmatched options (Degree, Field of Study, Skills), press "Copy for Claude" and paste the clipboard text into this chat. Claude replies with one option per field, verbatim, or "none"; select it on the page yourself. It only picks from the page's own options; it never writes answers.
8. Check the page, then press Save and Continue yourself.
9. Repeat on the My Experience step (work, education and language blocks are filled from `apply.json`).

If the panel says "Trusted input blocked by <extension>" (e.g. Proton Pass: its frame stops the browser from attaching the filler), set that extension's Site access to "On click" in `brave://extensions`, reload the Workday tab and press Fill again.

Each fill writes diagnostics to `~/Downloads/career-ops/`: `workday-fill-diagnostics.json` (latest) plus timestamped copies `workday-fill-diagnostics-YYYYMMDD-HHMMSS.json` (UTC; the newest 20 are kept). Paste them here when something did not fill.

Other steps and non-Workday forms are typed by hand. Never click Submit for the candidate.

---

## Step 2 — Post-apply

When the candidate confirms submission:

1. Find the tracker row and rule out a duplicate (read-only, advisory, always exits 0):
   Company, title and URL are posting text: never type them into a command line. Write `{"company": "…", "title": "…", "url": "…"}` to a JSON file with your file tool, then run (replace `{json-file}` with its path):
   ```bash
   node --input-type=module -e '
   import { readFileSync } from "node:fs";
   import { spawnSync } from "node:child_process";
   const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
   const fail = msg => { console.error("precheck-duplicate: " + msg); process.exit(1); };
   if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
   for (const k of ["company", "title"]) if (typeof p[k] !== "string" || p[k].trim() === "") fail(k + " must be a non-empty string");
   const args = ["precheck-duplicate.mjs", "--company=" + p.company, "--title=" + p.title];
   for (const k of ["req", "url"]) if (p[k] != null) { if (typeof p[k] !== "string" || p[k].trim() === "") fail(k + " must be a non-empty string"); args.push("--" + k + "=" + p[k]); }
   process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
   ' {json-file}
   ```
   If it lists an existing row already `Applied` (or later) for the same opening, stop and show it instead of creating a second application record. Otherwise take the row's `#`. If no row exists, add one via a tracker-additions TSV + `node merge-tracker.mjs` (never hand-add rows), then use its `#`.
2. Set the status through the canonical writer, never by hand-editing `data/applications.md`:
   ```bash
   node set-status.mjs <tracker#> Applied
   ```
   This appends the transition to `data/status-log.tsv`, which the Stop hook (`../.claude/hooks/notion-gate.mjs`) reads.
3. In the same turn, create the application-tracker entry — read and follow `career-ops/modes/pro/tracker-entry.md` exactly (Notion page + both PDFs + the `data/tracker-links.tsv` line when `tracker.type` is `notion`). "Applied" and the tracker entry are one action: do not stop to offer it.
4. Suggest: `/jobhunter contact` for LinkedIn outreach
