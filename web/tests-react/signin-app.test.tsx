import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const postJson = vi.fn();

vi.mock('../src/shared/thingy-session.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/thingy-session.ts')>();
  return {
    ...actual,
    postJson: (...args: unknown[]) => postJson(...args),
    sessionActive: () => false,
    storedEmail: () => '',
    persistAuth: vi.fn()
  };
});

// Cloudflare's script never loads in happy-dom: a stand-in widget is on the
// page before the form draws (the module keeps the first one it finds, so it
// is one object whose behaviour each test sets). By default it gives a token
// as soon as it is drawn; `widget.answer = false` leaves it working.
const resetTurnstile = vi.fn();
const widget = {
  answer: true as boolean,
  token: 'turnstile-token',
  options: [] as Record<string, unknown>[]
};
window.turnstile = {
  render: (_el: HTMLElement, opts: Record<string, unknown>) => {
    widget.options.push(opts);
    if (widget.answer) (opts.callback as (token: string) => void)(widget.token);
    return 'widget-1';
  },
  reset: (id: string) => resetTurnstile(id),
  remove: () => {}
} as unknown as ThingyTurnstileApi;

/** Drive the drawn widget's callbacks, as Cloudflare would. */
async function cloudflare(name: string, ...args: unknown[]) {
  await vi.waitFor(() => expect(widget.options.length).toBeGreaterThan(0));
  const opts = widget.options[widget.options.length - 1];
  act(() => {
    (opts[name] as (...a: unknown[]) => unknown)(...args);
  });
}

const { SignInApp } = await import('../src/react/SignInApp.tsx');
const session = await import('../src/shared/thingy-session.ts');
const { CHECKING, STILL, STUCK } = await import('../src/shared/turnstile.ts');

beforeEach(() => {
  vi.mocked(session.persistAuth).mockClear();
  postJson.mockReset();
  resetTurnstile.mockReset();
  widget.answer = true;
  widget.token = 'turnstile-token';
  widget.options = [];
});

afterEach(cleanup);

test('rejects an invalid email locally without calling the server', async () => {
  const user = userEvent.setup();
  render(<SignInApp />);
  // 'a@b' passes native type=email validation but fails Thingy's stricter
  // regex - exercising the local check (a fully invalid string is blocked
  // by the browser before our handler runs).
  await user.type(screen.getByLabelText('Email address'), 'a@b');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByText('Enter a valid email address.');
  expect(postJson).not.toHaveBeenCalled();
});

test('magic_link_sent reveals the six-digit code entry', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'magic_link_sent' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByText(/Enter the six-digit code below/);
  const codeInput = await screen.findByLabelText('Sign-in code');
  // The Sign In button stays disabled until six digits are present.
  const signIn = screen.getByRole('button', { name: 'Sign In' });
  expect((signIn as HTMLButtonElement).disabled).toBe(true);
  await user.type(codeInput, '123456');
  expect((signIn as HTMLButtonElement).disabled).toBe(false);
});

async function signInWithCode(user: ReturnType<typeof userEvent.setup>, verified: Record<string, unknown>) {
  postJson.mockResolvedValueOnce({ status: 'magic_link_sent' }).mockResolvedValueOnce(verified);
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await user.type(await screen.findByLabelText('Sign-in code'), '123456');
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
  await vi.waitFor(() => expect(session.persistAuth).toHaveBeenCalled());
}

test('a Supporting Member’s thank-you waits for the chat, which reads it once', async () => {
  await signInWithCode(userEvent.setup(), { status: 'premium', token: 't', message: 'Thank you for giving.' });
  expect(session.takeMemberThanks()).toBe('Thank you for giving.');
  expect(session.takeMemberThanks()).toBe('');
});

test('any other sign-in holds no thank-you', async () => {
  await signInWithCode(userEvent.setup(), { status: 'active', token: 't', message: 'Something else.' });
  expect(session.takeMemberThanks()).toBe('');
});

test('not_found offers the subscribe path', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'not_found' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'new@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByRole('button', { name: 'Add Me to The Weekly Thing' });
});

test('unconfirmed offers resend confirmation', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'unconfirmed' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'pending@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByRole('button', { name: 'Resend Confirmation' });
});

test('a server error surfaces as a readable message', async () => {
  const user = userEvent.setup();
  postJson.mockRejectedValueOnce(new Error('Thingy is unavailable.'));
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByText('Thingy is unavailable.');
});

test('the email request carries the Turnstile token', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'not_found' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'Reader@Example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByRole('button', { name: 'Add Me to The Weekly Thing' });
  expect(postJson.mock.calls[0][1]).toMatchObject({ action: 'check', turnstile_token: 'turnstile-token' });
});

test('the widget is drawn with the form, always shown', async () => {
  render(<SignInApp />);
  await vi.waitFor(() => expect(widget.options).toHaveLength(1));
  expect(widget.options[0]).toMatchObject({ action: 'thingy-signin', appearance: 'always', size: 'flexible' });
});

test('a magic-link landing draws no widget', async () => {
  postJson.mockResolvedValueOnce({ token: 't', status: 'active', email: 'reader@example.com' });
  render(<SignInApp initialLoginToken="login-1" />);
  await vi.waitFor(() => expect(session.persistAuth).toHaveBeenCalled());
  expect(widget.options).toHaveLength(0);
});

