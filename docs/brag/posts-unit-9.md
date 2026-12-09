# Àṣẹ, Unit 9: posts

## The message

Before: a provider says "captured". Then it says it again, and once more,
late. Believe every message and the books show ₦75,000 for a ₦25,000
payment.
Shift: every message meets three walls: seen this message, posted this
already, not in that state now. Each one alone would stop a repeat. Then
four honest failures from building it.
After: 500 runs where every message is repeated, late and out of order.
Nothing was counted twice. Take all three walls down on purpose, and 296
of 300 runs go wrong: the test notices. The seal closes on a receipt: 500
replay runs, 50 on real Postgres, 0 counted twice, 1,070 tests, CI green.

## LinkedIn

Payment providers repeat themselves. That is normal. Counting a payment
twice is not.

I'm building Àṣẹ, a spend layer that lets businesses hand spending to
their AI agents, within limits, with every payment explaining itself.

Unit 9 is about what happens after the money moves. Providers send
messages back (webhooks): this card was charged, this refund went
through, this transfer was reversed. They send the same message more than
once, sometimes late, sometimes out of order. If your system believes
every one, a ₦25,000 payment can show up as ₦75,000 in your books.

So every message in Àṣẹ meets three walls:

1. Have we seen this exact message before? If so, stop.
2. Have we already posted this to the ledger? If so, stop.
3. Is the payment still in the state this message expects? If not, stop.

Any one wall would stop a repeat. Together they mean a mistake in one
place is still caught.

Then I tested it the hard way: 500 runs where every message arrives more
than once, late and shuffled, plus 50 on a real Postgres database.
Nothing was counted twice, and every ledger balanced to the kobo.

What went wrong, because that is the useful part:

1. A refund arrived before the charge it was undoing. The first version
   dropped it, and the money fell out of the books. Now an early refund
   waits a minute and tries again.
2. A reversal was marked done after one failed question to the provider.
   Now it waits for a clear answer, and a person is told after eight
   tries.
3. The worker looked at the wrong card. A spare card that was already
   closed made a live payment look cancelled. Now the code says exactly
   which card it means.
4. The fake hid a real bug. My in-memory stand-in for the database
   accepted failure codes the real database refused. That bug was from
   the previous unit. Now the fake keeps the same rule.

And to prove the test can fail: with all three walls removed on purpose,
296 of 300 runs went wrong.

1,070 tests. CI green. Mock providers and sandbox money only.

Next: receipts that anyone can check, where changing one byte breaks the
seal.

#BuildInPublic #Fintech #AIAgents #Nigeria

## X (single post, under 280 characters)

Payment providers repeat themselves. Counting a payment twice is not OK.

Àṣẹ Unit 9: every webhook meets three walls. 500 runs of repeated, late,
shuffled messages: 0 counted twice.

With the walls removed on purpose: 296 of 300 runs went wrong.

## X (optional thread)

2/ Best bug: a refund arrived before the charge it undid. The first
version threw it away, and the money vanished from the books. Now it
waits a minute and tries again. Messages don't arrive in the order
things happened.

3/ A fake database hid a real bug for a whole unit: it accepted codes
the real one refused. A stand-in must keep the same rules, or it lies to
you. Next: receipts anyone can check.

## How to post

- **LinkedIn and X:** upload `ase-unit-9-square.mp4` (1080x1080, 62 s)
  natively.
- **Stories, Shorts, Reels:** `ase-unit-9-vertical.mp4` (1080x1920).
- Silent on purpose; both platforms autoplay muted.
- The ₦25,000.00 in the video is a sandbox amount. The providers are
  mocks; say so if anyone asks. Check every number before posting, and
  rewrite in your own voice if you like.
