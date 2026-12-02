// Cloudflare Turnstile for the sign-in page's email actions (check,
// subscribe, resend). Bots were typing real people's addresses into the
// Librarian's email flows so our mail landed in their inboxes; the Librarian
// checks a Turnstile token on those actions (librarian-thing
// apps/librarian/lambda/shared/turnstile.mts).
//
// Since 2026-12-02 the form does what Cloudflare's own guide for a sign-in
// form does, as Road Sign Math's does (roadsignmath.xyz
// src/quiz/turnstile.ts). Until then the widget was hidden unless it asked
// (`interaction-only`), loaded only once someone typed, and a press waited up
// to three seconds for a token and then sent without one; on Road Sign Math
// the same design never once posted a token from a real sign-in.
//
// - **The widget is always shown** (`appearance: 'always'`, Cloudflare's
//   default and "the best option for most implementations"), managed, as wide
//   as the form (`size: 'flexible'`), drawn as soon as the form is (not on a
//   magic-link landing or an already-signed-in visit, which leave the page).
// - **The buttons follow the widget, not a clock.** Every button that sends
//   mail is held (disabled, with `CHECKING` under the widget, or `ASKING`
//   while Cloudflare shows a checkbox) until the widget gives a token; then a
//   press sends at once. A token that expires holds them again until the
//   widget's own refresh.
// - **A check that can't run is said on the page, before any press**:
//   `BLOCKED` when Cloudflare's script didn't load (`script-blocked`), came
//   without its API (`script-empty`) or never arrived (`loading-timeout`);
//   `UNSUPPORTED` for Cloudflare's unsupported-callback; `STUCK` for a code
//   Cloudflare never retries (`FINAL_CODES`) or no token in `GIVE_UP_MS`
//   (`solving-timeout`, or the last `error:<code>`; never while a checkbox is
//   showing, which is the reader's to answer). What the buttons do then is the
//   Librarian's mode for this page (asked from its `/health`, which lists
//   `turnstile_modes`; `LIBRARIAN_TURNSTILE_MODE` until it answers): in `observe`,
//   where nobody is refused, they come free, the sentence ends with `STILL`
//   and the request goes without a token; in `enforce` they stay held and the
//   sentence is an error, since that request would only be refused. A token
//   that comes later frees them either way.
// - **A Cloudflare error is not the end.** The widget retries on its own
//   (`retry: 'auto'`, every `RETRY_INTERVAL_MS`); the error is remembered and
//   the buttons stay held. The error callback returns false, as Cloudflare's
//   retry example does, to let Turnstile handle the retry.
// - **One press, one request.** A token is single-use at Cloudflare, but the
//   Librarian keeps its verdict for five minutes and three uses, bound to the
//   first address it was sent with, so one token covers check then subscribe.
//   A token that has served three requests, is `MAX_AGE_MS` old, is bound to
//   an address no longer typed, or went with a request that failed is spent:
//   the widget is reset and the buttons are held until its new token. So is
//   one the page comes back to from the browser's back/forward cache.
//
// The request carries the token or nothing: the Librarian's `/auth` contract
// has no field for the page's reason or for how long the widget held the
// buttons, and adding one is a contract change (see AGENTS.md).
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { librarianApiUrl } from './thingy-config.ts';

// Widget "thingelstad.com sign-in and subscribe"; the site key is public.
const SITE_KEY = '0x4AAAAAAFWqGqZVkNAWfIQn';
const TURNSTILE_SCRIPT =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=thingyTurnstileLoaded';

export type TurnstileMode = 'observe' | 'enforce';

/**
 * What the Librarian does with a sign-in request that has no good token,
 * which decides whether a check that can't run frees the buttons. It must
 * match the Librarian's mode for the `thingy` site (`TURNSTILE_MODE_THINGY`,
 * else `TURNSTILE_MODE`, else observe). The page asks the Librarian for it
 * (`librarianTurnstileMode`), so this is only what the page goes by until the
 * answer comes, and when it does not.
 */
export const LIBRARIAN_TURNSTILE_MODE: TurnstileMode = 'observe';

/**
 * The Librarian's own word on its mode for Thingy: `GET /health` lists
 * `turnstile_modes` by site. Null when it can't be read, which leaves the
 * page on `LIBRARIAN_TURNSTILE_MODE`.
 */
export async function librarianTurnstileMode(): Promise<TurnstileMode | null> {
  try {
    const base = librarianApiUrl();
    if (!base) return null;
    const response = await window.fetch(`${base}/health`, { credentials: 'omit' });
    if (!response.ok) return null;
    const body = (await response.json()) as { turnstile_modes?: { thingy?: unknown } } | null;
    const mode = body?.turnstile_modes?.thingy;
    return mode === 'enforce' || mode === 'observe' ? mode : null;
  } catch {
    return null;
  }
}

