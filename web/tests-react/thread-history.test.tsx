import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

const postSessionJson = vi.fn();
vi.mock('../src/shared/thingy-session.ts', () => ({
  postSessionJson,
  requireSession: vi.fn(),
  clearAuth: vi.fn(),
  signInUrl: () => '/signin/'
}));
const { ThreadHost } = await import('../src/react/components/Thread.tsx');
const { TipProvider } = await import('../src/react/components/Tip.tsx');

function open() {
  render(
    <TipProvider>
      <ThreadHost binding={{ conversationId: 'c1', guest: false }} guest={false} welcome="" suggestions={[]} />
    </TipProvider>
  );
}

test('a chat that will not load says so, takes no question, and can be tried again', async () => {
  postSessionJson.mockRejectedValueOnce(new Error('down'));
  open();
  expect(await screen.findByText(/Could not load this chat/)).toBeTruthy();
  expect(screen.queryByLabelText('Ask Thingy')).toBeNull();
  postSessionJson.mockResolvedValueOnce({
    messages: [
      { role: 'user', content: 'What is WT1?', request_id: 'r1' },
      { role: 'assistant', content: 'The first issue.', request_id: 'r1' }
    ]
  });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('What is WT1?')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText(/Could not load this chat/)).toBeNull());
});

test('a chat that is gone offers no doomed retry', async () => {
  postSessionJson.mockRejectedValueOnce(Object.assign(new Error('Conversation not found.'), { status: 404 }));
  open();
  expect(await screen.findByText(/could not be found/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});
