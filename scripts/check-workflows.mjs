#!/usr/bin/env node
// Validates .github/workflows/*.yml before GitHub does: GitHub rejects a workflow with duplicate keys
// without running any job, and generic YAML parsers accept them silently. Also checks that every job has
// `runs-on` and `steps` (or `uses`), and that every `needs` names an existing job. Part of `pnpm lint`.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';

const dir = new URL('../.github/workflows/', import.meta.url).pathname;
let problems = 0;
const fail = (file, msg) => {
  problems++;
  console.error(`${file}: ${msg}`);
};

for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
  const doc = parseDocument(readFileSync(join(dir, file), 'utf8'), { uniqueKeys: true, prettyErrors: true });
  for (const e of doc.errors) fail(file, e.message);
  if (doc.errors.length) continue;
  const wf = doc.toJS();
  if (!wf?.on) fail(file, 'no `on:` trigger');
  const jobs = wf?.jobs ?? {};
  if (Object.keys(jobs).length === 0) fail(file, 'no jobs');
  for (const [name, job] of Object.entries(jobs)) {
    if (job.uses) continue; // reusable workflow call
    if (!job['runs-on']) fail(file, `job "${name}" has no runs-on`);
    if (!Array.isArray(job.steps) || job.steps.length === 0) fail(file, `job "${name}" has no steps`);
    for (const need of [job.needs ?? []].flat())
      if (!(need in jobs)) fail(file, `job "${name}" needs unknown job "${need}"`);
    for (const [i, step] of (job.steps ?? []).entries()) {
      if (!step.run && !step.uses) fail(file, `job "${name}" step ${i + 1} has neither run nor uses`);
    }
  }
}
if (problems) process.exit(1);
console.log('workflows ok');
