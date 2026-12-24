// @ts-check
import { librarianApiUrl } from './thingy-config.ts';
import { contractRequestHeaders } from './thingy-contracts.ts';
import { postJsonRequest } from './thingy-http.ts';

// Non-sensitive signed-in hint. The real session is an HttpOnly cookie the
// page cannot read; this only lets the shell render optimistically and lets
// tabs notice each other's sign-in state. Never treated as a credential.
const signedInHintKey = 'thingySignedIn';
const userEmailKey = 'thingyUserEmail';
const userProfileKey = 'thingyUserProfile';
const pendingReturnParamsKey = 'thingyPendingReturnParams';
const memberThanksKey = 'thingyMemberThanks';
const privateReturnParams = [
  'email',
  'prompt',
  'from',
  'explore',
  'issue',
  'scope',
  'corpus',
  'login_token',
  'magic_token'
];

function apiUrl() {
  return librarianApiUrl();
}

function normalizeEmail(value: unknown): string {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function sessionActive(): boolean {
  return Boolean(window.localStorage.getItem(signedInHintKey));
}

async function postJson(
  path: string,
  payload: unknown,
  headers: Record<string, string>,
  options: ThingyRequestOptions = {}
): Promise<ThingyApiResponse> {
  return postJsonRequest({
    baseUrl: apiUrl(),
    path,
    payload,
    headers,
    ...options,
    missingMessage: 'Thingy has not been connected to the archive API yet.'
  });
}

// Confirm (and slide) the session with the server, with the 'session'
// probe: the HttpOnly cookie rides along on the same-origin request. The
// email rides along (self-bound server-side) so entitlements re-verify
// instead of silently decaying. Returns the parsed payload or null.
let sessionConfirmedAt = 0;
const sessionConfidenceMs = 10 * 60 * 1000;
let inFlightRefresh: Promise<ThingyApiResponse | null> | null = null;
let lastRefreshUnreachable = false;

// Deduped: chat bootstrap fires the profile refresh and the conversation
// gate concurrently; one probe answers both.
async function refreshAuth() {
  if (!inFlightRefresh) {
    inFlightRefresh = performRefresh().finally(() => {
      inFlightRefresh = null;
    });
  }
  return inFlightRefresh;
}

async function performRefresh(): Promise<ThingyApiResponse | null> {
  lastRefreshUnreachable = false;
  try {
    const data = await postJson('/auth', { action: 'session', email: storedEmail() || undefined }, {});
    if (!data || data.authenticated !== true) {
      window.localStorage.removeItem(signedInHintKey);
      sessionConfirmedAt = 0;
      return null;
    }
    persistAuth(data, storedEmail());
    return data;
  } catch (error) {
    const status = Number((error as { status?: number })?.status || 0);
    if (status === 401 || status === 403) {
      // Definitive rejection: the session is dead.
      window.localStorage.removeItem(signedInHintKey);
      sessionConfirmedAt = 0;
      return null;
    }
    // Unreachable or server trouble: keep the current belief. Signing out
    // over a network blip would destroy a valid server-side session (and
    // the composer text with it); the next real API call surfaces its own
    // error if the problem persists.
    lastRefreshUnreachable = true;
    return null;
  }
}

// Cheap gate used before every send: trust a recent server confirmation,
// otherwise probe (which also slides the cookie server-side). Fails open
// briefly when the probe cannot reach the server at all.
async function ensureSession() {
  if (!sessionActive()) return false;
  if (Date.now() - sessionConfirmedAt < sessionConfidenceMs) return true;
  if (await refreshAuth()) return true;
  if (lastRefreshUnreachable && sessionActive()) {
    // Retry the probe roughly a minute from now instead of every gate.
    sessionConfirmedAt = Date.now() - sessionConfidenceMs + 60 * 1000;
    return true;
  }
  return false;
}

async function requireSession() {
  if (await ensureSession()) return;
  const error = new Error('Sign in again to load your saved chats.');
  error.status = 401;
  throw error;
}

async function postSessionJson(path: string, payload: unknown): Promise<ThingyApiResponse> {
  await requireSession();
  return postJson(path, payload, {});
}

function normalizeModes(modes: unknown): ThingyMode[] {
  return Array.isArray(modes)
    ? modes.filter((mode): mode is ThingyMode => Boolean(mode && typeof mode === 'object' && 'id' in mode))
    : [];
}

function mergeProfile(data: ThingyAuthData = {}, email = ''): LibrarianProfile {
  const emailValue = normalizeEmail(data.email || email);
  if (emailValue) window.localStorage.setItem(userEmailKey, emailValue);
  // Whose profile it is goes with it. Without that, signing in as someone else
  // kept the last reader's name and standing wherever the answer left them out.
  const stored = storedProfile();
  const existingProfile = emailValue && stored.email && stored.email !== emailValue ? {} : stored;
  const incomingProfile = data.profile && typeof data.profile === 'object' ? data.profile : {};
  const hasIncomingEntitlements = Array.isArray(data.entitlements) || Array.isArray(incomingProfile.entitlements);
  const incomingEntitlements = Array.isArray(data.entitlements) ? data.entitlements : incomingProfile.entitlements;
  const entitlements = Array.isArray(incomingEntitlements) ? incomingEntitlements : existingProfile.entitlements;
  const profile = {
    ...existingProfile,
    ...incomingProfile,
    email: emailValue || existingProfile.email,
    preferred_name: String(incomingProfile.preferred_name || existingProfile.preferred_name || '').trim(),
    status: data.status || incomingProfile.status || existingProfile.status || '',
    supporting_member: hasIncomingEntitlements
      ? Boolean(
          data.status === 'premium' ||
          incomingProfile.supporting_member ||
          (Array.isArray(entitlements) && entitlements.includes('supporting_member'))
        )
      : Boolean(incomingProfile.supporting_member || existingProfile.supporting_member),
    entitlements,
    modes: normalizeModes(data.modes || incomingProfile.modes || existingProfile.modes)
  };
  window.localStorage.setItem(userProfileKey, JSON.stringify(profile));
  return profile;
}

function updateStoredProfile(patch: Partial<LibrarianProfile> = {}): LibrarianProfile {
  const existingProfile = storedProfile();
  const profile = { ...existingProfile, ...(patch || {}) };
  window.localStorage.setItem(userProfileKey, JSON.stringify(profile));
  return profile;
}

// The session credential is the HttpOnly cookie the server just set; the
// page records only the non-sensitive hint and profile. The body token is
// deliberately NOT stored (cookie-era clients never persist a credential).
function persistAuth(data: ThingyAuthData, email: string): LibrarianProfile | null {
  if (!data) return null;
  window.localStorage.setItem(signedInHintKey, '1');
  sessionConfirmedAt = Date.now();
  return mergeProfile(data, email);
}

// The thank-you the Librarian writes when a Supporting Member signs in. It
// waits here for the chat page, which reads it once, so it shows on that one
// arrival and never again.
function holdMemberThanks(message: string) {
  try {
    window.sessionStorage.setItem(memberThanksKey, message);
  } catch {
    /* storage denied: the sign-in still works, without the thanks */
  }
}

function takeMemberThanks(): string {
  try {
    const message = window.sessionStorage.getItem(memberThanksKey) || '';
    window.sessionStorage.removeItem(memberThanksKey);
    return message;
  } catch {
    return '';
  }
}

function clearAuth() {
  takeMemberThanks();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...contractRequestHeaders()
  };
  try {
    // Best-effort server-side cookie clear that survives the sign-out
    // navigation. Failure is harmless: the 30-day TTL bounds the cookie.
    void window.fetch(`${apiUrl()}/auth`, {
      method: 'POST',
      keepalive: true,
      headers,
      body: JSON.stringify({ action: 'sign_out' })
    });
  } catch (error) {
    /* ignored */
  }
  window.localStorage.removeItem(signedInHintKey);
  window.localStorage.removeItem(userProfileKey);
  sessionConfirmedAt = 0;
}

