import assert from 'node:assert/strict';
import test from 'node:test';
import { seedSession } from '../scripts/lib/qa-session.mjs';

function fakeContext(status) {
  const calls = { posts: [], scripts: [] };
  return {
    calls,
    request: {
      post: async (url, options) => {
        calls.posts.push({ url, ...options });
        return { ok: () => status < 400, status: () => status };
      }
    },
    addInitScript: async (script, arg) => calls.scripts.push({ script, arg })
  };
}

const auth = {
  baseUrl: 'http://127.0.0.1:8080/',
  token: 'qa-token',
  email: 'qa@example.com',
  profile: { status: 'premium' }
};

test('the real-API QA trades its token for the cookie and gives the page no credential', async () => {
  const context = fakeContext(200);
  await seedSession(context, auth);
  assert.deepEqual(context.calls.posts, [
    {
      url: 'http://127.0.0.1:8080/api/auth',
      headers: { authorization: 'Bearer qa-token' },
      data: { action: 'refresh_session', email: 'qa@example.com' }
    }
  ]);
  assert.equal(context.calls.scripts.length, 1);
  const { script, arg } = context.calls.scripts[0];
  assert.doesNotMatch(JSON.stringify(arg), /qa-token/);
  // Run the page script against a stand-in window: it writes the hint and
  // the profile, and nothing an old build would read as a token.
  const stored = new Map();
  global.window = { localStorage: { setItem: (key, value) => stored.set(key, value) } };
  script(arg);
  delete global.window;
  assert.deepEqual([...stored.keys()].sort(), ['thingySignedIn', 'thingyUserEmail', 'thingyUserProfile']);
  assert.equal(stored.get('thingyUserEmail'), 'qa@example.com');
});

test('a refused exchange stops the QA before any page is seeded', async () => {
  const context = fakeContext(401);
  await assert.rejects(seedSession(context, auth), /Session cookie exchange failed: 401/);
  assert.equal(context.calls.scripts.length, 0);
});
