// Plays the same random scenarios on this code and on another version, and fails if a caller could tell
// them apart: `npm run test:compare`, or `npm run test:compare -- v0.16.0`. Default: origin/main.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const ref = process.argv[2] ?? 'origin/main';
const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' });

rmSync('.compare', { recursive: true, force: true });
mkdirSync('.compare');
run('git', 'archive', '--output=.compare/base.tar', ref, 'src');
run('tar', '-xf', '.compare/base.tar', '-C', '.compare');
console.log(`Comparing with ${ref}`);
try {
  run('npx', 'vitest', 'run', '--config', 'vitest.compare.config.ts');
} catch {
  process.exitCode = 1;
}
