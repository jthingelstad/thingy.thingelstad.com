#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let chromium;
let webkit;
let AxeBuilder;
try {
  ({ chromium, webkit } = await import('playwright'));
  ({ default: AxeBuilder } = await import('@axe-core/playwright'));
} catch (error) {
  console.error('Thingy browser smoke requires Playwright. Install it locally with: npm install --save-dev playwright');
  process.exit(1);
}

const baseUrl = (process.env.THINGY_SMOKE_URL || 'http://localhost:8080').replace(/\/$/, '');
// Same-origin '/api' builds resolve against the page under test so the
// route mocks still match.
const withBase = (value) => (value.startsWith('http') ? value : `${baseUrl}${value}`);
const apiHost = withBase((process.env.LIBRARIAN_API_URL || 'https://librarian.thingelstad.com').replace(/\/$/, ''));
const streamHost = withBase(
  (process.env.LIBRARIAN_STREAM_URL || 'https://librarian.thingelstad.com').replace(/\/$/, '')
);

function fakeToken() {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 20,
      email: 'thingy@thingelstad.com'
    })
  ).toString('base64url');
  return `${payload}.smoke`;
}

async function seedSession(context) {
  await context.addInitScript((token) => {
    window.localStorage.setItem('weeklyThingLibrarianToken', token);
    window.localStorage.setItem('thingyUserEmail', 'thingy@thingelstad.com');
    window.localStorage.setItem(
      'thingyUserProfile',
      JSON.stringify({
        preferred_name: 'Smoke',
        status: 'premium',
        supporting_member: true,
        entitlements: ['supporting_member'],
        modes: [{ id: 'thingy', label: 'Thingy' }]
      })
    );
  }, fakeToken());
}

// Cloudflare's real Turnstile script refuses localhost (the widget lists
// only the thingelstad.com hosts); a stand-in hands out a fixed token a
// moment after the form draws it, and keeps the options it was drawn with.
// Every page that shows the sign-in form needs it: the form asks for the
// widget as soon as it is drawn, not on the first press. The Librarian's
// /health, which the form reads its Turnstile mode from, is stood in here too.
async function routeTurnstile(page) {
  await page.route(/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.turnstile = {
        render: (el, opts) => {
          window.smokeTurnstileOptions = { appearance: opts.appearance, size: opts.size, action: opts.action };
          setTimeout(() => opts.callback('smoke-turnstile-token'), 10);
          return 'smoke';
        },
        reset: () => {},
        remove: () => {}
      };
      setTimeout(() => window.thingyTurnstileLoaded(), 0);`
    })
  );
  // The form asks the Librarian for its Turnstile mode as it draws the widget.
  await page.route(`${apiHost}/health`, (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, turnstile_modes: { weekly: 'enforce', thingy: 'observe', mcp: 'observe' } })
    })
  );
}

async function routeMockApi(page, { holdWelcome = false, memberThanks = '' } = {}) {
  let releaseWelcome = () => {};
  const welcomeGate = new Promise((resolve) => {
    releaseWelcome = resolve;
  });
  if (!holdWelcome) releaseWelcome();
  await routeTurnstile(page);
  await page.route(`${apiHost}/auth`, async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        token: fakeToken(),
        authenticated: true,
        email: 'thingy@thingelstad.com',
        status: 'premium',
        supporting_member: true,
        entitlements: ['supporting_member'],
        ...(memberThanks ? { message: memberThanks } : {}),
        profile: {
          preferred_name: 'Smoke',
          supporting_member: true,
          entitlements: ['supporting_member'],
          modes: [{ id: 'thingy', label: 'Thingy' }]
        }
      })
    });
  });

  // WebMCP registration probe: answer with an empty tool list so the smoke
  // stays hermetic (registration paths are unit-tested in
  // tests/thingy-webmcp.test.mjs).
  await page.route(`${apiHost}/tools`, async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ tools: [], server_version: 'smoke' })
    });
  });

  await page.route(`${apiHost}/conversations`, async (route) => {
    const action = (() => {
      try {
        return JSON.parse(route.request().postData() || '{}').action || 'list';
      } catch {
        return 'list';
      }
    })();
    // The permalink reload path re-opens the mock conversation via 'get'.
    if (action === 'get') {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          conversation: { conversation_id: 'conv-smoke', title: 'Smoke conversation', turn_count: 1 },
          messages: [
            { role: 'user', content: 'What did Jamie write about smoke tests?', request_id: 'smoke-turn' },
            {
              role: 'assistant',
              content: 'Jamie wrote about smoke tests in WT200 - worth a read.',
              request_id: 'smoke-turn',
              citations: [
                {
                  issue_number: 200,
                  source_kind: 'weekly_thing',
                  subject: 'Weekly Thing 200',
                  publish_date: '2023-01-01T11:00:00Z',
                  section: 'Issue',
                  url: '/archive/200/'
                },
                { source_kind: 'faq', url: '/faq/', subject: 'The Basics' }
              ],
              duration_ms: 4200,
              total_tokens: 12345
            }
          ]
        })
      });
      return;
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        conversations: [
          { conversation_id: 'conv-smoke', title: 'Smoke conversation', updated_at: '2026-09-01T00:00:00Z' }
        ],
        total: 1,
        modes: [{ id: 'thingy', label: 'Thingy' }],
        entitlements: ['supporting_member']
      })
    });
  });

  await page.route(`${streamHost}/chat`, async (route) => {
    const sse = [
      ['meta', { request_id: 'smoke-turn', conversation_id: 'conv-smoke', contract_version: '4.8.0' }],
      ['status', { message: 'Understanding the request...' }],
      ['status', { kind: 'tool', tool_name: 'search_archive', message: 'Checking Archive search...' }],
      ['answer_delta', { delta: 'Jamie wrote about smoke tests in ' }],
      ['answer_delta', { delta: 'WT200 - worth a read.' }],
      ['answer', { answer: 'Jamie wrote about smoke tests in WT200 - worth a read.' }],
      [
        'citations',
        {
          citations: [
            {
              issue_number: 200,
              source_kind: 'weekly_thing',
              subject: 'Weekly Thing 200',
              publish_date: '2023-01-01T11:00:00Z',
              section: 'Issue',
              url: '/archive/200/'
            },
            { source_kind: 'faq', url: '/faq/', subject: 'The Basics' }
          ]
        }
      ],
      [
        'done',
        {
          request_id: 'smoke-turn',
          conversation_id: 'conv-smoke',
          mode: 'thingy',
          receipt: { duration_ms: 4200, total_tokens: 12345, tool_steps: 1 }
        }
      ]
    ]
      .map(([eventName, data]) => `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
      .join('');
    await route.fulfill({ contentType: 'text/event-stream; charset=utf-8', body: sse });
  });

  await page.route(`${streamHost}/welcome`, async (route) => {
    await welcomeGate;
    // Contract 4.10: /welcome carries no greeting prose - chips plus the
    // greeting_lines pool the client caches for its NEXT open.
    const suggestionsEvent = {
      suggestions: ['Trace the smoke-test thread from WT200'],
      greeting_lines: ['There is a smoke-test thread from WT200 I can trace.']
    };
    await route.fulfill({
      contentType: 'text/event-stream; charset=utf-8',
      body: `event: suggestions\ndata: ${JSON.stringify(suggestionsEvent)}\n\nevent: done\ndata: {"request_id":"smoke"}\n\n`
    });
  });

  return { releaseWelcome };
}

