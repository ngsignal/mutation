// Runs around `npm version <patch|minor>`, which makes the release commit: see CONTRIBUTING.md, Releases.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const version = process.env.npm_package_version;

const steps = {
  preversion() {
    if (!changelog.includes('## Unreleased\n')) {
      throw new Error('Nothing to release: CHANGELOG.md has no "## Unreleased" section');
    }
    // Checked here: once npm has written the new version, a failure would leave it in package.json.
    const branch = `chore/release-${process.env.npm_new_version}`;
    if (git('branch', '--list', branch)) {
      throw new Error(`The branch ${branch} already exists: delete it first`);
    }
  },
  // Before npm's commit, so it lands on the release branch: `main` only takes pull requests.
  version() {
    git('switch', '-c', `chore/release-${version}`);
    writeFileSync('CHANGELOG.md', changelog.replace('## Unreleased\n', `## ${version}\n`));
    git('add', 'CHANGELOG.md');
  },
  // The GitHub release tags the merged commit. Pushed from here, the tag would publish this one.
  postversion() {
    git('tag', '-d', `v${version}`);
    console.log(`Next: git push -u origin chore/release-${version}, then open the pull request.`);
  },
};

steps[process.env.npm_lifecycle_event]();