test('the button is held, checking, until the widget gives a token; then one press sends', async () => {
  const user = userEvent.setup();
  widget.answer = false;
  // The answer waits until both clicks are in.
  let answer: (value: unknown) => void = () => {};
  postJson.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  render(<SignInApp />);
  const button = screen.getByRole('button', { name: 'Email Me a Code' }) as HTMLButtonElement;
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  expect(button.disabled).toBe(true);
  expect(screen.getByText(CHECKING)).toBeTruthy();
  await user.click(button);
  await user.keyboard('{Enter}');
  expect(postJson).not.toHaveBeenCalled();
  await cloudflare('callback', 'fresh-token');
  expect(button.disabled).toBe(false);
  expect(screen.queryByText(CHECKING)).toBeNull();
  await user.dblClick(button);
  act(() => answer({ status: 'magic_link_sent' }));
  await screen.findByText(/Enter the six-digit code below/);
  expect(postJson).toHaveBeenCalledTimes(1);
  expect(postJson.mock.calls[0][1]).toMatchObject({ action: 'check', turnstile_token: 'fresh-token' });
});

test('observe: a check that could not finish is said, and the request still goes, with no token field', async () => {
  const user = userEvent.setup();
  widget.answer = false;
  postJson.mockResolvedValueOnce({ status: 'magic_link_sent' });
  render(<SignInApp />);
  await cloudflare('error-callback', '110200');
  const note = screen.getByText(STUCK + STILL);
  expect(note.closest('[data-turnstile-note]')?.getAttribute('data-turnstile-note')).toBe('wait');
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByText(/Enter the six-digit code below/);
  expect(postJson.mock.calls[0][1]).not.toHaveProperty('turnstile_token');
});

test('enforce: a check that could not finish is an error and the button stays held', async () => {
  const user = userEvent.setup();
  widget.answer = false;
  render(<SignInApp turnstileMode="enforce" />);
  await cloudflare('error-callback', '110200');
  const note = screen.getByText(STUCK);
  expect(note.closest('[data-turnstile-note]')?.getAttribute('data-turnstile-note')).toBe('stop');
  expect(screen.queryByText(STUCK + STILL)).toBeNull();
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  const button = screen.getByRole('button', { name: 'Email Me a Code' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await user.keyboard('{Enter}');
  expect(postJson).not.toHaveBeenCalled();
  await cloudflare('callback', 'late-token');
  expect(button.disabled).toBe(false);
});

test('a request that fails after its token went renews the widget and holds the button', async () => {
  const user = userEvent.setup();
  postJson.mockRejectedValueOnce(new Error('Thingy is unavailable.'));
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  const button = screen.getByRole('button', { name: 'Email Me a Code' }) as HTMLButtonElement;
  await user.click(button);
  await screen.findByText('Thingy is unavailable.');
  expect(resetTurnstile).toHaveBeenCalledWith('widget-1');
  expect(button.disabled).toBe(true);
  await cloudflare('callback', 'second-token');
  expect(button.disabled).toBe(false);
});

test('subscribe after check reuses the token for the same address', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'not_found' }).mockResolvedValueOnce({ status: 'subscribed' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'new@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await user.click(await screen.findByRole('button', { name: 'Add Me to The Weekly Thing' }));
  await screen.findByText(/confirm your subscription/);
  expect(postJson.mock.calls[1][1]).toMatchObject({ action: 'subscribe', turnstile_token: 'turnstile-token' });
  expect(resetTurnstile).not.toHaveBeenCalled();
});

test('a different address after a check holds the buttons until a new token', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'not_found' });
  render(<SignInApp />);
  const input = screen.getByLabelText('Email address');
  await user.type(input, 'new@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  const subscribe = (await screen.findByRole('button', { name: 'Add Me to The Weekly Thing' })) as HTMLButtonElement;
  await user.type(input, 'x');
  expect(resetTurnstile).toHaveBeenCalledTimes(1);
  expect(subscribe.disabled).toBe(true);
  await cloudflare('callback', 'other-token');
  expect(subscribe.disabled).toBe(false);
});

const NOT_A_BOT =
  'We couldn’t confirm you’re not a bot. Reload the page and try again, or email jamie@thingelstad.com.';

// The Librarian's refusal as postJson throws it: data.error as the message,
// with the response's request id after it.
function turnstileRefusal(data: Record<string, unknown>) {
  const refusal = new Error(`${String(data.error || 'Request failed (403)')} Reference: req-1`);
  refusal.status = 403;
  refusal.requestId = 'req-1';
  refusal.data = { status: 'turnstile_failed', ...data };
  return refusal;
}

test('a Turnstile refusal shows the sentence, alone, and resets the widget', async () => {
  const user = userEvent.setup();
  postJson.mockRejectedValueOnce(turnstileRefusal({ error: NOT_A_BOT }));
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  const text = await screen.findByText(NOT_A_BOT);
  expect(text.closest('[data-kind]')?.getAttribute('data-kind')).toBe('error');
  expect(screen.queryByText(/Reference:/)).toBeNull();
  expect(resetTurnstile).toHaveBeenCalledTimes(1);
});

test('a Turnstile refusal without words still shows the sentence', async () => {
  const user = userEvent.setup();
  postJson.mockRejectedValueOnce(turnstileRefusal({}));
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByText(NOT_A_BOT);
});

test('a firewalled address is told it is under review, as a notice', async () => {
  const user = userEvent.setup();
  const review = new Error('This email address was flagged as suspicious and has been recorded for review.');
  review.status = 403;
  review.data = { status: 'inactive', under_review: true };
  postJson.mockRejectedValueOnce(review);
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'flagged@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  const text = await screen.findByText(/recorded for review/);
  expect(text.closest('[data-kind]')?.getAttribute('data-kind')).toBe('notice');
});

test('needs_jamie from subscribe shows the Librarian’s words', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'not_found' });
  postJson.mockResolvedValueOnce({ status: 'needs_jamie', error: 'Recorded for review; not subscribed yet.' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'flagged@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await user.click(await screen.findByRole('button', { name: 'Add Me to The Weekly Thing' }));
  await screen.findByText('Recorded for review; not subscribed yet.');
});
