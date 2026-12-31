// Release notes of the package.json version, built from its CHANGELOG.md section.
//   node scripts/release-notes.mjs           prints them
//   node scripts/release-notes.mjs --draft   opens a draft GitHub release with them (needs `gh`)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const REPO = 'https://github.com/ngsignal/mutation';
const DEMO = 'https://ngsignal.github.io/mutation/';
const { name, version } = JSON.parse(read('package.json'));
const tag = `v${version}`;

const GROUPS = [
  { title: '⚠️ Breaking changes', prefix: /^\*\*Breaking:\*\*\s*/ },
  { title: '✨ Features', prefix: /^Feature(?: \((experimental)\))?:\s*/ },
  { title: '🐛 Fixes', prefix: /^Fix:\s*/ },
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
    const experimental = group.prefix.exec(entry)[1] ? '_(experimental)_ ' : '';
    return `- ${experimental}${capitalize(entry.replace(group.prefix, ''))}`;
  });
  return `## ${group.title}\n\n${items.join('\n')}`;
});

const links = [
  `[npm](https://www.npmjs.com/package/${name}/v/${version})`,
  `[Demo](${DEMO})`,
  previous && `[Full diff](${REPO}/compare/v${previous}...${tag})`,
].filter(Boolean);

const notes = [
  ...changes,
  `## 📦 Install\n\n\`\`\`bash\nnpm install ${name}@${version}\n\`\`\``,
  links.join(' · '),
].join('\n\n');

if (process.argv.includes('--draft')) {
  execFileSync('gh', ['release', 'create', tag, '--draft', '--title', tag, '--notes-file', '-'], {
    input: `${notes}\n`,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
} else {
  console.log(notes);
}
