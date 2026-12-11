# Unit 12: A person approves in two taps

## What was built

- **People can sign in.** A one-time link by email (Supabase Auth). Only
  people who already have an account get one; the form cannot be used to
  sign up, and it says the same thing whether or not an address exists.
- **A second way into the API, for people** (`/v1/member`, ADR 0013).
  Agents use API keys; people use their Supabase session token, checked
  by its signature on every request. A person sees only their own
  workspace, found from their member row, never from the request.
- **The inbox.** Everything an agent asked for that its mandate could not
  approve alone, with the time left to decide. It refreshes every 5
  seconds while the tab is visible, and not at all when it is hidden.
- **Two taps.** Tap one opens the card: the task, the agent's reason, the
  naira price and the check that held it. Tap two is the seal.
  - The seal closes only when the API says "approved".
  - If the money rules refuse (budget, a changed mandate, a moved price),
    it shakes and says why in words.
  - Each decision carries one idempotency key, kept across a retry, so a
    lost answer cannot approve twice.
- **Reject needs a reason, and the agent reads it.** The MCP server quotes
  it back: "A person rejected it. Their reason, in their words: ...".
- **Held requests expire after 24 hours.** The worker sweeps them once a
  minute. The agent sees `expired` and why; a late approval gets "already
  expired".
- **The intent record and the receipt check.** One page per payment: every
  decision and check, the card's last 4 digits, the attempts, the
  settlement and the receipt. A button recomputes every hash and signature
  in the workspace's receipt chain.
- **The landing page, with no photographs.** A globe turns and comes to
  rest on Lagos, then draws a payment's path; the mandate's seal stands
  alone; a 04:30 payment switches issuers when the first times out. With
  reduced motion, each shows its last frame. The developer section shows
  the real Claude Desktop config from Unit 11.
- **Tests:** 19 API tests for the member routes, 13 for the token checker,
  10 for the database pieces, 13 for the use cases, and 7 in a real
  browser: sign-in redirect, a forged token, approve, reject, the landing
  page, reduced motion, and the anti-framing headers.

## What went wrong, and what it taught

1. **The page refreshed too soon.** The first browser test failed: the
   approval worked, but the card vanished before the seal could close,
   because the server refreshed the list in the same answer. Now a decided
   card stays on screen for 1.2 seconds, then the list refreshes.
   **Lesson: "it worked" and "the person saw it work" are two different
   tests.**
2. **An invisible frame.** The review asked: could another site load the
   dashboard inside an invisible frame, with a decoy "Claim your prize"
   button sitting over the seal? It could. This is called clickjacking.
   Every page now tells browsers never to frame it. **Lesson: the easier
   an action is, the more you must know the person meant it.**
3. **The wrong words about money.** When the exchange rate moved, the API
   said "look at the new price and approve again", but the dashboard said
   "the agent should ask again". Only the API was right: the request
   stays waiting at the new price. The dashboard also never fetched that
   new price. Both are fixed. **Lesson: when two layers explain the same
   event, one of them is usually wrong. Read the code, not the comment.**
4. **A cookie that scripts could read.** The sign-in cookie was readable
   by page JavaScript, which nothing needed. It is now httpOnly, so even an
   injected script cannot steal the session. **Lesson: give each secret
   to as few readers as possible.**
5. **A server that would not die.** While measuring, a page loaded with no
   styles. An old server I had started was still running, serving files
   from a folder that had since been rebuilt. It renames its process to
   `next-server`, so my "stop" command missed it. **Lesson: when the
   result makes no sense, check what is actually running first.**

## Numbers

JavaScript each page sends, gzipped, from the production build:

| Page               | Files | Gzipped  |
| ------------------ | ----- | -------- |
| `/` (landing)      | 9     | 178.0 KB |
| `/sign-in`         | 9     | 171.5 KB |
| `/app` (inbox)     | 10    | 177.5 KB |
| `/app/intents/:id` | 10    | 176.1 KB |
| `/app/receipts`    | 10    | 175.4 KB |

- **The 100 KB budget is not met.** About 171 KB is the framework (Next 16
  and React 19), which every page loads. Our landing code is 7 KB; the
  dashboard adds 4 to 6 KB. No server library leaked into the browser. A
  decision for you is in ADR 0013, section 9.

Server render time (10 requests each, the API on the same machine):

| Page               | Middle | Slowest |
| ------------------ | ------ | ------- |
| `/` (static)       | 9 ms   | 11 ms   |
| `/sign-in`         | 16 ms  | 17 ms   |
| `/app`             | 22 ms  | 25 ms   |
| `/app/intents/:id` | 28 ms  | 31 ms   |

Memory, which matters on a 4 GB laptop:

| Process                                   | Memory |
| ----------------------------------------- | ------ |
| `next start` (built), idle                | 118 MB |
| `next start` after 44 page loads          | 160 MB |
| `next dev`, after two pages compiled      | 851 MB |
| The test API with Postgres in WebAssembly | 447 MB |

- **No code change.** `next dev` uses five times the memory of the built
  app. On the laptop, build once and run `next start` to look at pages;
  use `next dev` only while editing.
- One frame of the turning globe takes 0.16 ms to draw, 1% of a 60 fps
  frame, so its maths stays as it is.

## One line to post

My agent asked to spend $150. My phone showed why. Two taps, and the seal
closed only after the money rules agreed.
