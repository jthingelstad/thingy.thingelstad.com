import { afterEach, beforeEach, expect, test, vi } from 'vitest';

// The sign-in buttons follow the Turnstile widget, not a clock (2026-12-02,
// Cloudflare's guide for a sign-in form, as Road Sign Math does): held until
// a token, a check that can't run said before any press, and in observe the
// buttons come free with the sentence while enforce keeps them held.

type Options = Record<string, unknown>;
type Callback = (...args: unknown[]) => unknown;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  delete window.turnstile;
  delete window.thingyTurnstileLoaded;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete window.turnstile;
  delete window.thingyTurnstileLoaded;
});

/** A stand-in for Cloudflare's API, already on the page; the test drives its callbacks. */
function fakeWidget() {
  const options: Options[] = [];
  const reset = vi.fn();
  const remove = vi.fn();
  window.turnstile = {
    render: (_el: HTMLElement, opts: Options) => {
      options.push(opts);
      return 'widget-1';
    },
    reset,
    remove
  } as unknown as ThingyTurnstileApi;
  const call = (name: string, ...args: unknown[]) => (options[options.length - 1][name] as Callback)(...args);
  return { options, reset, remove, call };
}

/** Cloudflare's script is asked for but the test decides what becomes of it. */
function heldScript() {
  let script: HTMLScriptElement | null = null;
  vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
    script = node as HTMLScriptElement;
    return node;
  });
  return () => script as unknown as HTMLScriptElement;
}

async function handle(mode: 'observe' | 'enforce' = 'observe') {
  const mod = await import('../src/shared/turnstile.ts');
  const slot = document.createElement('div');
  const turnstile = mod.attachTurnstile(() => slot, 'thingy-signin', mode);
  turnstile.start();
  await vi.advanceTimersByTimeAsync(0);
  return { mod, turnstile };
}

test('the widget is always shown, managed, flexible, retrying on its own, with the site key and action', async () => {
  const widget = fakeWidget();
  await handle();
  expect(widget.options).toHaveLength(1);
  expect(widget.options[0]).toMatchObject({
    sitekey: '0x4AAAAAAFWqGqZVkNAWfIQn',
    action: 'thingy-signin',
    appearance: 'always',
    size: 'flexible',
    'refresh-expired': 'auto',
    retry: 'auto'
  });
});

test('the buttons are held, checking, until the widget gives a token; then a press sends it', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'wait', text: mod.CHECKING, shown: true });
  expect(turnstile.take('reader@example.com')).toBeNull();
  widget.call('callback', 'tok-1');
  expect(turnstile.view()).toMatchObject({ free: true, kind: '', text: '' });
  expect(turnstile.take('reader@example.com')).toBe('tok-1');
});

test('no timer ever frees the buttons while the widget is still working', async () => {
  fakeWidget();
  const { mod, turnstile } = await handle();
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS - 1);
  expect(turnstile.view()).toMatchObject({ free: false, text: mod.CHECKING });
  expect(turnstile.take('reader@example.com')).toBeNull();
});

test('a checkbox asks, and is never given up on while it shows', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  widget.call('before-interactive-callback');
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'wait', text: mod.ASKING });
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS * 3);
  expect(turnstile.view()).toMatchObject({ free: false, text: mod.ASKING });
  widget.call('after-interactive-callback');
  widget.call('callback', 'tok-ticked');
  expect(turnstile.view().free).toBe(true);
});

test('a checkbox that shows after the wait ran out is asked for, not called a failure', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  expect(turnstile.view().text).toBe(mod.STUCK + mod.STILL);
  widget.call('before-interactive-callback');
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'wait', text: mod.ASKING });
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS * 10);
  expect(turnstile.view().text).toBe(mod.ASKING);
  widget.call('after-interactive-callback');
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  // And the wait runs again once the checkbox is gone.
  expect(turnstile.view().text).toBe(mod.STUCK + mod.STILL);
});

