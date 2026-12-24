import assert from 'node:assert/strict';
import test from 'node:test';

function storage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, String(value))
  };
}

function installWindow(url = 'http://localhost:8080/chat/') {
  const location = new URL(url);
  global.window = {
    atob: (value) => Buffer.from(value, 'base64').toString('binary'),
    clearTimeout,
    localStorage: storage(),
    location,
    sessionStorage: storage(),
    setTimeout
  };
  return global.window;
}

test('signInUrl keeps private app params out of the visible sign-in return URL', async () => {
  const win = installWindow(
    'http://localhost:8080/chat/?email=reader@example.com&prompt=What%20about%20RSS%3F&from=https%3A%2F%2Fweekly.thingelstad.com%2Farchive%2F123%2F&corpus=blog&mode=thingy'
  );
  const session = await import('../src/shared/thingy-session.ts');

  const url = new URL(session.signInUrl(), win.location.origin);
  const returnTo = url.searchParams.get('return');

  assert.equal(url.pathname, '/signin/');
  assert.equal(returnTo, '/chat/?mode=thingy');
  assert.doesNotMatch(url.href, /reader@example\.com|What%20about%20RSS|weekly\.thingelstad\.com|corpus=blog/);

  const restored = session.restorePendingReturnParams(returnTo);
  assert.equal(
    restored,
    '/chat/?mode=thingy&email=reader%40example.com&prompt=What+about+RSS%3F&from=https%3A%2F%2Fweekly.thingelstad.com%2Farchive%2F123%2F&corpus=blog'
  );
  assert.equal(win.sessionStorage.getItem(session.pendingReturnParamsKey), null);
});

test('returnPath rejects external and protocol-relative return targets', async () => {
  installWindow('http://localhost:8080/signin/?return=https%3A%2F%2Fevil.example%2F');
  const session = await import('../src/shared/thingy-session.ts');

  assert.equal(session.returnPath('/chat/'), '/chat/');

  installWindow('http://localhost:8080/signin/?return=%2F%2Fevil.example%2F');
  assert.equal(session.returnPath('/chat/'), '/chat/');
});

test('a signed-in request confirms the cookie session and sends no authorization header', async () => {
  const win = installWindow();
  win.ThingyConfig = { librarianApiUrl: '/api' };
  global.document = { querySelector: () => null };
  const session = await import('../src/shared/thingy-session.ts?cookie');
  // A token an old build left behind is not a session and is never sent.
  win.localStorage.setItem('weeklyThingLibrarianToken', 'left-behind.token');
  assert.equal(session.sessionActive(), false);
  win.localStorage.setItem(session.signedInHintKey, '1');
  const calls = [];
  win.fetch = async (url, options) => {
    calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return new Response(
      JSON.stringify(url.endsWith('/auth') ? { authenticated: true } : { conversations: [], total: 0 })
    );
  };
  await session.postSessionJson('/conversations', { action: 'list' });
  assert.equal(calls[0].body.action, 'session');
  assert.equal(calls[1].url, '/api/conversations');
  for (const call of calls) assert.equal(call.headers.authorization, undefined);
});

test('a rejected cookie session prevents a signed-in history request', async () => {
  const win = installWindow();
  win.ThingyConfig = { librarianApiUrl: '/api' };
  global.document = { querySelector: () => null };
  const session = await import('../src/shared/thingy-session.ts?rejected');
  win.localStorage.setItem(session.signedInHintKey, '1');
  const calls = [];
  win.fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ authenticated: false }));
  };
  await assert.rejects(session.postSessionJson('/conversations', { action: 'list' }), { status: 401 });
  assert.deepEqual(calls, ['/api/auth']);
  assert.equal(session.sessionActive(), false);
});

test('a token left by an old build signs nobody in and is never sent', async () => {
  const win = installWindow();
  win.ThingyConfig = { librarianApiUrl: '/api' };
  global.document = { querySelector: () => null };
  const session = await import('../src/shared/thingy-session.ts?leftover');
  const live = `${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.sig`;
  win.localStorage.setItem('weeklyThingLibrarianToken', live);
  const calls = [];
  win.fetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return new Response(JSON.stringify({ authenticated: true }));
  };
  assert.equal(session.sessionActive(), false);
  assert.equal(await session.ensureSession(), false);
  await assert.rejects(session.postSessionJson('/conversations', { action: 'list' }), { status: 401 });
  assert.deepEqual(calls, [], 'no request is made on the strength of the old token');
  assert.equal('authHeaders' in session, false);
  assert.equal('token' in session, false);
});

test('a code sign-in records the cookie session and keeps no credential in the page', async () => {
  const win = installWindow();
  win.ThingyConfig = { librarianApiUrl: '/api' };
  global.document = { querySelector: () => null };
  const session = await import('../src/shared/thingy-session.ts?signin');
  // The server's verify_code answer still carries a token in its body; the
  // credential is the HttpOnly cookie it set, so the body token is dropped.
  session.persistAuth(
    { token: 'body-token', authenticated: true, profile: { preferred_name: 'Reader' } },
    'reader@example.com'
  );
  assert.equal(session.sessionActive(), true);
  assert.equal(session.storedEmail(), 'reader@example.com');
  for (const key of ['weeklyThingLibrarianToken', session.signedInHintKey, session.userEmailKey, 'thingyUserProfile']) {
    assert.doesNotMatch(String(win.localStorage.getItem(key)), /body-token/, key);
  }
  const calls = [];
  win.fetch = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return new Response(JSON.stringify({ conversations: [], total: 0 }));
  };
  await session.postSessionJson('/conversations', { action: 'list' });
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/api/conversations'],
    'a fresh sign-in is trusted without another probe'
  );
  assert.equal(calls[0].headers.authorization, undefined);
});

test("signing in as someone else does not keep the last reader's name", async () => {
  installWindow();
  global.document = { querySelector: () => null };
  const session = await import('../src/shared/thingy-session.ts?someone-else');
  session.persistAuth({ status: 'premium', profile: { preferred_name: 'Alice' } }, 'a@example.com');
  assert.equal(session.persistAuth({ status: 'active' }, 'a@example.com').preferred_name, 'Alice');
  const other = session.persistAuth({ status: 'active' }, 'b@example.com');
  assert.equal(other.preferred_name, '');
  assert.equal(other.supporting_member, false);
});

test('signing out on purpose leaves no unsent question in the tab', async () => {
  const win = installWindow();
  win.sessionStorage['thingyDraft:new'] = 'private';
  win.sessionStorage['thingyPendingPrompt'] = 'kept';
  const removed = [];
  win.sessionStorage.removeItem = (key) => removed.push(key);
  const session = await import('../src/shared/thingy-session.ts?drafts');
  session.clearDrafts();
  assert.deepEqual(removed, ['thingyDraft:new']);
});
