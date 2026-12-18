# Unit 37: onboarding look (screens 39 to 45)

Michael chose "build now, check later" on 18 Dec: the Figma frames can't be
read (both Figma accounts are at the Starter plan's call limit), so this look
is built from the spec's design notes and the design system. It gets
compared with frames 4:833 to 4:1528 once Figma can be read again.

## What it does

- Two columns from 900px. On the left, one step at a time. On the right, an
  indigo panel that shows the workspace taking shape from the answers:
  - 39 who: the seal closes on the choice; the three kinds of user as chips
  - 40, 41, 42 about: a workspace card with initials, name and the facts so far
  - 43 pays for: the categories picked, then payees gathering into a list
  - 44 power: a dial that settles on the per-payment cap, and the rule read
    back in one sentence ("Àṣẹ pays up to ₦600,000 a payment and ₦2,000,000
    a day, and asks you above that.")
  - 45 approvers: initials placed round the seal, with the approval line
  - Under 900px the panel sits below the form, so the rule sentence still shows.
- Progress: five brass bars with step names (names hidden under 560px).
- Big choices with SVG drawings that trace themselves in when picked (39, 44).
- Chips with a tick that draws in; lists where each name or email becomes a
  chip (Enter, comma, semicolon or a pasted list; Backspace removes the last).
- Money fields in Geist Mono with tabular figures, ₦ in front, commas as you
  type; stored in kobo as before.
- Floating labels, inline errors in plain words. After a failed Continue,
  focus goes to the first field to fix. On each new step, focus goes to its
  title so a screen reader hears where it is.
- Steps slide in from the side they came from. Every motion follows the
  design system's timings and `cubic-bezier(0.2, 0.8, 0.2, 1)`, and reduced
  motion turns it off.
- Done (45): the seal stamps closed, then each invite link with a copy button.
- `copy.ts` holds the words: the line under each title, the big choices'
  lines and the rule sentence. Pure and tested (7 tests).
- The page no longer loads the sign-in stylesheet.

## Tests

- `copy.test.ts`: 7 tests on the words, the naira formatting and the rule
  sentence.
- `e2e/welcome.spec.ts` (new, runs in CI's dashboard end-to-end job): the
  owner picks "A founder", sees an inline error on an empty Continue, types a
  company name and sees it in the preview, reloads and keeps the answer, goes
  back. An approver who opens `/welcome` goes to the dashboard. It never
  presses Finish setup, so the seeded workspace stays as the other specs
  expect. The e2e server now also writes the owner's id to its state file.

## Not checked here

- No browser could run in this environment (Playwright's download is
  blocked), so I couldn't look at the screens myself. The CI end-to-end job
  is the first real render.
- The comparison with the Figma frames.

## Assumptions for Michael

1. The art panel is indigo in both themes, like sign-in, because the seal
   reads best on its own colour. The form follows the theme.
2. The dial's scale runs from ₦1,000 to ₦10m on a log scale. It's a picture,
   not a control; the number in the middle is the cap you typed.