function collectUiFailures(page) {
  const failures = [];
  page.on('pageerror', (error) => failures.push(`page: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') failures.push(`console: ${message.text()}`);
  });
  return failures;
}

function assertNoUiFailures(failures, surface) {
  assert.deepEqual(failures, [], `${surface} emitted browser errors`);
}

// The shared type (thingelstad.com shared/tokens.css, 2026-10-22): Inter
// and Archivo are self-hosted, nothing reaches Google Fonts, and no visible
// text is set below the blog scale's 14px floor.
const GOOGLE_FONTS = /fonts\.(googleapis|gstatic)\.com/;

function watchFontHosts(page) {
  const hits = [];
  page.on('request', (request) => {
    if (GOOGLE_FONTS.test(request.url())) hits.push(request.url());
  });
  return hits;
}

async function assertSharedType(page, surface, { display = true } = {}) {
  const report = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = (family) =>
      [...document.fonts].some((face) => face.family.replace(/['"]/g, '') === family && face.status === 'loaded');
    const small = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      const element = node.parentElement;
      if (!text || !element || element.closest('svg, .sr-only, [hidden]')) continue;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (box.width <= 1 || box.height <= 1 || style.visibility === 'hidden') continue;
      const size = Number.parseFloat(style.fontSize);
      if (size < 13.95)
        small.push(
          `${element.tagName.toLowerCase()}.${[...element.classList].join('.')} ${size}px "${text.slice(0, 32)}"`
        );
    }
    return { inter: loaded('Inter'), archivo: loaded('Archivo'), small };
  });
  assert.ok(report.inter, `${surface} renders in the self-hosted Inter`);
  if (display) assert.ok(report.archivo, `${surface} renders its display type in the self-hosted Archivo`);
  assert.deepEqual(report.small, [], `${surface} sets no visible text below 14px`);
}

async function checkSharedType(browser) {
  for (const width of [1280, 500]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const fontHosts = watchFontHosts(page);
    // Type is checked offline: nothing leaves the preview (no analytics hit,
    // no avatar), and the request listener still sees a Google Fonts try.
    await page.route(
      (url) => !url.href.startsWith(`${baseUrl}/`),
      (route) => route.abort()
    );
    // Static pages never need the Librarian; anything unmocked is refused
    // here rather than reaching it through the preview proxy.
    await page.route(
      (url) => url.href.startsWith(`${apiHost}/`),
      (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    );
    await routeMockApi(page);
    for (const path of ['/', '/about/', '/connect/', '/connect/reference/', '/404.html']) {
      await page.goto(`${baseUrl}${path}`);
      await page.waitForLoadState('load');
      await assertSharedType(page, `${path} at ${width}px`);
      const widths = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        viewport: window.innerWidth
      }));
      assert.ok(widths.doc <= widths.viewport + 1, `${path} must not overflow at ${width}px (${widths.doc})`);
    }
    assert.deepEqual(fontHosts, [], `no page at ${width}px requests Google Fonts`);
    await context.close();
  }
}

// The sites strip on the static pages ends with All Things, after the list
// (thingelstad.com AGENTS.md "The sites strip"). On a phone the list scrolls
// sideways inside the row and All Things stays in view at its right end.
// Offline like the type check: nothing leaves the preview.
async function checkSitesStrip(browser) {
  const shared = JSON.parse(await readFile(new URL('../contracts/sites.json', import.meta.url), 'utf8'));
  const stripSites = shared.sites.filter((site) => site.in_sites_strip);
  for (const [width, colorScheme, ink] of [
    [1280, 'light', 'rgb(22, 22, 26)'],
    [390, 'light', 'rgb(22, 22, 26)'],
    [390, 'dark', 'rgb(236, 236, 240)']
  ]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme });
    const page = await context.newPage();
    await page.route(
      (url) => !url.href.startsWith(`${baseUrl}/`),
      (route) => route.abort()
    );
    await page.route(
      (url) => url.href.startsWith(`${apiHost}/`),
      (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    );
    for (const path of ['/', '/about/', '/connect/', '/connect/reference/']) {
      const surface = `${path} strip at ${width}px ${colorScheme}`;
      await page.goto(`${baseUrl}${path}`);
      const strip = page.locator('nav.sites-strip');
      await strip.waitFor();
      assert.equal(
        await strip.getByRole('link').count(),
        stripSites.length + 1,
        `${surface}: the sites plus All Things`
      );
      const all = strip.locator('.sites-strip__list + a.sites-strip__all');
      assert.equal(await all.count(), 1, `${surface}: All Things follows the list`);
      assert.equal((await all.textContent()).trim(), shared.strip_all.label);
      assert.equal(await all.getAttribute('href'), 'https://thingelstad.xyz/all/?ref=sites-strip-thingy');
      assert.equal(await all.getAttribute('title'), shared.strip_all.description);
      assert.equal(await all.getAttribute('aria-current'), null, `${surface}: All Things is never current here`);
      const style = await all.evaluate((link) => {
        const computed = getComputedStyle(link);
        return { color: computed.color, weight: computed.fontWeight, line: computed.textDecorationLine };
      });
      assert.deepEqual(style, { color: ink, weight: '600', line: 'underline' }, `${surface}: strip link values`);
      if (width <= 640) {
        const list = strip.locator('.sites-strip__list');
        const rows = await list
          .locator('.sites-strip__item')
          .evaluateAll((items) => new Set(items.map((item) => Math.round(item.getBoundingClientRect().top))).size);
        assert.equal(rows, 1, `${surface}: one row`);
        assert.ok(await list.evaluate((el) => el.scrollWidth > el.clientWidth), `${surface}: the list scrolls`);
        await list.evaluate((el) => {
          el.scrollLeft = el.scrollWidth;
        });
        const listBox = await list.boundingBox();
        const allBox = await all.boundingBox();
        assert.ok(allBox.x >= listBox.x + listBox.width - 7, `${surface}: All Things sits after the list`);
        assert.ok(allBox.x >= 0 && allBox.x + allBox.width <= width, `${surface}: All Things stays in view`);
      }
      const widths = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        viewport: window.innerWidth
      }));
      assert.ok(widths.doc <= widths.viewport + 1, `${surface} must not overflow (${widths.doc})`);
    }
    await context.close();
  }
}

async function assertAccessible(page, surface) {
  const results = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(
    results.violations.map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map((node) => node.target) })),
    [],
    `${surface} has automated accessibility violations`
  );
}

async function checkSignInRedirect(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  const fontHosts = watchFontHosts(page);
  await routeTurnstile(page);
  await page.goto(
    `${baseUrl}/chat/?email=thingy%40thingelstad.com&prompt=What%20about%20RSS%3F&from=https%3A%2F%2Fweekly.thingelstad.com%2Farchive%2F123%2F&corpus=blog`
  );
  await page.waitForURL(/\/signin\/\?return=%2Fchat%2F$/);
  assert.equal(new URL(page.url()).searchParams.get('return'), '/chat/');
  assert.doesNotMatch(page.url(), /thingy%40thingelstad|What%20about|weekly\.thingelstad|corpus=blog/);
  await page.waitForSelector('.thingy-signin-form');
  // The display voice is Archivo 800: preflight's heading reset once
  // dropped it to 400 because .thingy-display sat in a lower layer.
  assert.equal(
    await page.locator('#thingy-signin-title').evaluate((node) => getComputedStyle(node).fontWeight),
    '800',
    'the sign-in heading renders at the display weight'
  );
  await assertSharedType(page, 'sign-in');
  assert.deepEqual(fontHosts, [], 'sign-in requests no Google Fonts');
  await assertAccessible(page, 'sign-in');
  assertNoUiFailures(failures, 'sign-in redirect');
  await context.close();
}

async function checkGuestPreview(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  // Seeded explore/prompt links must PREFILL for guests, never
  // auto-submit: the blog's explore links auto-fired a model call for
  // every JS-executing crawler (100 harvested answers on 2026-09-02).
  let guestChatFired = false;
  await page.route(`${streamHost}/chat`, async (route) => {
    guestChatFired = true;
    await route.abort();
  });
  await page.goto(`${baseUrl}/chat/?prompt=${encodeURIComponent('Seeded crawler-bait question?')}`);
  await page.waitForSelector('.thingy-guest-banner');
  await page.waitForSelector('.librarian-chat:not([hidden])');
  assert.match(await page.locator('.thingy-guest-banner').textContent(), /Guest preview/);
  assert.ok(await page.locator('#librarian-question').isVisible(), 'guest composer is available');
  await page.waitForFunction(() =>
    document.querySelector('#librarian-question')?.value?.includes('Seeded crawler-bait question?')
  );
  await page.waitForTimeout(400);
  assert.equal(guestChatFired, false, 'a seeded prompt must not auto-submit on the guest lane');
  assert.equal(await page.locator('.rail').isVisible(), false, 'guest view hides the conversation rail');
  await assertAccessible(page, 'guest chat');
  assertNoUiFailures(failures, 'guest chat');
  await context.close();
}

async function checkReactChatGuest(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  await page.goto(`${baseUrl}/chat/`);
  await page.waitForSelector('.thingy-guest-banner');
  await page.waitForSelector('.thingy-aui-input');
  assert.match(await page.locator('.thingy-guest-banner').textContent(), /Guest preview/);
  assert.ok(
    (await page.locator('.thingy-aui-greeting').textContent()).includes("I'm Thingy"),
    'react chat guest greeting renders'
  );
  await assertAccessible(page, 'react chat guest');
  assertNoUiFailures(failures, 'react chat guest');
  await context.close();
}

async function checkSharePage(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  // Mirror the production edge rewrite using the server under test. This
  // preserves Vite dev modules and preview assets without a stale _site
  // dependency, and keeps the document backed by a real network response.
  await page.route(`${baseUrl}/c/shr_smoketoken`, async (route) => {
    await route.continue({ url: `${baseUrl}/c/` });
  });
  await page.route(`${apiHost}/share/shr_smoketoken`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'x-librarian-contract-version': '4.5.0' },
      body: JSON.stringify({
        conversation: { title: 'Bison across the archive', shared_at: '2026-09-01T12:00:00Z' },
        messages: [
          { role: 'user', content: 'Tell me about bison.', request_id: 'r1' },
          {
            role: 'assistant',
            content: 'Jamie wrote about bison in WT127.\n\n- prairie\n- badlands',
            request_id: 'r1',
            citations: [{ issue_number: 127, url: '/archive/127/', subject: 'Bison' }]
          }
        ]
      })
    });
  });
  await page.goto(`${baseUrl}/c/shr_smoketoken`);
  await page.waitForSelector('.thingy-shared-messages');
  assert.match(await page.locator('h1').first().textContent(), /Bison across the archive/);
  // The transcript loads into the LIVE thread (4.7): user bubble,
  // citation-linked answer, guest banner, and a working composer.
  await page.waitForSelector('.librarian-message-user');
  assert.match(await page.locator('.librarian-message-user').textContent(), /Tell me about bison/);
  const wtLink = page.locator('.librarian-answer-content a', { hasText: 'WT127' });
  assert.equal(await wtLink.getAttribute('href'), 'https://weekly.thingelstad.com/archive/127/?ref=thingy-source');
  assert.ok(await page.locator('.thingy-guest-banner').isVisible(), 'share guest banner renders');
  assert.ok(await page.locator('#librarian-question').isVisible(), 'share follow-up composer is live');

  // SUBMIT a follow-up: F01 shipped the share shell without the stream
  // URL and the composer errored before any request - rendering alone
  // proves nothing. The mock asserts share_token rides the request.
  let sawShareToken = false;
  await page.route(`${streamHost}/chat`, async (route) => {
    try {
      sawShareToken = Boolean(JSON.parse(route.request().postData() || '{}').share_token);
    } catch {
      sawShareToken = false;
    }
    const sse = [
      ['meta', { request_id: 'share-follow', guest: true, guest_remaining: 2, contract_version: '4.8.0' }],
      ['answer_delta', { delta: 'A guest follow-up answer.' }],
      ['answer', { answer: 'A guest follow-up answer.' }],
      ['citations', { citations: [] }],
      ['done', { request_id: 'share-follow', guest: true, guest_remaining: 2 }]
    ]
      .map(([eventName, data]) => `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
      .join('');
    await route.fulfill({ contentType: 'text/event-stream; charset=utf-8', body: sse });
  });
  await page.locator('#librarian-question').fill('Guest follow-up question?');
  await page.locator('button.composer-send').first().click();
  await page.waitForFunction(() => document.body.textContent.includes('A guest follow-up answer.'));
  assert.ok(sawShareToken, 'the guest follow-up carries share_token');

  await assertAccessible(page, 'share page');
  assertNoUiFailures(failures, 'share page');
  await context.close();
}

