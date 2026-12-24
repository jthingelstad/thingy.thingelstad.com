import { expect, test, vi } from 'vitest';

const requireSession = vi.fn();
const postJsonStream = vi.fn();
const clearAuth = vi.fn();
vi.mock('../src/shared/thingy-session.ts', () => ({
  requireSession,
  authHeaders: () => ({}),
  clearAuth,
  signInUrl: () => '/signin/'
}));
const read = vi.fn();
vi.mock('../src/shared/thingy-stream.ts', () => ({ postJsonStream, read }));
const { classifyAnswerError, createThingyAdapter } = await import('../src/react/thingy-runtime.ts');

test('a rejected reader session never sends a message into the guest lane', async () => {
  requireSession.mockRejectedValueOnce(Object.assign(new Error('Sign in again'), { status: 401 }));
  const adapter = createThingyAdapter({ conversationId: '', guest: false });
  const run = adapter.run({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'My next question' }] }],
    abortSignal: new AbortController().signal
  } as never) as AsyncGenerator;
  await expect(run.next()).rejects.toMatchObject({ status: 401 });
  expect(postJsonStream).not.toHaveBeenCalled();
  expect(clearAuth).toHaveBeenCalledOnce();
});

function ask(
  text: string,
  binding: { conversationId: string; guest: boolean; shareToken?: string } = { conversationId: 'c1', guest: false }
) {
  return createThingyAdapter(binding).run({
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    abortSignal: new AbortController().signal
  } as never) as AsyncGenerator<{ content: Array<{ text: string }> }>;
}

function answersWith(events: Array<[string, Record<string, unknown>]>) {
  requireSession.mockResolvedValueOnce({});
  postJsonStream.mockResolvedValueOnce(new Response(''));
  read.mockImplementationOnce(async (_response, onEvent) => {
    for (const [name, data] of events) await onEvent(name, data);
  });
}

async function drain(run: AsyncGenerator<{ content: Array<{ text: string }> }>) {
  let text = '';
  for await (const update of run) text = update.content.at(-1)?.text || '';
  return text;
}

test('a question sent on an expired session waits as the draft after sign-in', async () => {
  window.sessionStorage.clear();
  requireSession.mockRejectedValueOnce(Object.assign(new Error('Sign in again'), { status: 401 }));
  await expect(ask('A long question').next()).rejects.toMatchObject({ status: 401 });
  expect(window.sessionStorage.getItem('thingyDraft:c1')).toBe('A long question');
});

test('a follow-up on a shared conversation waits on that page, not in a new chat', async () => {
  window.sessionStorage.clear();
  requireSession.mockRejectedValueOnce(Object.assign(new Error('Sign in again'), { status: 401 }));
  const run = ask('And then?', { conversationId: '', guest: false, shareToken: 'tok' });
  await expect(run.next()).rejects.toMatchObject({ status: 401 });
  expect(window.sessionStorage.getItem('thingyDraft:share:tok')).toBe('And then?');
  expect(window.sessionStorage.getItem('thingyDraft:new')).toBeNull();
});

test('an answer whose stream ends early is an error, not a finished answer', async () => {
  answersWith([
    ['meta', { request_id: 'r1' }],
    ['answer_delta', { delta: 'Half of an ans' }]
  ]);
  await expect(drain(ask('Why?'))).rejects.toThrow(/cut off/);
});

test('an answer with its citations is whole even when done is lost from the tail', async () => {
  answersWith([
    ['meta', { request_id: 'r1' }],
    ['answer_delta', { delta: 'All of it.' }],
    ['citations', { citations: [] }]
  ]);
  await expect(drain(ask('Why?'))).resolves.toBe('All of it.');
});

test('each failure a reader can see has its own analytics class', () => {
  const classes = [
    ['Something got garbled on the way from the archive.', 'malformed_stream'],
    ['Thingy went quiet mid-answer. Ask again - it usually clears.', 'stalled_stream'],
    ['Thingy came back without an answer.', 'empty_answer'],
    ['Thingy got lost in the stacks on that one. Try a narrower angle.', 'timeout'],
    ['Thingy took too long on that one. Try again.', 'timeout'],
    ['That answer was cut off on the way.', 'cut_off'],
    ["Thingy couldn't be reached. Check your connection and try again.", 'unreachable']
  ];
  for (const [message, name] of classes) expect(classifyAnswerError(new Error(message))).toBe(name);
});
