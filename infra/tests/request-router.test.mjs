// The viewer-request function in template.yaml, run as CloudFront runs it:
// the /api prefix, the share shell, directory URLs, and the retired connect
// pages that send readers to mcp.thingelstad.com (2026-12-06).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const infraRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const template = await readFile(resolve(infraRoot, "template.yaml"), "utf8");
const block = template.match(
  /^ {6}FunctionCode: \|\n((?: {8}.*\n|\n)+)/m,
)?.[1];
assert.ok(block, "template.yaml must carry the request router's code");
const code = block.replace(/^ {8}/gm, "");
const handler = new Function(`${code}\nreturn handler;`)();

function route(uri) {
  return handler({ request: { uri, headers: {}, querystring: {} } });
}

test("the retired connect pages redirect to the MCP's own pages", () => {
  const connect = "https://mcp.thingelstad.com/connect/?ref=thingy-connect";
  const tools = "https://mcp.thingelstad.com/tools/?ref=thingy-connect";
  for (const [uri, location] of [
    ["/connect", connect],
    ["/connect/", connect],
    ["/connect/index.html", connect],
    ["/connect/reference", tools],
    ["/connect/reference/", tools],
    ["/connect/reference/index.html", tools],
  ]) {
    const response = route(uri);
    assert.equal(response.statusCode, 301, uri);
    assert.equal(response.headers.location.value, location, uri);
  }
});

test("every other page resolves as before", () => {
  assert.equal(route("/api/chat").uri, "/chat");
  assert.equal(route("/c/abc123").uri, "/c/index.html");
  assert.equal(route("/").uri, "/index.html");
  assert.equal(route("/about/").uri, "/about/index.html");
  assert.equal(route("/chat").uri, "/chat/index.html");
  assert.equal(route("/llms.txt").uri, "/llms.txt");
});

test("a page address the site does not have answers 404 and opens the not-found page", () => {
  for (const uri of ["/nonsense", "/nonsense/", "/chat/abc", "/connector", "/nonsense/index.html"]) {
    const response = route(uri);
    assert.equal(response.statusCode, 404, uri);
    assert.match(response.body, /url=\/404\.html/, uri);
  }
  assert.equal(route("/404.html").uri, "/404.html");
  assert.equal(route("/api/nonsense").uri, "/nonsense");
});

test("the router knows every page the site builds", async () => {
  const web = resolve(infraRoot, "../web");
  const shells = [];
  for (const entry of await readdir(web, { withFileTypes: true })) {
    if (entry.name === "index.html") shells.push("/index.html");
    if (!entry.isDirectory() || ["node_modules", "_site"].includes(entry.name)) continue;
    const files = await readdir(resolve(web, entry.name));
    if (files.includes("index.html")) shells.push(`/${entry.name}/index.html`);
  }
  assert.ok(shells.length > 1);
  for (const uri of shells) assert.equal(route(uri).uri, uri, uri);
});

test("every CloudFront comment in the template fits the 128-character API limit", () => {
  const comments = [...template.matchAll(/^ {8}Comment: (.*)$/gm)].map((m) => m[1]);
  assert.ok(comments.length > 0);
  for (const comment of comments) {
    assert.ok(comment.length <= 128, `${comment.length} characters: ${comment}`);
  }
});
