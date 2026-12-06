// /llms.txt is rendered at build time from the archive counts
// (content/archive-stats.json) and the mcp entry in contracts/sites.json.
// These pin that it follows the llms.txt shape, quotes the same counts as
// the pages, points to the thingelstad.com MCP at its own home rather than
// naming tools, and that every static page points to it. The shape
// check mirrors the llms.txt reference parser (the llms-txt package's
// parse_llms_file): under a "##" heading every line must be one
// "- [name](url): notes" link, or the whole parse fails.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const { buildLlmsTxt, llmsTxtPlugin, llmsTxtShapeProblems, mcpSite, renderLlmsTxt } =
  await import('../vite.llms-txt.ts');
const { formatStat, loadArchiveStats, loadSites } = await import('../vite.page-data.ts');

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const stats = loadArchiveStats(webRoot);
const sites = loadSites(webRoot);
const text = renderLlmsTxt(stats, mcpSite(sites));
const STATIC_PAGES = ['index.html', 'about/index.html'];

test('llms.txt opens with the H1 and a blockquote summary', () => {
  const lines = text.split('\n');
  assert.equal(lines[0], '# Thingy');
  assert.equal(lines[1], '');
  assert.match(lines[2], /^> Thingy is Jamie Thingelstad's sidekick/);
  assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'));
});

test('llms.txt has the shape the llms.txt reference parser reads', () => {
  assert.deepEqual(llmsTxtShapeProblems(text), []);
  const sections = text.split('\n').filter((line) => line.startsWith('## '));
  assert.deepEqual(sections, ['## Pages', '## The thingelstad.com MCP', '## Optional']);
});

test('the shape check refuses every line the reference parser cannot read', () => {
  const good =
    '# Site\n\n> Summary.\n\nProse, and\n- a plain list.\n\n## Links\n\n- [Name](https://example.com/): notes\n';
  assert.deepEqual(llmsTxtShapeProblems(good), []);
  const bad = [
    '- Endpoint: https://librarian.thingelstad.com/mcp (Streamable HTTP, stateless)',
    '- `search_faq` (Thingy FAQ): Search the Weekly Thing FAQ.',
    'A paragraph under a heading.',
    '- [One](https://example.com/) and [two](https://example.org/)',
    '- [Two](https://example.com/): see [the other](https://example.org/)',
    '- [Name [1]](https://example.com/)',
    '- [Relative](/about/)',
    '- [Name](https://example.com/):no space',
    '### Tools'
  ];
  for (const line of bad) {
    const problems = llmsTxtShapeProblems(`${good}${line}\n`);
    assert.equal(problems.length, 1, `refuses ${line}`);
    assert.match(problems[0], /^line 11: /);
  }
  assert.equal(llmsTxtShapeProblems('# Site\n\n> Summary.\n\n### Early\n\n## Links\n').length, 1);
  assert.equal(llmsTxtShapeProblems('Site\n\n## Links\n').length, 1);
});

test('the build renders the same file and needs the mcp site', () => {
  assert.equal(buildLlmsTxt(webRoot), text);
  assert.throws(() => mcpSite(sites.filter((site) => site.id !== 'mcp')), /needs the "mcp" site/);
  assert.throws(() => mcpSite([{ id: 'mcp', url: 'https://mcp.thingelstad.com/mcp' }]), /needs the "mcp" site/);
});

test('llms.txt points to the thingelstad.com MCP at its own home', () => {
  assert.ok(text.includes('- [MCP endpoint](https://mcp.thingelstad.com/mcp): '));
  assert.ok(text.includes('- [Connect](https://mcp.thingelstad.com/connect/): '));
  assert.ok(text.includes('- [Tools](https://mcp.thingelstad.com/tools/): '));
  assert.ok(text.includes('its own sign-in'));
  // The old door, the retired pages and any tool list stay out.
  assert.ok(!text.includes('librarian.thingelstad.com/mcp'));
  assert.ok(!text.includes('/connect/reference/'));
  assert.ok(!text.includes('thingy.thingelstad.com/connect/'));
  assert.doesNotMatch(text, /^- \[`/m);
});

test('llms.txt quotes the archive counts the pages quote', () => {
  for (const path of ['blog.posts', 'weekly.issues', 'links_total', 'photos']) {
    const value = path.split('.').reduce((node, key) => node[key], stats);
    assert.ok(text.includes(formatStat(path, value)), `llms.txt carries ${path}`);
  }
  assert.ok(!text.includes('{{'), 'no unrendered token');
});

test('llms.txt links only to absolute https URLs and is never HTML-escaped', () => {
  for (const [, url] of text.matchAll(/\]\(([^)]+)\)/g)) assert.match(url, /^https:\/\//);
  assert.ok(!/&(?:amp|lt|gt|quot|#39);/.test(text));
  assert.ok(text.includes("Jamie Thingelstad's sidekick"));
});

test('the plugin emits llms.txt as a build asset', () => {
  const emitted = [];
  llmsTxtPlugin(webRoot).generateBundle.call({ emitFile: (file) => emitted.push(file) });
  assert.deepEqual(emitted, [{ type: 'asset', fileName: 'llms.txt', source: text }]);
});

test('every static page points to llms.txt', async () => {
  for (const page of STATIC_PAGES) {
    const html = await readFile(new URL(`../${page}`, import.meta.url), 'utf8');
    assert.match(
      html,
      /<link rel="alternate" type="text\/markdown" title="LLM-friendly site index" href="\/llms\.txt"\s*\/?>/,
      `${page} links llms.txt`
    );
  }
});
