// The whole chat page against a fetch that plays the Librarian: what a person
// keeps when an answer is stopped, fails, or is left half way, and what must
// not pass from one chat to the next.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatApp } from '../src/react/ChatApp.tsx';

interface Turn {
  body: { conversation_id?: string; parent_request_id?: string };
  aborted: boolean;
  send: (event: string, data: Record<string, unknown>) => void;
  end: () => void;
}
let turns: Turn[] = [];
let kept: Array<{ conversation_id: string; id: string; title: string }> = [];
let answersAtAll = true;
let refused = '';
let renamed: Array<{ conversation_id: string; title: string }> = [];
let feedback: Array<Record<string, unknown>> = [];

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

function streamTurn(body: Turn['body'], signal: AbortSignal) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const turn: Turn = {
    body,
    aborted: false,
    send: (event, data) =>
      controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    end: () => controller.close()
  };
  signal.addEventListener('abort', () => {
    turn.aborted = true;
    controller.error(new DOMException('Aborted', 'AbortError'));
  });
  turns.push(turn);
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

beforeEach(() => {
  turns = [];
  kept = [];
  answersAtAll = true;
  refused = '';
  renamed = [];
  feedback = [];
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.localStorage.setItem('thingySignedIn', '1');
  window.history.replaceState({}, '', '/chat/');
  window.ThingyConfig = { ...window.ThingyConfig, librarianApiUrl: '/api', librarianStreamUrl: '/api' };
  const librarian = vi.fn(async (url: unknown, init: RequestInit = {}) => {
    const path = String(url);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path.endsWith('/auth')) return json({ status: 'refreshed', authenticated: true, entitlements: [], modes: [] });
    if (path.endsWith('/conversations') && body.action === 'list') {
      return json({ conversations: kept, total: kept.length, entitlements: [], modes: [] });
    }
    if (path.endsWith('/conversations') && refused && body.action === refused) return json({}, 500);
    if (path.endsWith('/conversations') && body.action === 'rename') {
      renamed.push(body);
      return json({ ok: true });
    }
    if (path.endsWith('/feedback')) {
      feedback.push(body);
      return json({ ok: true });
    }
    if (path.endsWith('/chat')) {
      if (answersAtAll) return streamTurn(body, init.signal as AbortSignal);
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }
    return json({ error: 'not in this test' }, 500);
  });
  vi.stubGlobal('fetch', librarian);
  window.fetch = librarian as never;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openChat() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatApp initial={{ prompt: '', from: null }} />
    </QueryClientProvider>
  );
}
const composer = () => screen.findByLabelText<HTMLTextAreaElement>('Ask Thingy', { selector: 'textarea' });
const thread = () => document.querySelector('.librarian-messages')?.textContent || '';

async function send(question: string) {
  fireEvent.change(await composer(), { target: { value: question } });
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Ask Thingy' });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByRole('button', { name: 'Stop answering' });
}
async function ask(question: string) {
  const before = turns.length;
  await send(question);
  await waitFor(() => expect(turns).toHaveLength(before + 1));
  return turns[before];
}
const stopped = () => waitFor(() => expect(screen.queryByRole('button', { name: 'Stop answering' })).toBeNull());

async function answer(turn: Turn, conversation: string, request: string, text: string) {
  await act(async () => {
    kept = [{ conversation_id: conversation, id: conversation, title: `Title ${conversation}` }];
    turn.send('meta', { request_id: request, conversation_id: conversation, mode: 'thingy' });
    turn.send('answer_delta', { delta: text });
    turn.send('citations', { citations: [] });
    turn.send('done', { request_id: request, conversation_id: conversation, mode: 'thingy' });
    turn.end();
  });
  await screen.findByText(text);
  await stopped();
}

test('the question after a stopped answer still follows the chat', async () => {
  openChat();
  await answer(await ask('first'), 'c1', 'r1', 'First answer.');
  const second = await ask('second');
  expect(second.body.parent_request_id).toBe('r1');
  await act(async () => {
    second.send('meta', { request_id: 'r2', conversation_id: 'c1', mode: 'thingy' });
    second.send('answer_delta', { delta: 'Half of' });
  });
  await screen.findByText('Half of');
  fireEvent.click(screen.getByRole('button', { name: 'Stop answering' }));
  await stopped();
  expect((await ask('third')).body.parent_request_id).toBe('r1');
});

