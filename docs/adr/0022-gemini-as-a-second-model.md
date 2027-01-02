# ADR 0022: Gemini as a second model

- Status: Proposed (2 January 2027). Section 3 waits for Michael.
- Unit: 69
- Builds on: ADR 0007 (the intent check), ADR 0016 rules 27 and 28 (papers)

## 1. Context

Only Claude could make the payment check and read papers, and there is no
Claude key for now. Without one every check fails closed, so nothing can be
tried end to end. Google's Gemini API has a free plan. Michael asked for it
to be added, with Claude kept for later.

## 2. Decision

- **Same ports, second adapter.** `geminiIntentChecker` and
  `geminiPaperReader` implement `IntentChecker` and `PaperReader`. The engine,
  the merge and the database do not change, so Gemini cannot approve anything
  either.
- **One set of questions.** The prompts, schemas and the strict reading of an
  answer moved out of `claude/` into `questions/`. Both models get the same
  words and are judged the same way. Claude's tests are unchanged.
- **Fails closed the same way.** No key, an error, a timeout, a refusal, a
  cut-off or unreadable answer: a person decides. Only the finish reason
  `STOP` counts as finished, so a reason Google adds later is not trusted.
  The one exception stays ADR 0016, rule 13a: a payment a person already
  authorised is paid when the check can't answer.
- **Plain HTTP, no new package.** One POST to `generateContent`, with the key
  in a header. Redirects are refused, so the key never follows one.
- **Cost.** Calls are counted at Google's paid price even on the free plan, so
  the monthly limit still works. The admin pages therefore show an estimate,
  not money spent, and still say "Claude".

## 3. Michael's choices

1. **Which model runs when both keys exist.** Built as suggested: Claude
   whenever its key is there, otherwise Gemini. Going back to Claude is adding
   one key. The other way is a separate setting that names the model. It can
   hold Claude back while its key is saved, but it is one more thing to set.
   Either way only one model is asked, and a failure never moves to the other.
2. **Which Gemini model.** Built as suggested: `gemini-3.5-flash-lite`, which
   Google calls its fastest and lowest-cost general model. It is stable, on the
   free plan, and takes PDFs, PNG and JPEG. The check has 1.5 seconds, so speed
   matters most. Gemini's Decisions API was ruled out: it gives no reason in
   words, and Àṣẹ records one with every verdict.

## 4. Before any real customer

- On the free plan Google uses what is sent to improve its products, people may
  read it, and its terms say not to send sensitive, confidential or personal
  information. Uploaded papers carry names and bank accounts. **Free Gemini is
  for made-up payments and papers only.** Move to Claude or a paid Gemini
  project first. Nothing in the code enforces this.
- Google's terms allow only the paid plan for apps offered to users in the
  European Economic Area, Switzerland and the United Kingdom.

## 5. Not proven yet

No key was available. Google's answers were faked in every test, in the shape
its reference gives. One call with a made-up key reached Google and was turned
down, which the code treated as an error. Still to learn with a real key:

- whether Gemini answers inside 1.5 seconds from the API's region;
- how well it judges: `pnpm --filter @ase/adapters eval:intent`, 15 cases;
- the free plan's limits, which Google shows only inside AI Studio. Past them
  checks go to a person, and papers are tried again later.

Answers are cached for 24 hours whichever model gave them, so after a switch a
repeated question can still get the earlier model's answer for a day. Each
decision records the model that gave it.

## 6. Sources (read 2 January 2027)

- Models and prices: aistudio.google.com/docs/choosing-a-model and
  aistudio.google.com/docs/pricing
- The call: ai.google.dev/api/generate-content and
  ai.google.dev/gemini-api/docs/migrate-to-interactions
- Terms: ai.google.dev/gemini-api/terms
