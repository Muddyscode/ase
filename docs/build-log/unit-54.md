# Unit 54: Console Not found (screen 12)

## What it is

The console's Not found page now matches the public site's: the wordmark,
the open brass seal that drifts and never quite closes, "Not found", "There
is nothing at this address.", and "Go to the home page". A wrong address and
a person who is not an operator both land here (ADR 0016 rule 48), so the
two pages being the same means the console's page tells nobody that a
console exists.

The styles are copied from `apps/web/app/not-found.css` with the console's
token names (indigo, bone, ash, seal, brass); motion stops under
reduced-motion, as on the site.

Built from the spec and the public site's page while Figma can't be read;
to be checked against the screen 12 frame once it can.

## Assumptions to check

1. **The way home goes to the public site, not the console's own "/".**
   The console's "/" sends a signed-out person to its sign-in, which would
   show that a console is here. The page reads `ASE_SITE_URL` (the same name
   ase-web uses) and links there.
2. **No `ASE_SITE_URL` on the console means no link.** The wordmark shows
   without a link and the button is left out, rather than guessing an
   address. Only an https origin counts. Setting `ASE_SITE_URL` on the
   ase-console Vercel project needs Michael's yes.
3. **The page is rendered per request** (`connection()`), so a changed
   `ASE_SITE_URL` shows without a rebuild.
4. **The console keeps its own copy of the wordmark** (`_components/Wordmark`)
   rather than sharing one package with ase-web, because the two apps keep
   separate token names and nothing else is shared yet.

## Tests

- `publicSite` takes only an https origin; empty, http, credentials,
  `javascript:` and junk give no link (settings.test.ts).
- Checked by hand with `next start`: `/auth/nope` renders the page with
  both links to the configured site.