async function checkChat(browser) {
  const context = await browser.newContext();
  await seedSession(context);
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  const fontHosts = watchFontHosts(page);
  const mocks = await routeMockApi(page, { holdWelcome: true });
  // An inbound cross-site ref (?ref=weekly-issue) must survive the first
  // URL sync: Tinylytics may load after it and still needs to see it.
  await page.goto(`${baseUrl}/chat/?ref=weekly-issue`);

  // Signed-in shell: rail with New chat, thread root, composer.
  await page.waitForSelector('.librarian-chat');
  await page.waitForSelector('.thingy-aui-rail');
  await page.waitForSelector('.thingy-aui-newchat');
  assert.equal(new URL(page.url()).searchParams.get('ref'), 'weekly-issue', 'the first URL sync keeps the inbound ref');

  // The greeting is composed client-side (4.10): one short display line
  // (salutation phrase or archive tease), rendered immediately - nothing
  // async may gate it or the composer.
  await page.waitForSelector('.thingy-aui-greeting');
  assert.ok(
    (await page.locator('.thingy-aui-greeting').textContent()).trim().length > 0,
    'the display greeting renders instantly'
  );

  // The counter stays hidden until the reader nears the 1200 cap.
  await page.waitForSelector('#librarian-question-count .composer-count', { state: 'hidden' });
  await page.locator('#librarian-question').fill('x'.repeat(1050));
  await page.waitForSelector('#librarian-question-count .composer-count', { state: 'visible' });
  await page.locator('#librarian-question').fill('Hello Thingy');
  await page.waitForSelector('#librarian-question-count .composer-count', { state: 'hidden' });
  const sendButton = page.locator('button.composer-send').first();
  assert.equal(await sendButton.isEnabled(), true, 'welcome personalization does not disable the composer');
  const greetingBefore = await page.locator('.thingy-aui-greeting').textContent();
  mocks.releaseWelcome();
  // 4.10: the welcome response populates chips and caches greeting_lines
  // for the next open - it must NEVER swap the already-shown greeting.
  await page.waitForSelector('.thingy-aui-suggestion');
  assert.equal(await page.locator('.thingy-aui-suggestion').count(), 1, 'one welcome suggestion renders only once');
  assert.match(await page.locator('.thingy-aui-suggestion').first().textContent(), /smoke-test thread/);
  assert.equal(
    await page.locator('.thingy-aui-greeting').textContent(),
    greetingBefore,
    'the greeting must not change when the welcome response arrives'
  );
  assert.match(
    await page.evaluate(() => window.localStorage.getItem('thingy_greeting_pool') || ''),
    /smoke-test thread/,
    'greeting_lines cache primes the next open'
  );

  // One full mocked streamed turn: answer text, WT citation autolink,
  // sources footer, and the frozen response receipt.
  await page.locator('#librarian-question').fill('What did Jamie write about smoke tests?');
  await page.locator('button.composer-send').first().click();
  await page.waitForFunction(() =>
    document.querySelector('.librarian-message-assistant:last-of-type')?.textContent?.includes('worth a read')
  );
  const wtAnswerLink = page.locator('.librarian-answer-content a', { hasText: 'WT200' });
  assert.equal(
    await wtAnswerLink.getAttribute('href'),
    'https://weekly.thingelstad.com/archive/200/?ref=thingy-source'
  );
  await page.waitForSelector('.librarian-sources');
  assert.match(await page.locator('.librarian-sources').textContent(), /WT200/);
  assert.ok(
    await page
      .locator('.librarian-sources a[href="https://weekly.thingelstad.com/faq/?ref=thingy-source"]')
      .isVisible(),
    'FAQ source cards point to the newsletter, not the Thingy host'
  );
  await page.waitForSelector('.thingy-response-timer');
  assert.match(await page.locator('.thingy-response-timer').textContent(), /4s\s*· 12k tokens/);
  // The answer reads at the shared body size (19px on a wide screen).
  assert.equal(
    await page
      .locator('.librarian-answer-content')
      .first()
      .evaluate((node) => getComputedStyle(node).fontSize),
    '19px',
    'answers read at the shared body size'
  );
  await assertSharedType(page, 'chat with an answer');
  assert.deepEqual(fontHosts, [], 'chat requests no Google Fonts');

  // Permalink + tab title: the URL names the conversation the mock
  // stream minted, and Back returns to the clean new-chat URL.
  assert.match(page.url(), /\?conversation=conv-smoke/);
  assert.ok(!page.url().includes('ref='), 'the conversation permalink drops the inbound ref');
  assert.match(await page.title(), /— Thingy$/);
  await page.goBack();
  assert.ok(!page.url().includes('conversation='), 'Back returns to the new-chat URL');
  assert.equal(
    new URL(page.url()).searchParams.get('ref'),
    'weekly-issue',
    'Back returns to the URL the visit arrived on'
  );
  await page.goForward();
  assert.match(page.url(), /\?conversation=conv-smoke/);

  // Composer drafts survive a reload (sessionStorage per conversation).
  await page.locator('#librarian-question').fill('draft to survive reload');
  await page.reload();
  await page.waitForSelector('#librarian-question');
  assert.equal(await page.locator('#librarian-question').inputValue(), 'draft to survive reload');
  // The reload restored the permalink conversation from the 'get' mock:
  // durable receipt and sources render from STORED turn data.
  await page.waitForSelector('.thingy-response-timer');
  assert.match(await page.locator('.thingy-response-timer').textContent(), /4s\s*· 12k tokens/);
  await page.waitForSelector('.librarian-sources');

  // Message editing affordances come from assistant-ui now; the empty
  // thread has none, but the account menu must expose the build stamp.
  await page.locator('.rail-account-btn').click();
  await page.waitForSelector('.rail-menu-build');
  assert.match((await page.locator('.rail-menu-build').textContent()).trim(), /^Build .+/);
  await page.keyboard.press('Escape');

  await assertAccessible(page, 'chat');
  assertNoUiFailures(failures, 'chat');
  await context.close();
}

