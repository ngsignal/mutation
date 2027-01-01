## What does this PR do?

<!-- One or two sentences: what changes, and why. -->

## Related issue

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Breaking change (public API or documented behavior)
- [ ] Refactoring (no behavior change)
- [ ] Documentation
- [ ] Demo (`examples/demo`)
- [ ] CI or tooling

## Bug fix

<!-- Delete this section if the PR fixes no bug. -->

- **Symptom:** what the caller saw, and since which version.
- **Root cause:** why it happened.
- **Regression test:** the spec that fails without this fix.

## New feature

<!-- Delete this section if the PR adds no feature. -->

- **API:** the new option, function or type, with a short usage snippet.
- **Need:** what an app is stuck on, and what happens on `main` today (reproduced, not guessed).
- **Why in the library:** what an app can already write, and where it falls short of a recipe.
- **Cost:** lines added to `src/`, specs excluded.

## Breaking change

<!-- Delete this section if nothing breaks. -->

What callers must change, as written in the CHANGELOG entry.

## How to test

<!-- The specs that cover the change, and anything worth checking by hand (demo, real HttpClient call). -->

## Screenshots or recordings

<!-- Demo changes only. Delete this section otherwise. -->

## Checklist

- [ ] Self-reviewed the diff
- [ ] `npm run lint`, `typecheck`, `test:coverage` (100%) and `build` pass locally
- [ ] `npm run check:exports` passes, if an entry point, export or import path changed
- [ ] `npm run test:rxjs6` passes, if `rxjs-interop` or `http` changed
- [ ] No Angular API newer than v21.2, no new dependency, no decorator in `src/`
- [ ] Test added or updated in the matching `*.spec.ts`
- [ ] `Feature:` or `Fix:` entry under `## Unreleased` in the CHANGELOG, and README or `docs/` updated, if the public API or behavior changes
- [ ] CI green: `build-and-test`, `demo`, `angular-compat`, `rxjs-compat`
