import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const BANK = {
  _meta: { version: 2 },
  experience: [
    {
      id: 'exp_new', company: 'Independent', role: 'Engineer', start: '2026-06', end: null,
      end_status: 'current_indefinite', summary: 's',
      include_only_if: ['tech'], always_include_from: '2027-02-01',
      achievements: [
        { id: 'ach_new_tech', text: 't', surface_in: ['tech'], keywords: ['k'], confidence: 'high' },
        { id: 'ach_new_ops', text: 'o', surface_in: ['operations'], confidence: 'high' },
      ],
    },
    {
      id: 'exp_old', company: 'Old', role: 'R', start: '2020-01', end: '2021-01', end_status: 'completed', summary: 's',
      achievements: [{ id: 'ach_old', text: 'x', surface_in: ['finance'], confidence: 'high' }],
    },
  ],
  rules: {},
};

function run(classifications, today) {
  const dir = mkdtempSync(join(tmpdir(), 'pfj-'));
  writeFileSync(join(dir, 'bank.json'), JSON.stringify(BANK));
  writeFileSync(join(dir, 'classification.json'), JSON.stringify({ classifications }));
  const env = { ...process.env, PROFILE_TODAY: today };
  const r = spawnSync(process.execPath, ['profile-for-job.mjs', join(dir, 'classification.json'), join(dir, 'bank.json')], { cwd: ROOT, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  return { out, exp: out.experiences.find(e => e.id === 'exp_new') };
}

test('before the date, a non-matching classification excludes the block', () => {
  const { out, exp } = run(['finance'], '2027-01-31');
  assert.deepEqual(out._meta.excluded_conditional, ['exp_new']);
  assert.equal(exp._conditional_eligible, false);
});

test('before the date, tech keeps the block with surface_in-filtered bullets', () => {
  const { out, exp } = run(['tech'], '2027-01-31');
  assert.deepEqual(out._meta.excluded_conditional, []);
  assert.equal(exp._conditional_eligible, undefined);
  assert.deepEqual(exp.achievements.map(a => a.id), ['ach_new_tech']);
  assert.equal(exp.achievements[0].keywords, undefined);
});

test('on/after the date, a non-matching classification keeps the block with all bullets', () => {
  const { out, exp } = run(['finance'], '2027-02-01');
  assert.deepEqual(out._meta.excluded_conditional, []);
  assert.equal(exp._conditional_eligible, undefined);
  assert.deepEqual(exp.achievements.map(a => a.id), ['ach_new_tech', 'ach_new_ops']);
  assert.equal(exp.achievements[0].surface_in, undefined);
  // other blocks are untouched by the override
  assert.deepEqual(out.experiences.find(e => e.id === 'exp_old').achievements.map(a => a.id), ['ach_old']);
});
