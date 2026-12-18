# Unit 53: Approved, welcome (screen 19)

## What it is

The first thing an owner sees at `/welcome`, before the first setup
question. The seal closes once, the way it does on an approval. The page
says the sandbox request was approved (with the day, in Lagos time), that
the workspace starts in the sandbox, that the sandbox is free and moves no
real money (ADR 0016 rules 4 and 36), and names the five setup steps ahead.
One button, "Set up your workspace", starts screen 39.

Built from the spec and the design system while Figma can't be read; to be
checked against frame 4:1642 once it can.

## Assumptions to check

1. **Screen 19 lives inside `/welcome`, not as its own address.** The ADR
   gives both 19 and the onboarding flow the `/welcome` route, so the
   welcome is the flow's first view rather than a separate page.
2. **Someone coming back mid-way skips it.** If saved answers exist in the
   browser, the questions open where they left off. The welcome stays hidden
   until those answers are read, so it never flashes.
3. **An owner with no approved request still sees it**, with "Your sandbox
   is open" in place of the approval day (for example, a workspace made
   another way). The rest of the page is the same.
4. **No backend change.** The day comes from the access request already on
   `GET /v1/account`; the workspace name from `GET /v1/workspaces/{id}`.