/** How often the widget retries after an error (Cloudflare's default is 8 s). */
export const RETRY_INTERVAL_MS = 2000;
/**
 * How long a widget with no token, no final error and no checkbox showing
 * holds the buttons before the page says it didn't finish.
 */
export const GIVE_UP_MS = 15_000;
/** The Librarian remembers a verdict for three uses and five minutes. */
export const MAX_USES = 3;
export const MAX_AGE_MS = 270_000;

/** Under the widget while it works, and while it asks. */
export const CHECKING = 'Checking your browser…';
export const ASKING = 'Check the box above to continue.';
/** Cloudflare's script didn't load, came empty or never arrived. */
export const BLOCKED =
  'Your browser didn’t load the check that confirms you’re not a bot. If you use a content or ad blocker, turn it off for this site and reload the page, or try another browser.';
/** Cloudflare's unsupported-callback. */
export const UNSUPPORTED = 'This browser can’t run the check that confirms you’re not a bot. Try another browser.';
/** A code Cloudflare never retries, or nothing in `GIVE_UP_MS`. */
export const STUCK =
  'The check that confirms you’re not a bot didn’t finish. Reload the page to try again, or try another browser.';
/** Added in observe, where the buttons come free anyway. */
export const STILL = ' You can still sign in.';

/** The client-side error codes Cloudflare documents as not retried. */
export const FINAL_CODES = ['110100', '110110', '110200', '200100', '400020', '400021', '400070'];

const BLOCKED_REASONS = ['script-blocked', 'script-empty', 'loading-timeout'];

let loading: Promise<ThingyTurnstileApi> | null = null;

