# Contributing

Thanks for considering a contribution to `@ngsignal/mutation`.

## Setup

```bash
npm install
npm test
```

## Workflow

- `npm run lint`
- `npm run typecheck`
- `npm run test:coverage`
- `npm run build`

Please make sure all four pass before opening a PR (CI runs the same checks).
Coverage must stay at 100%: CI fails on any uncovered line or branch.

## Guidelines

- Keep `mutation()` low-level and dependency-free. RxJS and `HttpClient` belong only in the
  secondary entry points (`@ngsignal/mutation/rxjs-interop`, `@ngsignal/mutation/http`).
- New behavior and bug fixes must come with a test in the matching `*.spec.ts`.
- Match the existing code style.
- A feature starts from a need you can reproduce on `main`, not from a pattern. The default answer to a new
  option is a recipe in `docs/RECIPES.md`.
- One need per PR, based on `main`: no stacked PRs.
- After a change to `src/core/`, `npm run test:compare` checks that callers see no difference with `main`.
- **No Angular decorators** (`@Injectable`, `@Directive`, `@Component`, `@Pipe`, `@NgModule`,
  parameter decorators, etc.) anywhere in `src/`. This package is built with plain `tsc`
  (see `tsconfig.build.json`), not `ng-packagr`.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`. A
squash merge turns the PR title, or its only commit's message, into the commit on `main`: PR
titles follow the same rules.

- `feat`, `fix`, `perf`: a change to the published library only, as they would bump its
  version. Scopes follow `src/`: `core`, `http`, `rxjs-interop`.
- `refactor`, `test`: the library's code or tests, with no change for its users.
- `docs`: README, `docs/`, the changelog. The demo is documentation too: any change to its
  pages is `docs(demo)`, a new page or a bug in one included.
- `build`, `ci`, `chore`: tooling, workflows, dependencies (`chore(deps)`, as Dependabot does).

## Releases

1. On an up-to-date `main`, run `npm version patch` for fixes only, else `npm version minor`. It names
   the CHANGELOG's "Unreleased" section and makes the `chore: release x.y.z` commit on its own branch.
2. Push the branch, open the pull request and merge it.
3. Once merged, on an up-to-date `main`, run `npm run release:draft` (it needs the GitHub CLI, `gh`): it
   opens a draft `vx.y.z` GitHub release with the CHANGELOG's notes. Add an introduction if it helps,
   publish it, then approve the `npm` environment.

## Reporting issues

Open a GitHub issue with a minimal reproduction. If it's about a design decision
(e.g. cancellation semantics, error handling), feel free to open a discussion instead.
