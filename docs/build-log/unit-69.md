# Unit 69: Gemini as a free option

Gemini can now make the payment check and read uploaded papers, behind the same
ports as Claude. Claude's code stays. ADR 0022 has the decisions.

## Turning it on

1. In Google AI Studio, open API keys and press Create API key.
2. In Vercel, open the project `ase-api`, then Settings, Environment Variables.
3. Add `GEMINI_API_KEY` with the key as its value. Never put it in chat or git.
4. Redeploy `ase-api`. A saved setting reaches only new deployments.

Papers also need `SUPABASE_SECRET_KEY`, as before. Leave `ANTHROPIC_API_KEY`
empty while you want Gemini. To go back to Claude, add it and redeploy.

Use made-up payments and papers only. On the free plan people at Google may
read what is sent.

To see how well Gemini judges, put the key in your own `.env` and run:

```
pnpm --filter @ase/adapters eval:intent
```

## Lessons

- **A port pays off the day you need a second one.** The engine asks an
  `IntentChecker`. It never knew it was Claude, so nothing in it changed.
- **Share the question, not only the interface.** Two copies of a prompt drift
  apart. One copy means both models are held to the same rules.
- **Allow the one good ending; don't list the bad ones.** Only `STOP` is a
  finished answer. Anything else, even a reason Google adds next year, goes to
  a person.

One line to post: "My app's payment checker can now swap AI models with one key,
and neither model can approve a payment on its own."
