# Thingy Surfaces

Thingy's public surface is the web application at `thingy.thingelstad.com`
(a static client backed by the Librarian API). The same tool registry reaches
third-party AI clients through the thingelstad.com MCP at
`https://mcp.thingelstad.com/mcp`, its own project since 2026-12-06 (the
`mcp.thingelstad.com` repository): its own OAuth 2.1 sign-in and accounts,
separate from Thingy's, calling the Librarian's `tools/v1` contract. Thingy
links to it and no longer documents it: `/connect/` and `/connect/reference/`
answer with a 301 to the MCP's `/connect/` and `/tools/`, and Profile keeps a
short pointer in place of the MCP connections panel. The Librarian's own
`librarian.thingelstad.com/mcp` retired on 2026-12-06 (phase 4 of the plan,
`librarian-thing/docs/PLAN-2026-12-06-mcp-thingelstad-com.md`): it answers
with a short "moved" page and error naming the new address, and Profile's
Today's usage counts chat turns only.

His character comes from his home, [Thingy Kit](https://thingy.thingelstad.xyz/kit/)
at thingy.thingelstad.xyz: persona, model, stills and component. This site follows
`character/latest/`, so a new model arrives with no change here. A change to the
persona opens an issue there listing the words this repository and librarian-thing
keep of their own to reread.

## Surface Map

| Surface | Audience | Responsibility |
| --- | --- | --- |
| Thingy web | Readers and Jamie | Sign-in, chat, conversations, account, feedback, and the About content page |
| thingelstad.com MCP | Claude, ChatGPT, and other MCP clients | The archive tool registry over OAuth 2.1, with its own accounts and quotas, at mcp.thingelstad.com (its own repository) |
| WebMCP page tools | Agents in the reader's browser | The archive-read tools (every Librarian tool but the live-web ones, reading what the chat reads: no saved links from Linking Things), registered with the browser's model context while signed in; calls proxy same-origin to the Librarian `/tools` door on their own quota pool |
| Librarian API | Thingy web and approved internal clients | Critical retrieval, conversation, and streaming services |
| Source sites | Readers | Canonical published Weekly Thing and personal-site content |

## Web Responsibilities

The web application owns the complete reader experience:

- Authenticated chat (conversation modes retired 2026-09).
- Source and scope selection.
- Conversation history and account profile controls.
- Feedback and diagnostics exposed to the reader.

(The Dispatch surface was removed in 2026-08; its `/dispatch/` redirect stub was removed 2026-09.)

The web application is statically built and served from a private S3 bucket
behind CloudFront; the same distribution fronts the Librarian same-origin as
`/api/*`, and the session is an HttpOnly cookie the page cannot read. It does
not own private corpus ingestion, retrieval infrastructure, or server-side
conversation state.

## Librarian Boundary

The Librarian API is critical infrastructure and remains operational. It owns
the server-side contracts used by the Thingy web application, including:

- `/auth`
- `/chat`
- `/feedback`
- `/conversations`
- `/memory`
- `/retrieve` (served for `wt-builder`; the Thingy web client never calls it)
- `/tools` - the WebMCP page-tool door (session-authenticated; reached by
  the web app as `/api/tools` through its own distribution, deliberately not
  routed on librarian.thingelstad.com)
- `/mcp` plus the OAuth 2.1 endpoints (`/register`, `/token`, `/authorize`,
  `/.well-known/*`) - the old MCP door, served to third-party MCP clients
  until the Librarian retires it; never called by the Thingy web client
- streaming responses

These are covered by the generated, versioned Librarian contract (currently
3.1.0). Librarian now lives in `librarian-thing`; Studio was retired on
2026-08-28, preserving these API contracts and the data and infrastructure
behind them. (`/dispatch` was removed with the Dispatch surface in 2026-08.)

## Architecture Rules

- Keep reader interaction in the Thingy web application.
- Keep retrieval and private archive infrastructure behind Librarian.
- Treat Librarian compatibility as a release gate for Thingy changes.
- Add another user-facing surface only when it has a distinct, durable job.
