// Build-time /llms.txt: the site for agents and LLMs, in the llms.txt
// format (https://llmstxt.org). Counts come from content/archive-stats.json,
// so the file can never quote a count the pages do not show. The
// thingelstad.com MCP has its own home since 2026-12-06 (mcp.thingelstad.com,
// the `mcp` entry in contracts/sites.json), which publishes its own llms.txt
// and tool list; this file points there and names no tools of its own.

import type { Plugin } from 'vite';
import { formatStat, loadArchiveStats, loadSites, type ArchiveStats, type Site } from './vite.page-data.ts';

const SITE_URL = 'https://thingy.thingelstad.com';
const MCP_SITE_ID = 'mcp';

function stat(stats: ArchiveStats, path: string): string {
  let value: unknown = stats;
  for (const key of path.split('.')) {
    value = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  }
  if (typeof value !== 'number') throw new Error(`archive-stats.json has no number at ${path}`);
  return formatStat(path, value);
}

// The shape the llms.txt reference parser (the llms-txt package's
// parse_llms_file) reads. It splits the file at every line that starts
// "##" (so "###" starts a section too) and reads every non-empty line under
// one as "- [name](url): notes": a line with no link fails the whole parse,
// a line with two keeps only the first, and the name ends at the first "]".
// Prose belongs above the first "##", after "# Title" and the "> summary",
// with no headings of its own.
const LINK_LINE = /^- \[[^[\]]+\]\(https?:[^)\s]+\)(?:: \S.*)?$/;
const PREAMBLE = /^#\s*.+?$\n+(?:^>\s*.+?$)?\n+/m;

export function llmsTxtShapeProblems(text: string): string[] {
  const problems: string[] = [];
  const lines = text.split('\n');
  const firstSection = lines.findIndex((line) => line.startsWith('##'));
  const preamble = lines.slice(0, firstSection < 0 ? lines.length : firstSection).join('\n');
  if (!/^# \S/.test(lines[0]) || !PREAMBLE.test(preamble.trim())) {
    problems.push('line 1: open with "# Title", a blank line, "> summary", a blank line, then any prose');
  }
  lines.forEach((line, index) => {
    const where = `line ${index + 1}`;
    if (index === 0 || line.trim() === '') return;
    if (firstSection < 0 || index < firstSection) {
      if (line.startsWith('#')) problems.push(`${where}: no heading between "# Title" and the first "##": ${line}`);
    } else if (line.startsWith('##')) {
      if (!/^## \S/.test(line)) problems.push(`${where}: a section heading is "## Name", never deeper: ${line}`);
    } else if (!LINK_LINE.test(line)) {
      problems.push(`${where}: every line under a "##" is one "- [name](https://...): notes": ${line}`);
    } else if (line.split('](').length !== 2) {
      problems.push(`${where}: one link per line: ${line}`);
    }
  });
  return problems;
}

export function mcpSite(sites: Site[]): Site {
  const site = sites.find((entry) => entry.id === MCP_SITE_ID);
  if (!site || !/^https:\/\/[^/]+\/$/.test(site.url)) {
    throw new Error(`contracts/sites.json needs the "${MCP_SITE_ID}" site with an https origin URL`);
  }
  return site;
}

export function renderLlmsTxt(stats: ArchiveStats, mcp: Site): string {
  const mcpUrl = mcp.url;
  const lines: string[] = [];

  lines.push('# Thingy', '');
  lines.push(
    `> Thingy is Jamie Thingelstad's sidekick, an AI agent and the librarian for his public archive: ${stat(stats, 'blog.posts')} thingelstad.com blog posts since ${stat(stats, 'blog.since')}, ${stat(stats, 'weekly.issues')} issues of The Weekly Thing newsletter since ${stat(stats, 'weekly.since')}, and the Another Thing podcast since ${stat(stats, 'podcast.since')}. He answers questions with citations back to the original posts and issues, in chat on this site. The same archive reaches your own AI through the ${mcp.name} (${new URL(mcpUrl).host}).`,
    ''
  );
  lines.push(
    `The archive also carries ${stat(stats, 'links_total')} links Jamie shared, ${stat(stats, 'photos')} photos searchable by what they show, and ${stat(stats, 'currently_entries')} Currently entries (what Jamie was reading, watching and playing). It is Jamie's published writing only; nothing private is in it. Weekly Thing subscribers sign in with their email; there is no password. The ${mcp.name} has its own sign-in and accounts, separate from Thingy's.`,
    ''
  );

  // Every line from here down is one "- [name](url): notes" link under a
  // "##" heading (see llmsTxtShapeProblems).
  lines.push('## Pages', '');
  lines.push(`- [Home](${SITE_URL}/): what Thingy is and what to ask him`);
  lines.push(
    `- [Chat](${SITE_URL}/chat/): ask Thingy about the archive; guests get a short daily preview, subscribers sign in`
  );
  lines.push(`- [About](${SITE_URL}/about/): what is in the archive and how Thingy works`);
  lines.push('');

  lines.push(`## The ${mcp.name}`, '');
  lines.push(`- [${mcp.name}](${mcpUrl}): its own home, with its own sign-in for Weekly Thing subscribers`);
  lines.push(`- [MCP endpoint](${mcpUrl}mcp): Streamable HTTP with OAuth 2.1`);
  lines.push(`- [Connect](${mcpUrl}connect/): steps for Claude, ChatGPT, Claude Code, Codex and other clients`);
  lines.push(`- [Tools](${mcpUrl}tools/): every tool, resource and prompt`);
  lines.push(`- [llms.txt](${mcpUrl}llms.txt): the MCP's own index for agents`);
  lines.push('');

  lines.push('## Optional', '');
  lines.push(
    '- [librarian-thing](https://github.com/jthingelstad/librarian-thing): the open-source corpus pipeline and API behind Thingy and the MCP'
  );
  lines.push(
    '- [thingy.thingelstad.com](https://github.com/jthingelstad/thingy.thingelstad.com): the open-source source of this site'
  );
  lines.push(`- [Sitemap](${SITE_URL}/sitemap.xml)`);

  return `${lines.join('\n')}\n`;
}

// Renders the file and refuses one the reference parser cannot read, so a
// hand edit fails the build rather than the parse.
export function buildLlmsTxt(root: string): string {
  const text = renderLlmsTxt(loadArchiveStats(root), mcpSite(loadSites(root)));
  const problems = llmsTxtShapeProblems(text);
  if (problems.length > 0) {
    throw new Error(`llms.txt would not parse as llms.txt:\n${problems.join('\n')}`);
  }
  return text;
}

export function llmsTxtPlugin(root: string): Plugin {
  const build = () => buildLlmsTxt(root);
  return {
    name: 'thingy-llms-txt',
    configureServer(server) {
      server.middlewares.use('/llms.txt', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(build());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: build() });
    }
  };
}
