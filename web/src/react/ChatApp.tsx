// The chat app shell: rail, mobile chatbar, guest banner, thread host,
// dialogs, keyboard shortcuts, and conversation actions. Message-level UI
// lives in components/; the wire protocol lives in thingy-runtime.ts.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { confirmDialog, promptDialog } from '../shared/stores/dialog-store.ts';
import { runningStandalone, trackEvent } from '../shared/thingy-analytics.ts';
import { errorMessage } from '../shared/thingy-errors.ts';
import { withRef } from '../shared/thingy-refs.ts';
import * as session from '../shared/thingy-session.ts';
import { isAuthError } from '../shared/thingy-url.ts';
import { type ThingyThreadBinding } from './thingy-runtime.ts';
import { useAgentWelcome } from './hooks/useAgentWelcome.ts';
import { Icon } from './components/Icon.tsx';
import { Rail, type ConversationSummary } from './components/Rail.tsx';
import { ThreadHost } from './components/Thread.tsx';
import { DialogHost } from './components/DialogHost.tsx';
import { Tip, TipProvider } from './components/Tip.tsx';
import { HeaderTitle } from './components/HeaderTitle.tsx';
import { ThingyFace } from './components/ThingyFace.tsx';
import { HistoryDialog, type HistoryMatch } from './components/HistoryDialog.tsx';

export interface ChatInitial {
  prompt: string;
  from: { href: string; name: string } | null;
  // Deep link (?conversation=<id>): open this conversation on load -
  // used by the share page's "open the original / open in Thingy".
  conversationId?: string;
  // Seeded prompts auto-send only for visits from the network's own
  // properties; otherwise they prefill (audit W3).
  promptAutoSend?: boolean;
}