// Signing out on purpose takes the unsent questions along: the next person in
// this tab must not find them. An expired session keeps them (clearAuth does
// not call this), since the same person is on the way back.
function clearDrafts() {
  try {
    Object.keys(window.sessionStorage)
      .filter((key) => key.startsWith('thingyDraft:'))
      .forEach((key) => window.sessionStorage.removeItem(key));
  } catch {
    /* storage denied: no drafts either */
  }
}

function storedEmail() {
  return normalizeEmail(window.localStorage.getItem(userEmailKey) || '');
}

function storedProfile(): LibrarianProfile {
  try {
    return (JSON.parse(window.localStorage.getItem(userProfileKey) || '{}') || {}) as LibrarianProfile;
  } catch (error) {
    return {};
  }
}

function relativeUrl(value: unknown, defaultPath = '/'): URL {
  const raw = String(value || defaultPath || '/').trim();
  if (!raw.startsWith('/') || raw.startsWith('//')) return new URL(defaultPath || '/', window.location.origin);
  return new URL(raw, window.location.origin);
}

function pathFromUrl(url: URL): string {
  // new URL('/..//evil.com', origin).pathname is '//evil.com' - collapse
  // leading slashes so the result can never be protocol-relative
  // (audit W5; today every consumer re-guards, keep it structurally safe).
  return `${url.pathname.replace(/^\/{2,}/, '/')}${url.search}${url.hash}`;
}

