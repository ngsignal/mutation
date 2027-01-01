import * as current from '../src/index';
// Extracted by scripts/compare.mjs.
import * as base from '../.compare/src/index';

/** The public API only: a refactoring of the internals must not break the comparison. */
export type Library = typeof current;

export const versions = { current, base: base as unknown as Library };

/** More runs find rarer differences: `RUNS=50000 npm run test:compare`. */
export const numRuns = Number(process.env['RUNS'] ?? 5000);