function loadTurnstile(): Promise<ThingyTurnstileApi> {
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    window.thingyTurnstileLoaded = () => {
      const api = window.turnstile;
      if (api && typeof api.render === 'function') resolve(api);
      else reject(new Error('script-empty'));
    };
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.defer = true;
    script.onerror = () => reject(new Error('script-blocked'));
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * What the form shows: whether the buttons are free, and the words under the
 * widget (`wait` quiet, `stop` an error). `reason` is why there is no token.
 */
export interface TurnstileView {
  free: boolean;
  kind: '' | 'wait' | 'stop';
  text: string;
  reason: string;
  /** The widget has (or will have) its box on the page. */
  shown: boolean;
}

export interface TurnstileHandle {
  start(): void;
  dispose(): void;
  view(): TurnstileView;
  /** The token for a request to this address, '' to send without one, or null while held. */
  take(email: string): string | null;
  /** The address typed now; a token bound to another one is spent. */
  fit(email: string): void;
  /** A token went with a request that failed or was refused: get a new one. */
  reset(): void;
  subscribe(listener: () => void): () => void;
  version(): number;
}

function attachTurnstile(
  slot: () => HTMLElement | null,
  action: string,
  mode: TurnstileMode,
  askMode?: () => Promise<TurnstileMode | null>
): TurnstileHandle {
  // `mode` until the Librarian says its own (`askMode`), and when it does not.
  let hold = mode === 'enforce';
  let started = false;
  let generation = 0;
  let api: ThingyTurnstileApi | null = null;
  let widgetId: string | null = null;
  let loaded = false;
  // final: why there is no token, said on the page. lastError: Cloudflare's
  // newest error, while its own retry may still bring a token.
  let token = '';
  let final = '';
  let lastError = '';
  let interactive = false;
  let uses = 0;
  let boundEmail = '';
  let giveUpTimer = 0;
  let ageTimer = 0;
  let changes = 0;
  const listeners = new Set<() => void>();

  function emit() {
    changes += 1;
    for (const listener of listeners) listener();
  }

  function clearGiveUp() {
    if (giveUpTimer) window.clearTimeout(giveUpTimer);
    giveUpTimer = 0;
  }

  function arm() {
    clearGiveUp();
    giveUpTimer = window.setTimeout(giveUp, GIVE_UP_MS);
  }

  function stop(reason: string) {
    token = '';
    final = reason;
    clearGiveUp();
    emit();
  }

  // Nothing in GIVE_UP_MS: said, unless a checkbox is showing (then it is
  // asked again later).
  function giveUp() {
    giveUpTimer = 0;
    if (token || final) return;
    if (interactive) return arm();
    stop(lastError || (loaded ? 'solving-timeout' : 'loading-timeout'));
  }

  function reset() {
    if (!started) return;
    token = '';
    uses = 0;
    boundEmail = '';
    if (ageTimer) window.clearTimeout(ageTimer);
    ageTimer = 0;
    if (api && widgetId !== null) {
      try {
        api.reset(widgetId);
      } catch {
        // A widget that is already gone gives nothing more; the give-up timer says so.
      }
    }
    if (!final) arm();
    emit();
  }

  function onPageShow(event: PageTransitionEvent) {
    if (event.persisted && token) reset();
  }

  function draw(loadedApi: ThingyTurnstileApi, mine: number) {
    if (mine !== generation) return;
    loaded = true;
    api = loadedApi;
    const container = slot();
    if (!container) return stop('no-widget');
    try {
      widgetId = loadedApi.render(container, {
        sitekey: SITE_KEY,
        action,
        appearance: 'always',
        size: 'flexible',
        'refresh-expired': 'auto',
        retry: 'auto',
        'retry-interval': RETRY_INTERVAL_MS,
        'response-field': false,
        callback: (value: string) => {
          token = value;
          uses = 0;
          boundEmail = '';
          final = '';
          lastError = '';
          interactive = false;
          clearGiveUp();
          if (ageTimer) window.clearTimeout(ageTimer);
          ageTimer = window.setTimeout(reset, MAX_AGE_MS);
          emit();
        },
        'expired-callback': () => {
          token = '';
          if (!final) arm();
          emit();
        },
        // A checkbox that shows after the wait ran out means the check can go
        // on: the words follow the widget, and the wait runs again for
        // whatever comes after the checkbox.
        'before-interactive-callback': () => {
          interactive = true;
          final = '';
          arm();
          emit();
        },
        'after-interactive-callback': () => {
          interactive = false;
          if (!token && !final) arm();
          emit();
        },
        'unsupported-callback': () => stop('unsupported'),
        'error-callback': (code: unknown) => {
          token = '';
          const clean =
            String(code ?? '')
              .replace(/[^a-z0-9]/gi, '')
              .slice(0, 12) || 'unknown';
          lastError = `error:${clean}`;
          interactive = false;
          if (FINAL_CODES.includes(clean)) {
            stop(lastError);
            return false;
          }
          if (!giveUpTimer && !final) arm();
          emit();
          return false;
        }
      });
    } catch {
      stop('script-empty');
    }
  }

  function view(): TurnstileView {
    const free = started && (!!token || (!!final && !hold));
    const shown = started && !BLOCKED_REASONS.includes(final);
    const reason = token ? '' : final;
    if (!started || token) return { free, kind: '', text: '', reason, shown };
    if (!final) return { free, kind: 'wait', text: interactive ? ASKING : CHECKING, reason, shown };
    const why = final === 'unsupported' ? UNSUPPORTED : BLOCKED_REASONS.includes(final) ? BLOCKED : STUCK;
    return hold
      ? { free, kind: 'stop', text: why, reason, shown }
      : { free, kind: 'wait', text: why + STILL, reason, shown };
  }

  return {
    start() {
      if (started) return;
      started = true;
      const mine = ++generation;
      arm();
      window.addEventListener('pageshow', onPageShow);
      emit();
      askMode?.().then(
        (asked) => {
          if (mine !== generation || !asked || (asked === 'enforce') === hold) return;
          hold = asked === 'enforce';
          emit();
        },
        () => undefined
      );
      loadTurnstile().then(
        (loadedApi) => draw(loadedApi, mine),
        (error: Error) => {
          if (mine === generation) stop(error.message || 'script-blocked');
        }
      );
    },
    dispose() {
      if (!started) return;
      started = false;
      generation += 1;
      clearGiveUp();
      if (ageTimer) window.clearTimeout(ageTimer);
      ageTimer = 0;
      window.removeEventListener('pageshow', onPageShow);
      if (api && widgetId !== null) {
        try {
          api.remove?.(widgetId);
        } catch {
          // Already gone.
        }
      }
      widgetId = null;
      token = '';
      final = '';
      lastError = '';
      interactive = false;
      loaded = false;
    },
    view,
    take(rawEmail: string) {
      if (!view().free) return null;
      if (!token) return '';
      const sent = token;
      uses += 1;
      boundEmail = String(rawEmail || '')
        .trim()
        .toLowerCase();
      if (uses >= MAX_USES) reset();
      return sent;
    },
    fit(rawEmail: string) {
      const email = String(rawEmail || '')
        .trim()
        .toLowerCase();
      if (token && boundEmail && boundEmail !== email) reset();
    },
    reset,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => changes
  };
}

// Exported for tests; components use useTurnstile.
export { attachTurnstile };

/**
 * One widget per component, drawn into the element `slotRef` points at once
 * `enabled` is true, and removed when the component goes.
 */
export function useTurnstile(
  action: string,
  { enabled = true, mode }: { enabled?: boolean; mode?: TurnstileMode } = {}
) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const handle = useRef<TurnstileHandle | null>(null);
  // A mode given is the mode (tests); otherwise the Librarian is asked.
  if (!handle.current)
    handle.current = mode
      ? attachTurnstile(() => slotRef.current, action, mode)
      : attachTurnstile(() => slotRef.current, action, LIBRARIAN_TURNSTILE_MODE, librarianTurnstileMode);
  const turnstile = handle.current;
  useSyncExternalStore(turnstile.subscribe, turnstile.version);
  useEffect(() => {
    if (!enabled) return;
    turnstile.start();
    return () => turnstile.dispose();
  }, [enabled, turnstile]);
  return { slotRef, turnstile, view: turnstile.view() };
}