async function checkMobileHome(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  await page.goto(`${baseUrl}/`);
  await page.waitForSelector('.thingy-home-hero');
  const widths = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    viewport: window.innerWidth
  }));
  assert.ok(
    widths.doc <= widths.viewport + 1,
    `home page must not overflow on mobile (${widths.doc} > ${widths.viewport})`
  );
  const heroColumns = await page.evaluate(
    () => getComputedStyle(document.querySelector('.thingy-home-hero')).gridTemplateColumns.split(' ').length
  );
  assert.equal(heroColumns, 1, 'the hero collapses to one column at phone width');
  await assertAccessible(page, 'mobile home');
  assertNoUiFailures(failures, 'mobile home');
  await context.close();
}

async function checkMobileChat(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await seedSession(context);
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  await routeMockApi(page);
  await page.goto(`${baseUrl}/chat/`);

  await page.waitForSelector('.mobile-chatbar');
  await page.waitForSelector('.librarian-chat');
  // The rail is a drawer on phones: hidden until toggled, dismissed by the
  // scrim.
  assert.equal(await page.locator('.thingy-aui-rail').isVisible(), false, 'rail starts closed on phones');
  await page.locator('.mobile-chatbar-circle').click();
  await page.waitForSelector('.thingy-aui-rail', { state: 'visible' });
  assert.equal(
    await page.locator('.thingy-aui-newchat').first().isVisible(),
    true,
    'open mobile rail shows the new-chat action'
  );
  await page.locator('.rail-scrim').click({ position: { x: 380, y: 400 } });
  await page.waitForSelector('.thingy-aui-rail', { state: 'hidden' });

  await assertAccessible(page, 'mobile chat');
  assertNoUiFailures(failures, 'mobile chat');
  await context.close();
}