test('the Librarian’s own mode decides what a check that can’t run does to the buttons', async () => {
  fakeWidget();
  const mod = await import('../src/shared/turnstile.ts');
  const slot = document.createElement('div');

  let say: (mode: 'observe' | 'enforce' | null) => void = () => undefined;
  const asked = vi.fn(() => new Promise<'observe' | 'enforce' | null>((resolve) => (say = resolve)));
  const enforced = mod.attachTurnstile(() => slot, 'thingy-signin', 'observe', asked);
  enforced.start();
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  expect(asked).toHaveBeenCalledTimes(1);
  // Until the Librarian answers the page goes by what it was given.
  expect(enforced.view()).toMatchObject({ free: true, kind: 'wait', text: mod.STUCK + mod.STILL });
  say('enforce');
  await vi.advanceTimersByTimeAsync(0);
  expect(enforced.view()).toMatchObject({ free: false, kind: 'stop', text: mod.STUCK });
  enforced.dispose();

  // No answer, or a failed read, leaves the page as it was.
  for (const answer of [() => Promise.resolve(null), () => Promise.reject(new Error('offline'))]) {
    const kept = mod.attachTurnstile(() => slot, 'thingy-signin', 'observe', answer);
    kept.start();
    await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
    expect(kept.view()).toMatchObject({ free: true, text: mod.STUCK + mod.STILL });
    kept.dispose();
  }
});

test('the mode is read from the Librarian’s /health, and anything else is no answer', async () => {
  vi.doMock('../src/shared/thingy-config.ts', () => ({ librarianApiUrl: () => '/api' }));
  const mod = await import('../src/shared/turnstile.ts');
  const answer = (status: number, body: unknown) =>
    vi.spyOn(window, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

  const fetched = answer(200, { ok: true, turnstile_modes: { weekly: 'enforce', thingy: 'enforce', mcp: 'observe' } });
  expect(await mod.librarianTurnstileMode()).toBe('enforce');
  expect(fetched).toHaveBeenCalledWith('/api/health', { credentials: 'omit' });
  answer(200, { ok: true, turnstile_modes: { thingy: 'observe' } });
  expect(await mod.librarianTurnstileMode()).toBe('observe');
  answer(200, { ok: true });
  expect(await mod.librarianTurnstileMode()).toBeNull();
  answer(200, { turnstile_modes: { thingy: 'off' } });
  expect(await mod.librarianTurnstileMode()).toBeNull();
  answer(503, {});
  expect(await mod.librarianTurnstileMode()).toBeNull();
  vi.spyOn(window, 'fetch').mockRejectedValueOnce(new Error('offline'));
  expect(await mod.librarianTurnstileMode()).toBeNull();
  vi.doUnmock('../src/shared/thingy-config.ts');
});

test('nothing in GIVE_UP_MS says the check did not finish; observe frees the buttons', async () => {
  fakeWidget();
  const { mod, turnstile } = await handle();
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  expect(mod.GIVE_UP_MS).toBe(15_000);
  expect(turnstile.view()).toMatchObject({
    free: true,
    kind: 'wait',
    text: mod.STUCK + mod.STILL,
    reason: 'solving-timeout'
  });
  expect(turnstile.take('reader@example.com')).toBe('');
});

test('enforce keeps the buttons held and says it as an error', async () => {
  fakeWidget();
  const { mod, turnstile } = await handle('enforce');
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'stop', text: mod.STUCK });
  expect(turnstile.take('reader@example.com')).toBeNull();
});

test('a token that comes after the sentence frees the buttons, in enforce too', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle('enforce');
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  widget.call('callback', 'tok-late');
  expect(turnstile.view()).toMatchObject({ free: true, kind: '', reason: '' });
  expect(turnstile.take('reader@example.com')).toBe('tok-late');
});

test('a script that does not load is said at once', async () => {
  const script = heldScript();
  const { mod, turnstile } = await handle();
  script().onerror?.(new Event('error'));
  await vi.advanceTimersByTimeAsync(0);
  expect(turnstile.view()).toMatchObject({
    free: true,
    text: mod.BLOCKED + mod.STILL,
    reason: 'script-blocked',
    shown: false
  });
});

test('a script that loads without its API is said at once, held in enforce', async () => {
  heldScript();
  const { mod, turnstile } = await handle('enforce');
  window.thingyTurnstileLoaded?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'stop', text: mod.BLOCKED, reason: 'script-empty' });
});