export function ChatApp({ initial }: { initial: ChatInitial }) {
  const [signedIn] = useState(() => session.sessionActive());
  const guest = !signedIn;
  const [activeId, setActiveId] = useState(() => String(initial.conversationId || ''));
  // The thread's mount identity. Only explicit navigation (rail click, New
  // chat) may change it: when the FIRST answer of a new thread brings its
  // conversation id, remounting on that id would wipe the exchange on screen,
  // so onConversationId updates activeId (rail highlight, URL) only. A chat
  // created in this visit therefore has an activeId and no mountedId.
  const [mountedId, setMountedId] = useState(() => String(initial.conversationId || ''));
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const [threadEpoch, setThreadEpoch] = useState(0);
  // A Supporting Member's thank-you from signing in, under the greeting of the
  // next empty chat and no other. A link to a conversation or a seeded prompt
  // arrives with something else to do, so the thanks waits for the new chat
  // they open after it. Tied to its thread, so it never comes back with a later one.
  const [memberThanks, setMemberThanks] = useState(() => ({
    epoch: 0,
    text: signedIn && !initial.conversationId && !initial.prompt ? session.takeMemberThanks() : ''
  }));
  useEffect(() => {
    if (threadEpoch > 0) setMemberThanks({ epoch: threadEpoch, text: session.takeMemberThanks() });
  }, [threadEpoch]);
  const [guestRemaining, setGuestRemaining] = useState<number | null>(null);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Titles learned from history/search selection, so the header can name
  // conversations that sit beyond the rail's loaded window.
  const [knownTitle, setKnownTitle] = useState<{ id: string; title: string } | null>(null);
  const bindingRef = useRef<ThingyThreadBinding | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);

  // Server state via TanStack Query (2026-09-03): the conversation list
  // is a cached query, mutations update it optimistically, and everything
  // that used to call refreshConversations() invalidates instead.
  const queryClient = useQueryClient();
  type ConversationPage = { conversations: ConversationSummary[]; total: number };
  const conversationQuery = useQuery({
    queryKey: ['conversations'],
    enabled: !guest,
    // A dead session does not revive on retry; fail fast so the reader
    // reaches sign-in without a second probe and its backoff.
    retry: (failureCount, error) => !isAuthError(error) && failureCount < 1,
    queryFn: async (): Promise<ConversationPage> => {
      const data = await session.postSessionJson('/conversations', { action: 'list' });
      const list = Array.isArray(data.conversations) ? data.conversations : [];
      return {
        conversations: list.map((entry) => ({
          id: String(entry.conversation_id || entry.id || ''),
          title: String(entry.title || 'Untitled chat'),
          shared_at: String(entry.shared_at || ''),
          updated_at: String(entry.updated_at || '')
        })),
        total: Number((data as { total?: number }).total || list.length)
      };
    }
  });
  // The page mounts signed-in from the local hint, but the server session
  // can be gone (the 30-day cookie lapsed between visits, or it was
  // revoked). Rendering on regardless left a half-signed-in shell: the
  // rail said "sign in again" while the account menu still named the
  // reader. Same handling as a 401 on send: forget the local session and
  // sign in again, returning to this URL. The stored email is kept, so
  // the sign-in form comes prefilled.
  useEffect(() => {
    if (guest || !isAuthError(conversationQuery.error)) return;
    session.clearAuth();
    window.location.replace(session.signInUrl());
  }, [guest, conversationQuery.error]);
  const conversationData = conversationQuery.data;
  const conversations = conversationData?.conversations ?? [];
  const conversationTotal = conversationData?.total ?? 0;
  const invalidateConversations = () => {
    void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    void queryClient.invalidateQueries({ queryKey: ['conversations-all'] });
    void queryClient.removeQueries({ queryKey: ['conversation-search'] });
  };

  const conversationKey = mountedId || `new-${threadEpoch}`;
  const binding = useMemo<ThingyThreadBinding>(() => {
    const next: ThingyThreadBinding = {
      conversationId: mountedId,
      guest,
      onConversationId: (id) => {
        // A binding without a conversationId is a fresh thread, so the
        // server assigning one means a conversation was just created.
        if (!mountedId && id) trackEvent('librarian.conversation_create');
        setActiveId(id);
        invalidateConversations();
      },
      onGuestRemaining: setGuestRemaining,
      onConversationTitle: (id, title) => setKnownTitle({ id, title }),
      onTurnRecorded: () => invalidateConversations()
    };
    bindingRef.current = next;
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationKey, guest]);

  useEffect(() => {
    // Event name predates the chat2->chat rename; kept for Tinylytics
    // continuity.
    // .standalone marks visits from the installed app (PWA) - the only
    // signal that add-to-home-screen is actually being used.
    trackEvent('librarian.chat2_visit', `${guest ? 'guest' : 'reader'}${runningStandalone() ? '.standalone' : ''}`);
    // Boot effect: runs once per page load by design.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sayFailed(title: string, error: unknown, fallback: string) {
    void confirmDialog({
      title,
      body: errorMessage(error, fallback),
      confirmLabel: 'OK',
      hideCancel: true,
      face: 'oops'
    });
  }

  const renameMutation = useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) => {
      // The rail cache only holds the recent window; the header falls
      // back to knownTitle for deep-history conversations.
      setKnownTitle({ id, title });
      return session.postSessionJson('/conversations', { action: 'rename', conversation_id: id, title });
    },
    onMutate: async ({ id, title }) => {
      await queryClient.cancelQueries({ queryKey: ['conversations'] });
      const previous = queryClient.getQueryData<ConversationPage>(['conversations']);
      queryClient.setQueryData<ConversationPage>(
        ['conversations'],
        (old) =>
          old && {
            ...old,
            conversations: old.conversations.map((entry) => (entry.id === id ? { ...entry, title } : entry))
          }
      );
      return { previous, previousTitle: knownTitle?.id === id ? knownTitle : null };
    },
    onError: (error, { id }, context) => {
      if (context?.previous) queryClient.setQueryData(['conversations'], context.previous);
      setKnownTitle((known) => (known?.id === id ? context?.previousTitle || null : known));
      sayFailed('Renaming failed', error, 'Thingy could not rename the conversation. Please try again.');
    },
    onSettled: invalidateConversations
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) =>
      session.postSessionJson('/conversations', { action: 'delete', conversation_id: id }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['conversations'] });
      const previous = queryClient.getQueryData<ConversationPage>(['conversations']);
      queryClient.setQueryData<ConversationPage>(
        ['conversations'],
        (old) =>
          old && {
            ...old,
            conversations: old.conversations.filter((entry) => entry.id !== id),
            total: Math.max(0, old.total - 1)
          }
      );
      return { previous };
    },
    onError: (error, _id, context) => {
      if (context?.previous) queryClient.setQueryData(['conversations'], context.previous);
      sayFailed('Deleting failed', error, 'Thingy could not delete the conversation. It is still in your list.');
    },
    onSettled: invalidateConversations
  });

  function newConversation() {
    setActiveId('');
    setMountedId('');
    setThreadEpoch((n) => n + 1);
    setMobileRailOpen(false);
  }

  function selectConversation(id: string, title?: string) {
    setMobileRailOpen(false);
    if (title) setKnownTitle({ id, title });
    // The chat already on screen: mounting it again would cut off an answer
    // that is still being written.
    if (id === activeId) return;
    setActiveId(id);
    setMountedId(id);
  }

  const headerTitle =
    conversations.find((entry) => entry.id === activeId)?.title ||
    (knownTitle?.id === activeId ? knownTitle.title : '') ||
    'New chat';

  // Permalinks: the URL always names the open conversation
  // (/chat/?conversation=<id>), so reload and copy-link both work, and
  // back/forward walk the conversations you visited. Guests have no
  // server-side conversations to link to. An inbound ?ref= (the cross-site
  // origin tag, e.g. ref=weekly-issue) stays: the first sync keeps it
  // (Tinylytics loads in parallel and must still see it), a URL that differs
  // from the wanted one only by it is left alone (so Back to it does not
  // push a new entry), and later pushes drop it.
  const urlSyncedRef = useRef(false);
  useEffect(() => {
    if (guest) return;
    const wanted = activeId ? `/chat/?conversation=${encodeURIComponent(activeId)}` : '/chat/';
    const inboundRef = new URLSearchParams(window.location.search).get('ref');
    const wantedWithRef = inboundRef
      ? `${wanted}${wanted.includes('?') ? '&' : '?'}ref=${encodeURIComponent(inboundRef)}`
      : wanted;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== wanted && current !== wantedWithRef) {
      // Preserve TanStack Router's own history state; the first sync is a
      // URL normalization and must replace, not push (a pushed entry
      // makes the first Back press look dead).
      const state = { ...window.history.state, thingyConversation: activeId };
      if (urlSyncedRef.current) window.history.pushState(state, '', wanted);
      else window.history.replaceState(state, '', wantedWithRef);
    }
    urlSyncedRef.current = true;
  }, [activeId, guest]);

  useEffect(() => {
    document.title = activeId && headerTitle !== 'New chat' ? `${headerTitle} — Thingy` : 'Chat — Thingy';
  }, [activeId, headerTitle]);

  useEffect(() => {
    if (guest) return undefined;
    function onPopState() {
      const id = new URLSearchParams(window.location.search).get('conversation') || '';
      // Already on that chat, or on the new-chat thread: no remount, keep
      // drafts. Compared with the open chat and not the mounted one, which
      // is empty for a chat created in this visit.
      if (id === activeIdRef.current) return;
      setActiveId(id);
      setMountedId(id);
      if (!id) setThreadEpoch((n) => n + 1);
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // Bound once; setters are stable.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function deleteConversation(id: string) {
    const ok = await confirmDialog({
      title: 'Delete this conversation?',
      body: 'The conversation and its saved history are removed for good.',
      confirmLabel: 'Delete',
      danger: true,
      // A warning, not a failure: the oops face is only for something that
      // went wrong on Thingy's side (persona, 2026-11-03).
      icon: 'trash',
      iconDanger: true
    });
    if (!ok) return;
    if (id === activeId) newConversation();
    deleteMutation.mutate(id);
  }

  async function renameConversation(id: string, current: string) {
    const title = (
      await promptDialog({
        title: 'Rename conversation',
        icon: 'pencil',
        label: 'Conversation title',
        initialValue: current,
        maxLength: 120,
        confirmLabel: 'Rename'
      })
    )?.trim();
    if (!title || title === current) return;
    renameMutation.mutate({ id, title });
  }

  async function shareConversation(id: string, shared: boolean) {
    const confirmed = await confirmDialog(
      shared
        ? {
            title: 'This conversation is shared',
            body: 'Anyone with the link can read it. Refreshing keeps the same link and picks up the latest messages; stopping makes the link dead immediately.',
            confirmLabel: 'Refresh & copy link',
            altLabel: 'Stop sharing',
            icon: 'link'
          }
        : {
            title: 'Share this conversation?',
            body: 'Anyone with the link can read the entire conversation, including your questions. You can stop sharing at any time.',
            confirmLabel: 'Share',
            icon: 'share'
          }
    );
    if (!confirmed) return;
    if (confirmed === 'alt') {
      try {
        await session.postSessionJson('/conversations', { action: 'unshare', conversation_id: id });
      } catch (error) {
        await confirmDialog({
          title: 'Could not stop sharing',
          body: errorMessage(error, 'Thingy could not revoke the link. Please try again.'),
          confirmLabel: 'OK',
          hideCancel: true,
          face: 'oops'
        });
        return;
      }
      trackEvent('librarian.share_link_revoke');
      invalidateConversations();
      await confirmDialog({
        title: 'Sharing stopped',
        body: 'The link is dead. Anyone who opens it now sees "closed up."',
        confirmLabel: 'Done',
        hideCancel: true,
        face: 'idle'
      });
      return;
    }
    let url = '';
    try {
      const data = await session.postSessionJson('/conversations', { action: 'share', conversation_id: id });
      url = String((data.share as { url?: string } | undefined)?.url || '');
      if (!url) throw new Error('The share response carried no link.');
    } catch (error) {
      await confirmDialog({
        title: 'Sharing failed',
        body: errorMessage(error, 'Thingy could not create the share link. Please try again.'),
        confirmLabel: 'OK',
        hideCancel: true,
        face: 'oops'
      });
      return;
    }
    let copied = true;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      copied = false;
    }
    trackEvent('librarian.share_link_create');
    invalidateConversations();
    // Always confirm with the URL in hand - a silent clipboard write reads
    // as "nothing happened".
    await promptDialog({
      title: copied ? 'Share link copied' : 'Copy this share link',
      body: copied
        ? 'The link is in your clipboard. Anyone with it can read this conversation and ask their own follow-ups.'
        : 'Copy the link below - anyone with it can read this conversation and ask their own follow-ups.',
      initialValue: url,
      label: 'Share link',
      readOnly: true,
      confirmLabel: 'Done',
      hideCancel: true,
      // The found-it face means Thingy found something real; a copied
      // link is not a find.
      icon: 'link'
    });
  }

  async function searchConversations(query: string): Promise<HistoryMatch[]> {
    const data = await session.postSessionJson('/conversations', { action: 'search', query });
    const matches = (
      data as { matches?: Array<{ conversation_id?: string; snippet?: string; title?: string; updated_at?: string }> }
    ).matches;
    return (Array.isArray(matches) ? matches : []).map((match) => ({
      conversation_id: String(match.conversation_id || ''),
      snippet: String(match.snippet || ''),
      title: String(match.title || ''),
      updated_at: String(match.updated_at || '')
    }));
  }

  async function listConversationPage(offset: number) {
    const data = await session.postSessionJson('/conversations', { action: 'list', offset, limit: 50 });
    const list = Array.isArray(data.conversations) ? data.conversations : [];
    return {
      conversations: list.map((entry) => ({
        id: String(entry.conversation_id || entry.id || ''),
        title: String(entry.title || 'Untitled chat'),
        shared_at: String(entry.shared_at || ''),
        updated_at: String(entry.updated_at || '')
      })),
      total: Number((data as { total?: number }).total || list.length)
    };
  }

  const {
    text: welcome,
    subtext: welcomeSubtext,
    suggestions,
    suggestionsPending
  } = useAgentWelcome(guest, Boolean(initial.prompt));
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('thingyRailCollapsed') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('thingyRailCollapsed', railCollapsed ? '1' : '0');
    } catch {
      /* private browsing */
    }
  }, [railCollapsed]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // Claude's conventions: Cmd+K = search/filter, Cmd+Shift+O = new chat.
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        newConversation();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setMobileRailOpen(true);
        setRailCollapsed(false);
        window.setTimeout(() => filterInputRef.current?.focus(), 60);
      }
    }
    function onStorage(event: StorageEvent) {
      if (event.key !== null && event.key !== session.signedInHintKey) return;
      const nowSignedIn = session.sessionActive();
      // Signed out (or in) from another tab: reload into the right mode.
      if (nowSignedIn !== signedIn) window.location.reload();
    }
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('storage', onStorage);
    };
    // Bound once; newConversation identity is stable enough for a shortcut.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <TipProvider>
      <main className="flex h-dvh overflow-hidden bg-bg font-sans text-ink">
        <h1 className="sr-only">Thingy chat</h1>
        <div
          className={`thingy-app-shell flex min-w-0 flex-1${guest ? ' is-guest' : ''}${mobileRailOpen ? ' is-mobile-rail-open' : ''}`}
          id="thingy-app-shell"
        >
          {guest ? null : (
            <>
              <div
                className={`z-40 shrink-0 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:transition-transform max-md:duration-200 ${
                  mobileRailOpen ? 'max-md:visible max-md:translate-x-0' : 'max-md:invisible max-md:-translate-x-full'
                } ${railCollapsed ? 'md:hidden' : 'md:block'}`}
              >
                <Rail
                  collapsed={false}
                  onToggleCollapsed={() => {
                    setMobileRailOpen(false);
                    setRailCollapsed(true);
                  }}
                  conversations={conversations}
                  loading={conversationQuery.isPending}
                  error={conversationQuery.error}
                  onRetry={() => void conversationQuery.refetch()}
                  activeId={activeId}
                  onSelect={selectConversation}
                  onNew={newConversation}
                  onShare={(id, shared) => void shareConversation(id, shared)}
                  onRename={(id, current) => void renameConversation(id, current)}
                  onDelete={(id) => void deleteConversation(id)}
                  filterInputRef={filterInputRef}
                  onSearch={searchConversations}
                  total={conversationTotal}
                  onOpenHistory={() => setHistoryOpen(true)}
                />
              </div>
              <div
                className={`rail-scrim thingy-scrim fixed inset-0 z-30 md:hidden ${mobileRailOpen ? '' : 'hidden'}`}
                aria-hidden="true"
                onClick={() => setMobileRailOpen(false)}
              />
            </>
          )}
          <section className="thingy-conversation flex min-w-0 flex-1 flex-col">
            <div
              className={`mobile-chatbar flex h-[60px] shrink-0 items-center gap-1 pr-2 pl-1 md:h-16 md:gap-2 md:px-6 ${
                activeId ? 'border-b-2 border-hairline' : ''
              }`}
            >
              {guest ? null : (
                <button
                  type="button"
                  className="mobile-chatbar-circle grid size-11 place-items-center rounded-xl text-ink transition-colors hover:bg-toy [&_svg]:size-[22px] md:hidden"
                  aria-label={mobileRailOpen ? 'Hide conversations' : 'Show conversations'}
                  aria-expanded={mobileRailOpen}
                  onClick={() => setMobileRailOpen(!mobileRailOpen)}
                >
                  <Icon name="panel-left" />
                </button>
              )}
              {!guest && railCollapsed ? (
                <Tip label="Expand sidebar">
                  <button
                    type="button"
                    className="hidden size-11 place-items-center rounded-xl text-ink transition-colors hover:bg-toy md:-ml-3 md:grid [&_svg]:size-[22px]"
                    aria-label="Expand sidebar"
                    onClick={() => setRailCollapsed(false)}
                  >
                    <Icon name="panel-left" />
                  </button>
                </Tip>
              ) : null}
              {guest ? (
                <div className="mobile-chatbar-title flex min-w-0 flex-1 items-center gap-2.5 pl-2 md:pl-0">
                  <ThingyFace size={36} />
                  <span className="thingy-display text-[23px] leading-none">Thingy</span>
                </div>
              ) : (
                <HeaderTitle
                  // Its own per chat: a title half edited here must not
                  // rename the chat opened next.
                  key={activeId}
                  title={headerTitle}
                  canRename={Boolean(activeId)}
                  onRename={async (title) => {
                    renameMutation.mutate({ id: activeId, title });
                  }}
                />
              )}
              <div className="mobile-chatbar-actions ml-auto flex items-center gap-1">
                {activeId ? (
                  <Tip label="Share conversation">
                    <button
                      type="button"
                      className="mobile-chatbar-action inline-flex size-11 items-center justify-center gap-2 rounded-xl text-ink transition-colors hover:bg-toy md:w-auto md:rounded-full md:border-2 md:border-edge md:bg-paper md:px-4 md:text-[16px] md:font-bold [&_svg]:size-5 md:[&_svg]:size-4"
                      aria-label="Share conversation"
                      onClick={() => {
                        const entry = conversations.find((item) => item.id === activeId);
                        void shareConversation(activeId, Boolean(entry?.shared_at));
                      }}
                    >
                      <Icon name="share" />
                      <span className="hidden md:inline">Share</span>
                    </button>
                  </Tip>
                ) : null}
                {guest ? (
                  <a
                    className="thingy-btn thingy-btn-compact min-h-11 px-4 text-[16px] shadow-[0_3px_0_var(--thingy-edge)]"
                    href={session.signInUrl('/chat/')}
                    data-tinylytics-event="librarian.guest_signin_click"
                  >
                    Sign in
                  </a>
                ) : null}
                <Tip label="New chat">
                  <button
                    type="button"
                    className="mobile-chatbar-action grid size-11 place-items-center rounded-xl text-ink transition-colors hover:bg-toy [&_svg]:size-5"
                    aria-label="New chat"
                    onClick={newConversation}
                  >
                    <Icon name="square-pen" />
                  </button>
                </Tip>
              </div>
            </div>
            {initial.from ? (
              <a
                className="return-chip mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[14px] font-semibold text-ink hover:border-accent [&_svg]:size-3.5"
                href={withRef(initial.from.href, 'thingy-return')}
                data-tinylytics-event="network.return"
              >
                <Icon name="arrow-left" />
                <span>
                  Return to <strong>{initial.from.name}</strong>
                </span>
              </a>
            ) : null}
            {guest ? (
              <aside
                className="thingy-guest-banner mx-3.5 mt-1 flex overflow-hidden rounded-[14px] border-2 border-edge bg-paper text-ink md:mx-auto md:mt-3 md:w-[min(760px,calc(100%-3rem))] md:rounded-2xl md:shadow-[4px_4px_0_var(--thingy-edge)]"
                aria-label="Guest preview"
              >
                <span
                  className="thingy-polka w-[18px] shrink-0 border-r-2 border-dashed border-edge"
                  aria-hidden="true"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 px-3.5 py-2.5 text-[16px] leading-snug md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-x-4 md:px-4 md:text-[17px]">
                  <span>
                    {guestRemaining === 0 ? (
                      "You've used today's guest questions."
                    ) : typeof guestRemaining === 'number' ? (
                      <>
                        <strong>Guest preview</strong> — {guestRemaining} question{guestRemaining === 1 ? '' : 's'} left
                        today.
                      </>
                    ) : (
                      <>
                        <strong>Guest preview</strong> — ask a few questions, no account needed.
                      </>
                    )}
                  </span>
                  <a
                    className="inline-flex min-h-11 items-center font-extrabold text-clay underline underline-offset-2 hover:text-clay-hover md:min-h-0"
                    href={session.signInUrl('/chat/')}
                    data-tinylytics-event="librarian.guest_signin_click"
                  >
                    Sign in free for more
                  </a>
                </span>
              </aside>
            ) : null}
            <ThreadHost
              key={conversationKey}
              binding={binding}
              guest={guest}
              welcome={mountedId ? '' : welcome}
              welcomeSubtext={
                mountedId ? '' : (memberThanks.epoch === threadEpoch && memberThanks.text) || welcomeSubtext
              }
              suggestions={mountedId ? [] : suggestions}
              suggestionsPending={mountedId ? false : suggestionsPending}
              initialPrompt={activeId || threadEpoch > 0 ? undefined : initial.prompt}
              initialPromptAutoSend={initial.promptAutoSend}
              composerLocked={guest && guestRemaining === 0}
              draftKey={guest ? 'guest' : activeId || 'new'}
            />
          </section>
        </div>
        <HistoryDialog
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          onSelect={(id, title) => selectConversation(id, title)}
          onShare={(id, shared) => void shareConversation(id, shared)}
          onRename={(id, current) => void renameConversation(id, current)}
          onDelete={(id) => void deleteConversation(id)}
          listPage={listConversationPage}
          search={searchConversations}
        />
        <DialogHost />
      </main>
    </TipProvider>
  );
}