// A touch phone (Jamie 2026-10-01): nothing can hover, so the rail's row
// actions sit behind an always-visible "More actions" button that opens an
// action sheet, and the account menu is a bottom sheet. Delete must be
// reachable without hover; the confirm is cancelled so nothing is deleted.
async function checkTouchChat(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await seedSession(context);
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  await routeMockApi(page);
  const actions = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/conversations') && request.method() === 'POST') {
      try {
        actions.push(JSON.parse(request.postData() || '{}').action || 'list');
      } catch {
        actions.push('unknown');
      }
    }
  });
  await page.goto(`${baseUrl}/chat/`);
  await page.waitForSelector('.librarian-chat');
  await page.locator('.mobile-chatbar-circle').tap();
  await page.waitForSelector('.thingy-aui-rail', { state: 'visible' });
  const more = page.getByRole('button', { name: 'More actions for Smoke conversation' });
  await more.waitFor({ state: 'visible' });
  assert.equal(
    await page.locator('.thingy-aui-recents .thingy-row-actions').first().isVisible(),
    false,
    'hover-only row actions stay hidden on touch'
  );
  await more.tap();
  const sheet = page.getByRole('dialog', { name: 'Actions for Smoke conversation' });
  await sheet.waitFor();
  const sheetBox = await sheet.boundingBox();
  assert.ok(sheetBox && Math.abs(sheetBox.y + sheetBox.height - 844) <= 1, 'the action sheet sits on the bottom edge');
  assert.ok(sheetBox && sheetBox.width >= 389, 'the action sheet spans the phone width');
  await assertSharedType(page, 'touch action sheet', { display: false });
  await assertAccessible(page, 'touch action sheet');
  await sheet.getByRole('button', { name: 'Delete' }).tap();
  const confirm = page.getByRole('dialog', { name: 'Delete this conversation?' });
  await confirm.waitFor();
  await confirm.getByRole('button', { name: 'Cancel' }).tap();
  await confirm.waitFor({ state: 'hidden' });
  assert.ok(!actions.includes('delete'), 'cancelling the confirm deletes nothing');

  // The account menu is a bottom sheet with the build stamp.
  await page.locator('.rail-account-btn').tap();
  const account = page.getByRole('dialog', { name: 'Account' });
  await account.waitFor();
  assert.match((await account.locator('.rail-menu-build').textContent()).trim(), /^Build .+/);
  await assertAccessible(page, 'touch account sheet');
  await page.keyboard.press('Escape');
  await account.waitFor({ state: 'hidden' });
  assertNoUiFailures(failures, 'touch chat');
  await context.close();
}

