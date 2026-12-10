// Release gate: type-check, lint, build, full test run with pass/fail counts.
// Exits non-zero on any type error, lint error, build failure or failed test.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (label, args) => {
  console.log(`\n==> ${label}`);
  const r = spawnSync('npm', args, { stdio: 'inherit', shell: true });
  if (r.status !== 0) {
    console.error(`\nverify FAILED at step: ${label}`);
    process.exit(r.status || 1);
  }
};

run('type-check', ['run', 'typecheck']);
run('lint', ['run', 'lint']);
run('build', ['run', 'build']);

console.log('\n==> tests');
const dir = mkdtempSync(join(tmpdir(), 'verify-'));
const out = join(dir, 'results.json');
const t = spawnSync('npx', ['vitest', '--run', '--reporter=default', '--reporter=json', `--outputFile=${out}`], {
  stdio: 'inherit',
  shell: true,
});
let passed = 0;
let failed = 0;
try {
  const j = JSON.parse(readFileSync(out, 'utf8'));
  passed = j.numPassedTests;
  failed = j.numFailedTests;
} catch {
  failed = -1;
}
rmSync(dir, { recursive: true, force: true });
console.log(`\nTests passed: ${passed}`);
console.log(`Tests failed: ${failed < 0 ? 'unknown (no results)' : failed}`);
if (t.status !== 0 || failed !== 0) {
  console.error('verify FAILED: tests did not pass');
  process.exit(t.status || 1);
}
console.log('\nverify OK');