test('a script that never arrives is said after GIVE_UP_MS', async () => {
  heldScript();
  const { mod, turnstile } = await handle();
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS - 1);
  expect(turnstile.view()).toMatchObject({ free: false, text: mod.CHECKING });
  await vi.advanceTimersByTimeAsync(1);
  expect(turnstile.view()).toMatchObject({ text: mod.BLOCKED + mod.STILL, reason: 'loading-timeout' });
});

test('a browser Cloudflare will not run in is told so', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  widget.call('unsupported-callback');
  expect(turnstile.view()).toMatchObject({ free: true, text: mod.UNSUPPORTED + mod.STILL, reason: 'unsupported' });
});

test('a code Cloudflare never retries ends the wait at once', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle('enforce');
  expect(widget.call('error-callback', '110200')).toBe(false);
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'stop', text: mod.STUCK, reason: 'error:110200' });
});

test('a retryable error keeps the buttons held while the widget retries, then a token frees them', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  expect(widget.call('error-callback', '600010')).toBe(false);
  expect(turnstile.view()).toMatchObject({ free: false, kind: 'wait', text: mod.CHECKING });
  widget.call('callback', 'tok-retried');
  expect(turnstile.view().free).toBe(true);
});

test('a retryable error that never clears is the reason when the wait ends', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  widget.call('error-callback', '600010');
  await vi.advanceTimersByTimeAsync(mod.GIVE_UP_MS);
  expect(turnstile.view()).toMatchObject({ text: mod.STUCK + mod.STILL, reason: 'error:600010' });
});

test('a token that expires holds the buttons until the refresh', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  widget.call('callback', 'tok-1');
  widget.call('expired-callback');
  expect(turnstile.view()).toMatchObject({ free: false, text: mod.CHECKING });
  widget.call('callback', 'tok-2');
  expect(turnstile.take('reader@example.com')).toBe('tok-2');
});

test('one token serves three requests for one address, then the widget makes a new one', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  widget.call('callback', 'tok-1');
  expect(mod.MAX_USES).toBe(3);
  expect(turnstile.take('reader@example.com')).toBe('tok-1');
  expect(turnstile.take('reader@example.com')).toBe('tok-1');
  expect(turnstile.take('reader@example.com')).toBe('tok-1');
  expect(widget.reset).toHaveBeenCalledWith('widget-1');
  expect(turnstile.view().free).toBe(false);
  expect(turnstile.take('reader@example.com')).toBeNull();
});

test('a used token is spent for another address: typing one resets the widget', async () => {
  const widget = fakeWidget();
  const { turnstile } = await handle();
  widget.call('callback', 'tok-1');
  turnstile.fit('other@example.com');
  expect(widget.reset).not.toHaveBeenCalled();
  turnstile.take('reader@example.com');
  turnstile.fit('reader@example.com');
  expect(widget.reset).not.toHaveBeenCalled();
  turnstile.fit('other@example.com');
  expect(widget.reset).toHaveBeenCalledTimes(1);
  expect(turnstile.view().free).toBe(false);
});

test('a token too old for the Librarian is renewed', async () => {
  const widget = fakeWidget();
  const { mod, turnstile } = await handle();
  widget.call('callback', 'tok-1');
  await vi.advanceTimersByTimeAsync(mod.MAX_AGE_MS);
  expect(widget.reset).toHaveBeenCalledTimes(1);
  expect(turnstile.view().free).toBe(false);
});

test('back from the browser cache, a token is renewed before the next press', async () => {
  const widget = fakeWidget();
  const { turnstile } = await handle();
  widget.call('callback', 'tok-1');
  const event = new Event('pageshow') as PageTransitionEvent;
  Object.defineProperty(event, 'persisted', { value: true });
  window.dispatchEvent(event);
  expect(widget.reset).toHaveBeenCalledTimes(1);
  expect(turnstile.take('reader@example.com')).toBeNull();
});

test('nothing is drawn or held until started, and the widget goes with the form', async () => {
  const widget = fakeWidget();
  const mod = await import('../src/shared/turnstile.ts');
  const turnstile = mod.attachTurnstile(() => document.createElement('div'), 'thingy-signin', 'observe');
  expect(turnstile.view()).toMatchObject({ free: false, kind: '', shown: false });
  turnstile.start();
  await vi.advanceTimersByTimeAsync(0);
  turnstile.dispose();
  expect(widget.remove).toHaveBeenCalledWith('widget-1');
});