async function checkSessionRecovery(browser, browserName) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => {
    if (!window.location.pathname.startsWith('/signin')) return;
    const expired = btoa(JSON.stringify({ exp: 1 })) + '.expired';
    window.localStorage.setItem('weeklyThingLibrarianToken', expired);
  });
  const page = await context.newPage();
  const failures = collectUiFailures(page);
  await routeMockApi(page);
  const emailActions = [];
  await page.route(`${apiHost}/auth`, async (route) => {
    const { action, turnstile_token: turnstileToken } = JSON.parse(route.request().postData() || '{}');
    if (action === 'verify_code' || action === 'session') return route.fallback();
    emailActions.push({ action, turnstileToken });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'magic_link_sent' }) });
  });
  const historyHeaders = [];
  let rejectHistory = false;
  await page.route(`${apiHost}/conversations`, async (route) => {
    historyHeaders.push(route.request().headers());
    if (!rejectHistory) return route.fallback();
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'History unavailable' })
    });
  });
  await page.goto(`${baseUrl}/signin/`);
  // The widget is drawn with the form, always shown, and the button waits
  // for its token (Playwright's click waits for the button to come free).
  await page.waitForFunction(() => window.smokeTurnstileOptions);
  assert.deepEqual(
    await page.evaluate(() => window.smokeTurnstileOptions),
    { appearance: 'always', size: 'flexible', action: 'thingy-signin' },
    'the sign-in widget is always shown'
  );
  await page.getByLabel('Email address').fill('thingy@thingelstad.com');
  await page.getByRole('button', { name: 'Email Me a Code' }).click();
  await page.getByLabel('Sign-in code').fill('123456');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL('**/chat/');
  await page.locator('.thingy-aui-recent').first().waitFor();
  assert.deepEqual(
    emailActions,
    [{ action: 'check', turnstileToken: 'smoke-turnstile-token' }],
    'the sign-in email request carries the Turnstile token'
  );
  assert.ok(historyHeaders.length > 0, 'history loads after signing in');
  assert.ok(
    historyHeaders.every((headers) => !headers.authorization),
    'fresh sign-in never resends the expired Bearer'
  );
  assert.equal(await page.evaluate(() => localStorage.getItem('weeklyThingLibrarianToken')), null);

  rejectHistory = true;
  await page.reload();
  const rail = page.locator('.thingy-aui-rail');
  await rail.getByRole('alert').waitFor();
  assert.equal(await rail.getByText('No conversations yet.').count(), 0);
  await page.screenshot({ path: `/tmp/thingy-history-error-${browserName}.png` });
  rejectHistory = false;
  await rail.getByRole('button', { name: 'Try again' }).click();
  await rail.locator('.thingy-aui-recent').first().waitFor();
  await page.screenshot({ path: `/tmp/thingy-history-recovered-${browserName}.png` });
  assertNoUiFailures(
    failures.filter((message) => !message.includes('503')),
    'session recovery'
  );
  await context.close();
}