test('Back from the first answer of a new chat opens an empty one', async () => {
  openChat();
  await answer(await ask('first'), 'c1', 'r1', 'First answer.');
  await waitFor(() => expect(window.location.search).toBe('?conversation=c1'));
  await act(async () => {
    window.history.replaceState({}, '', '/chat/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => expect(thread()).not.toContain('First answer.'));
  expect((await ask('another')).body.conversation_id).toBeUndefined();
});

test('choosing the open chat in the rail does not cut off its answer', async () => {
  openChat();
  await answer(await ask('first'), 'c1', 'r1', 'First answer.');
  const row = await screen.findByRole('button', { name: 'Title c1', current: true });
  const second = await ask('second');
  await act(async () => second.send('answer_delta', { delta: 'Half of' }));
  await screen.findByText('Half of');
  fireEvent.click(row);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(second.aborted).toBe(false);
  expect(thread()).toContain('Half of');
});

test('a question left before its answer waits in the composer', async () => {
  openChat();
  const first = await ask('left behind');
  fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0]);
  await waitFor(async () => expect((await composer()).value).toBe('left behind'));
  expect(first.aborted).toBe(true);
});

test('a next question already typed is kept over the one that was left', async () => {
  openChat();
  await ask('left behind');
  fireEvent.change(await composer(), { target: { value: 'typed since' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0]);
  await waitFor(async () => expect((await composer()).value).toBe('typed since'));
});

test('a first question that failed leaves no address for a chat that was never kept', async () => {
  openChat();
  const first = await ask('first');
  await act(async () => {
    first.send('meta', { request_id: 'r1', conversation_id: 'c9', mode: 'thingy' });
    first.send('error', { error: 'No answer just now.', request_id: 'r1' });
    first.end();
  });
  await screen.findByText(/No answer just now/);
  expect(window.location.search).toBe('');
  await answer(await ask('again'), 'c9', 'r2', 'An answer.');
  await waitFor(() => expect(window.location.search).toBe('?conversation=c9'));
});

test('Stop before the answer begins is a stop, not a failure', async () => {
  answersAtAll = false;
  openChat();
  await send('first');
  fireEvent.click(screen.getByRole('button', { name: 'Stop answering' }));
  await stopped();
  expect(thread()).toContain('first');
  expect(thread()).not.toMatch(/lost in the stacks|Try again/);
});

test('a title half edited in one chat never renames the next', async () => {
  openChat();
  await answer(await ask('first'), 'c1', 'r1', 'First answer.');
  const header = () => document.querySelector('.mobile-chatbar-title') as HTMLElement;
  await waitFor(() => expect(header().textContent).toBe('Title c1'));
  fireEvent.click(header().querySelector('button') as HTMLElement);
  fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0]);
  await answer(await ask('second'), 'c2', 'r2', 'Second answer.');
  await waitFor(() => expect(header().textContent).toBe('Title c2'));
  expect(header().querySelector('input')).toBeNull();
  expect(renamed).toEqual([]);
});

test('a question typed as a guest is there after signing in, once', async () => {
  window.sessionStorage.setItem('thingyDraft:guest', 'typed as a guest');
  openChat();
  await waitFor(async () => expect((await composer()).value).toBe('typed as a guest'));
  expect(window.sessionStorage.getItem('thingyDraft:guest')).toBeNull();
});

test('Bad response marks the answer once it is sent, and a canceled one marks nothing', async () => {
  openChat();
  await answer(await ask('first'), 'c1', 'r1', 'First answer.');
  const thumb = () => screen.getByRole('button', { name: 'Bad response' });
  fireEvent.click(thumb());
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull());
  expect(thumb().dataset.submitted).toBeUndefined();
  expect(feedback).toEqual([]);
  fireEvent.click(thumb());
  fireEvent.input(await screen.findByLabelText('Your feedback'), { target: { value: ' Wrong year. ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
  await waitFor(() => expect(thumb().dataset.submitted).toBe('true'));
  expect(feedback).toEqual([{ request_id: 'r1', reaction: 'down', comment: 'Wrong year.' }]);
});

test('a rename that failed is said, and the header keeps the title the chat has', async () => {
  openChat();
  await answer(await ask('first'), 'c1', 'r1', 'First answer.');
  const header = () => document.querySelector('.mobile-chatbar-title') as HTMLElement;
  await waitFor(() => expect(header().textContent).toBe('Title c1'));
  refused = 'rename';
  fireEvent.click(header().querySelector('button') as HTMLElement);
  const field = header().querySelector('input') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'A better title' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  await screen.findByText('Renaming failed');
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  await waitFor(() => expect(header().textContent).toBe('Title c1'));
});