function stashPrivateReturnParams(url: URL) {
  const moved: Array<[string, string]> = [];
  privateReturnParams.forEach((name) => {
    const values = url.searchParams.getAll(name);
    if (!values.length) return;
    values.forEach((value) => moved.push([name, value]));
    url.searchParams.delete(name);
  });
  if (!moved.length) return;
  try {
    window.sessionStorage.setItem(
      pendingReturnParamsKey,
      JSON.stringify({
        path: url.pathname,
        params: moved
      })
    );
  } catch (error) {
    // If sessionStorage is unavailable, prefer a clean sign-in URL over leaking private params.
  }
}

function returnPath(defaultPath = '/'): string {
  const params = new URLSearchParams(window.location.search);
  return pathFromUrl(relativeUrl(params.get('return'), defaultPath || '/'));
}

function restorePendingReturnParams(returnTo: string): string {
  const url = relativeUrl(returnTo, '/chat/');
  try {
    const pending = (JSON.parse(window.sessionStorage.getItem(pendingReturnParamsKey) || '{}') || {}) as {
      path?: string;
      params?: Array<[string, string]>;
    };
    if (pending.path === url.pathname && Array.isArray(pending.params)) {
      pending.params.forEach(([name, value]) => {
        if (name && !url.searchParams.has(name)) url.searchParams.append(name, value);
      });
      window.sessionStorage.removeItem(pendingReturnParamsKey);
    }
  } catch (error) {
    window.sessionStorage.removeItem(pendingReturnParamsKey);
  }
  return pathFromUrl(url);
}

function signInUrl(returnTo = ''): string {
  const url = new URL('/signin/', window.location.origin);
  const destination = relativeUrl(
    returnTo || `${window.location.pathname}${window.location.search}${window.location.hash}`,
    '/chat/'
  );
  stashPrivateReturnParams(destination);
  url.searchParams.set('return', pathFromUrl(destination));
  return url.toString();
}

export {
  signedInHintKey,
  userEmailKey,
  pendingReturnParamsKey,
  apiUrl,
  normalizeEmail,
  sessionActive,
  postJson,
  postSessionJson,
  refreshAuth,
  ensureSession,
  requireSession,
  mergeProfile,
  updateStoredProfile,
  persistAuth,
  holdMemberThanks,
  takeMemberThanks,
  clearAuth,
  clearDrafts,
  storedEmail,
  storedProfile,
  returnPath,
  restorePendingReturnParams,
  signInUrl
};