// A Supporting Member's thank-you from signing in shows once, under the
// greeting of the next empty chat, and on no chat after it.
async function checkMemberThanks(browser, browserName) {
  const memberThanks = 'Thank you for giving through The Weekly Thing. I am glad you are here.';
  async function signIn(path, landing) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await routeMockApi(page, { memberThanks });
    await page.route(`${apiHost}/auth`, async (route) => {
      const { action } = JSON.parse(route.request().postData() || '{}');
      if (action === 'verify_code' || action === 'session') return route.fallback();
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'magic_link_sent' }) });
    });
    await page.goto(`${baseUrl}${path}`);
    await page.getByLabel('Email address').fill('thingy@thingelstad.com');
    await page.getByRole('button', { name: 'Email Me a Code' }).click();
    await page.getByLabel('Sign-in code').fill('123456');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL(landing);
    return { context, page, failures: collectUiFailures(page), greeting: page.locator('.thingy-aui-greeting') };
  }

  const first = await signIn('/signin/', '**/chat/');
  await first.greeting.getByText(memberThanks).waitFor();
  await first.page.screenshot({ path: `/tmp/thingy-member-thanks-${browserName}.png` });
  await first.page.locator('.thingy-aui-newchat').click();
  await first.greeting.waitFor();
  assert.equal(await first.greeting.getByText(memberThanks).count(), 0, 'a new chat does not thank again');
  await first.page.reload();
  await first.greeting.waitFor();
  assert.equal(await first.greeting.getByText(memberThanks).count(), 0, 'a reload does not thank again');
  assertNoUiFailures(first.failures, 'member thanks');
  await first.context.close();

  // Signing in to a conversation link: the thanks waits for the next new chat.
  const linked = await signIn(
    `/signin/?return=${encodeURIComponent('/chat/?conversation=conv-smoke')}`,
    '**/chat/?conversation=conv-smoke'
  );
  await linked.page.getByText('Jamie wrote about smoke tests').waitFor();
  assert.equal(await linked.page.getByText(memberThanks).count(), 0, 'a conversation link shows no thanks');
  await linked.page.locator('.thingy-aui-newchat').click();
  await linked.greeting.getByText(memberThanks).waitFor();
  await linked.page.locator('.thingy-aui-newchat').click();
  await linked.greeting.waitFor();
  assert.equal(await linked.greeting.getByText(memberThanks).count(), 0, 'the next new chat does not thank again');
  assertNoUiFailures(linked.failures, 'member thanks after a conversation link');
  await linked.context.close();
}

