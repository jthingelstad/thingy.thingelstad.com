import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

const tokenFor = vi.fn();
const resetTurnstile = vi.fn();

// Cloudflare's script never loads in happy-dom; stand in for the widget.
vi.mock('../src/shared/turnstile.ts', () => ({
  useTurnstile: () => ({
    slotRef: { current: null },
    turnstile: { warm: () => {}, tokenFor: (email: string) => tokenFor(email), reset: () => resetTurnstile() }
  })
}));

const { SignInApp } = await import('../src/react/SignInApp.tsx');
const session = await import('../src/shared/thingy-session.ts');

beforeEach(() => {
  vi.mocked(session.persistAuth).mockClear();
  postJson.mockReset();
  tokenFor.mockReset();
  tokenFor.mockResolvedValue('');
  resetTurnstile.mockReset();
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

test('the email request carries the Turnstile token when there is one', async () => {
  const user = userEvent.setup();
  tokenFor.mockResolvedValue('turnstile-token');
  postJson.mockResolvedValueOnce({ status: 'not_found' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'Reader@Example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByRole('button', { name: 'Add Me to The Weekly Thing' });
  expect(tokenFor).toHaveBeenCalledWith('reader@example.com');
  expect(postJson.mock.calls[0][1]).toMatchObject({ action: 'check', turnstile_token: 'turnstile-token' });
});

test('without a token the request still goes, with no token field', async () => {
  const user = userEvent.setup();
  postJson.mockResolvedValueOnce({ status: 'magic_link_sent' });
  render(<SignInApp />);
  await user.type(screen.getByLabelText('Email address'), 'reader@example.com');
  await user.click(screen.getByRole('button', { name: 'Email Me a Code' }));
  await screen.findByText(/Enter the six-digit code below/);
  expect(postJson.mock.calls[0][1]).not.toHaveProperty('turnstile_token');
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
