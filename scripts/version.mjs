#!/usr/bin/env node
// Release versions, kept identical across the npm packages and the Python server.
//
//   node scripts/version.mjs set 0.2.0     write the version everywhere
//   node scripts/version.mjs check v0.2.0  exit 1 unless every package has this version (release CI)
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const packages = readdirSync(join(root, 'packages')).map((p) => join(root, 'packages', p, 'package.json'));
const pyproject = join(root, 'server/python/pyproject.toml');
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function current() {
  const out = packages.map((f) => [f, JSON.parse(readFileSync(f, 'utf8')).version]);
  const py = /^version = "([^"]+)"$/m.exec(readFileSync(pyproject, 'utf8'))?.[1];
  out.push([pyproject, py]);
  return out;
}

const [cmd, arg] = process.argv.slice(2);
const version = arg?.replace(/^v/, '');
if (!version || !SEMVER.test(version) || !['set', 'check'].includes(cmd)) {
  console.error('usage: version.mjs set|check <semver>');
  process.exit(2);
}
if (cmd === 'set') {
  for (const f of packages) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    d.version = version;
    writeFileSync(f, JSON.stringify(d, null, 2) + '\n');
  }
  writeFileSync(
    pyproject,
    readFileSync(pyproject, 'utf8').replace(/^version = "[^"]+"$/m, `version = "${version}"`),
  );
  console.log(`version ${version} written; run \`uv lock\` in server/python and add a CHANGELOG entry`);
} else {
  const wrong = current().filter(([, v]) => v !== version);
  for (const [f, v] of wrong) console.error(`${f.replace(root, '')}: ${v} (expected ${version})`);
  if (!readFileSync(join(root, 'CHANGELOG.md'), 'utf8').includes(`## [${version}]`)) {
    console.error(`CHANGELOG.md has no "## [${version}]" section`);
    process.exit(1);
  }
  if (wrong.length) process.exit(1);
  console.log(`all packages are at ${version}`);
}
