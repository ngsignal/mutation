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

There is no release PR: the PR that changes the published library also sets its next version.

- The first one after a release opens a `## x.y.z` section in the CHANGELOG and sets the same version
  with `npm version x.y.z --no-git-tag-version`. The next ones add their entry to it.
- Fixes only make a patch. A feature or a breaking change turns it into a minor: its PR renames the
  section and updates the version.
- To release, publish a `vx.y.z` GitHub release on `main`, then approve the `npm` environment. The
  Publish workflow refuses a tag that differs from `package.json`.

## Reporting issues

Open a GitHub issue with a minimal reproduction. If it's about a design decision
(e.g. cancellation semantics, error handling), feel free to open a discussion instead.