// A sharing failure went wrong on Thingy's side, so it wears his oops face.
async function checkSharingFailures(browser, browserName) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seedSession(context);
  const page = await context.newPage();
  await routeMockApi(page);
  let sharedAt = '';
  await page.route(`${apiHost}/conversations`, async (route) => {
    const { action } = JSON.parse(route.request().postData() || '{}');
    if (action === 'share' || action === 'unshare') {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Sharing is unavailable right now.' })
      });
    }
    if (action !== 'list') return route.fallback();
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        conversations: [
          {
            conversation_id: 'conv-smoke',
            title: 'Smoke conversation',
            updated_at: '2026-01-01T00:00:00Z',
            shared_at: sharedAt
          }
        ],
        total: 1
      })
    });
  });
  for (const [shared, choice, title] of [
    ['', 'Share', 'Sharing failed'],
    ['2026-01-01T00:00:00Z', 'Stop sharing', 'Could not stop sharing']
  ]) {
    sharedAt = shared;
    await page.goto(`${baseUrl}/chat/?conversation=conv-smoke`);
    await page.locator('.thingy-aui-recent').first().waitFor();
    await page.getByRole('button', { name: 'Share conversation' }).click();
    const dialog = page.locator('.thingy-dialog');
    await dialog.getByRole('button', { name: choice, exact: true }).click();
    await dialog.getByText(title).waitFor();
    assert.equal(await dialog.locator('.thingy-face[data-mood="oops"]').count(), 1, `${title} wears the oops face`);
    assert.equal(await dialog.locator('.thingy-icon-tile').count(), 0, `${title} has no warning triangle`);
    await page.screenshot({ path: `/tmp/thingy-sharing-failure-${shared ? 'stop' : 'start'}-${browserName}.png` });
  }
  await context.close();
}

// The cookie lapsed between visits (30-day TTL) while localStorage still
// holds the signed-in hint and profile. The chat must not render a
// half-signed-in shell (rail: "sign in again", account menu: the reader);
// it hands off to sign-in with the email prefilled and a return path.
async function checkExpiredSession(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => {
    if (!window.location.pathname.startsWith('/chat')) return;
    window.localStorage.setItem('thingySignedIn', '1');
    window.localStorage.setItem('thingyUserEmail', 'thingy@thingelstad.com');
    window.localStorage.setItem(
      'thingyUserProfile',
      JSON.stringify({ preferred_name: 'Smoke', status: 'premium', supporting_member: true })
    );
  });
  const page = await context.newPage();
  await routeMockApi(page);
  let historyRequests = 0;
  await page.route(`${apiHost}/auth`, async (route) => {
    const { action } = JSON.parse(route.request().postData() || '{}');
    const body = action === 'sign_out' ? { status: 'signed_out' } : { authenticated: false };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route(`${apiHost}/conversations`, async (route) => {
    historyRequests += 1;
    await route.fallback();
  });
  await page.goto(`${baseUrl}/chat/?conversation=conv-smoke`);
  await page.waitForURL('**/signin/**');
  const target = new URL(page.url());
  assert.equal(target.searchParams.get('return'), '/chat/?conversation=conv-smoke');
  assert.equal(await page.getByLabel('Email address').inputValue(), 'thingy@thingelstad.com');
  assert.equal(await page.evaluate(() => localStorage.getItem('thingySignedIn')), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('thingyUserProfile')), null);
  assert.equal(historyRequests, 0, 'a dead session never reaches the history endpoint');
  await context.close();
}

async function main() {
  for (const [name, browserType] of [
    ['Chromium', chromium],
    ['WebKit', webkit]
  ]) {
    const browser = await browserType.launch();
    try {
      await checkSignInRedirect(browser);
      await checkSharedType(browser);
      await checkSitesStrip(browser);
      await checkGuestPreview(browser);
      await checkMobileHome(browser);
      await checkReactChatGuest(browser);
      await checkSharePage(browser);
      await checkChat(browser);
      await checkMobileChat(browser);
      await checkTouchChat(browser);
      await checkSessionRecovery(browser, name);
      await checkMemberThanks(browser, name);
      await checkSharingFailures(browser, name);
      await checkExpiredSession(browser);
    } finally {
      await browser.close();
    }
    console.log(`Thingy browser smoke passed in ${name}.`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
