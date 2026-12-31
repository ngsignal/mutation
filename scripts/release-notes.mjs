// Release notes of the package.json version, built from its CHANGELOG.md section.
//   node scripts/release-notes.mjs           prints them
//   node scripts/release-notes.mjs --draft   opens a draft GitHub release with them, plus the list of
//                                            merged pull requests (needs `gh`)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const SLUG = 'ngsignal/mutation';
const REPO = `https://github.com/${SLUG}`;
const DEMO = 'https://ngsignal.github.io/mutation/';
const { name, version } = JSON.parse(read('package.json'));
const tag = `v${version}`;

// The optional capture is a qualifier: "Feature (experimental):", "**Breaking (types only):**".
const BREAKING = { title: '⚠️ Breaking changes', prefix: /^\*\*Breaking(?: \(([^)]+)\))?:\*\*\s*/ };
const GROUPS = [
  BREAKING,
  { title: '✨ Features', prefix: /^Feature(?: \(([^)]+)\))?:\s*/ },
  { title: '🐛 Fixes', prefix: /^Fix(?: \(([^)]+)\))?:\s*/ },
  { title: '📚 Docs', prefix: /^Docs:\s*/ },
  { title: '🔧 Other', prefix: /^(?:(?:Package|Internal):\s*)?/ },
];

const sections = read('CHANGELOG.md').replaceAll('\r\n', '\n').split(/^## /m).slice(1);
const index = sections.findIndex((section) => section.startsWith(`${version}\n`));
if (index === -1) throw new Error(`CHANGELOG.md has no "## ${version}" section`);
const previous = sections[index + 1]?.split('\n', 1)[0];

const entries = sections[index]
  .slice(version.length)
  .split(/^- /m)
  .slice(1)
  .map((entry) =>
    entry
      .trim()
      // A release body shows single line breaks, unlike a Markdown file: unwrap the text.
      .replace(/\n +(?! |```|[*-] )/g, ' ')
      // Relative links don't work in a release.
      .replaceAll('](./', `](${REPO}/blob/${tag}/`),
  );
if (entries.length === 0) throw new Error(`The "## ${version}" section is empty`);

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const byGroup = Map.groupBy(entries, (entry) => GROUPS.find(({ prefix }) => prefix.test(entry)));

const changes = GROUPS.filter((group) => byGroup.has(group)).map((group) => {
  const items = byGroup.get(group).map((entry) => {
    const qualifier = group.prefix.exec(entry)[1];
    const text = capitalize(entry.replace(group.prefix, ''));
    return qualifier ? `- _(${qualifier})_ ${text}` : `- ${text}`;
  });
  return `## ${group.title}\n\n${items.join('\n')}`;
});

const links = [
  `[npm](https://www.npmjs.com/package/${name}/v/${version})`,
  `[Demo](${DEMO})`,
  previous && `[Full diff](${REPO}/compare/v${previous}...${tag})`,
].filter(Boolean);

const notes = [
  // A comment, so a forgotten introduction doesn't show in the published release.
  '<!-- Introduction: what this release brings, in a bold sentence and a short snippet. -->',
  ...(byGroup.has(BREAKING) ? [] : ['No breaking change.']),
  ...changes,
  `## 📦 Install\n\n\`\`\`bash\nnpm install ${name}@${version}\n\`\`\``,
  links.join(' · '),
].join('\n\n');

// GitHub's own "What's Changed" list, which also credits new contributors. Folded: it includes the
// pull requests that change nothing for users.
function pullRequests() {
  const fields = { tag_name: tag, target_commitish: 'main', previous_tag_name: `v${previous}` };
  const args = Object.entries(fields).flatMap(([key, value]) => ['-f', `${key}=${value}`]);
  const endpoint = `repos/${SLUG}/releases/generate-notes`;
  const generated = execFileSync('gh', ['api', endpoint, ...args, '--jq', '.body'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const list = generated
    .replace(/<!--[^]*?-->/g, '')
    .replace(/^## What's Changed$/m, '')
    // Already linked above as "Full diff".
    .replace(/^\*\*Full Changelog\*\*:.*$/m, '')
    .trim();
  if (!list) return '';
  return `\n\n<details>\n<summary>All pull requests</summary>\n\n${list}\n\n</details>`;
}

if (process.argv.includes('--draft')) {
  const body = `${notes}${pullRequests()}\n`;
  execFileSync('gh', ['release', 'create', tag, '--draft', '--title', tag, '--notes-file', '-'], {
    input: body,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
} else {
  console.log(notes);
}
