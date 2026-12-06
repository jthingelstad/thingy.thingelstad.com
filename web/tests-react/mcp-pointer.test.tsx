// Profile's pointer to the thingelstad.com MCP. The MCP's connections,
// request log and app setup moved to mcp.thingelstad.com on 2026-12-06,
// under its own sign-in, so Profile keeps only this short pointer.
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { McpPointer } from '../src/react/AccountPanel.tsx';

test('Profile points to the MCP at its own home, with the profile ref', () => {
  const { container } = render(<McpPointer />);
  expect(screen.getByRole('heading', { name: 'The thingelstad.com MCP' })).toBeTruthy();
  expect(screen.getByText(/its own sign-in and account/)).toBeTruthy();
  const link = screen.getByRole('link', { name: 'mcp.thingelstad.com' });
  expect(link.getAttribute('href')).toBe('https://mcp.thingelstad.com/?ref=thingy-profile');
  // No controls: nothing here reaches the Librarian's MCP actions.
  expect(container.querySelectorAll('button')).toHaveLength(0);
  expect(container.querySelectorAll('em, i')).toHaveLength(0);
});
