# Unit 49: sign up and not found

Screen 13 (`/sign-up`) and screen 12 (the web app's Not found page).

## What it does

- Sign up asks for a name, a work email, who Àṣẹ will work for (founder, business or household) and what an agent should pay for, then emails a one-time link, like sign-in.
- The answers ride on the new account as hints. The link goes to `/app`; a person with no workspace lands on `/access`, where the sandbox request already has their name and what they want to pay for. The welcome flow starts on the audience they picked.
- `utm_source` from the address is kept, cleaned (lower case, letters, digits, dot, dash, underscore, 40 characters at most), as the first source. No ad pixels.
- A missing or wrong answer points at its field and keeps everything typed.
- Sign-in and sign-up link to each other. "Get sandbox access" on the landing page, pricing, footer and header now goes to sign-up.
- Not found: the wordmark, an open seal that settles, "There is nothing at this address." and a way home. It asks search engines not to index it. Motion stops for people who ask for less.

## Assumptions (for Michael to confirm)

1. The answers are kept on the Supabase account (user metadata), not in a new table, so no database change is needed. They are hints only: nothing grants access from them, and they are read back from the signed-in session.
2. The same answer comes back whether or not the email already has an account, so the page doesn't tell strangers who has one. Only "too many links" is told apart.
3. A person who signs up still sends the sandbox request on `/access` themselves; a person reads every request (ADR 0015). Sign up doesn't skip that.
4. "Get sandbox access" now starts at sign-up rather than sign-in.

## Tests

- `apps/web/app/_lib/sign-up.test.ts`: 7 tests on checking answers, cleaning the source and reading hints back.
- `apps/web/e2e/sign-up.spec.ts`: Not found returns 404 with a way home; a missing answer points at its field and keeps the rest; sign-in, sign-up and the landing page link to each other.
