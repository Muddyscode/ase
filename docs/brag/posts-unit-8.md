# Àṣẹ, Unit 8: posts

## The message

Before: a transfer goes out and no answer comes back. Send it again, and
the rider is paid twice.
Shift: write it down first, then ask. An unknown payment is asked about by
its reference, never sent again. Then four honest failures from building
that.
After: 1,000 runs of bad days (timeouts, lost answers, crashes, jobs run
twice), and nothing paid twice. Remove both safeguards on purpose, and 46
of 200 runs pay twice: the test notices. The seal closes on a receipt:
1,000 runs, 0 duplicate cards, 0 duplicate transfers, 975 tests, CI green.

## LinkedIn

A timeout is normal. Paying someone twice is not.

I'm building Àṣẹ, a spend layer that lets businesses hand spending to
their AI agents, within limits, with every payment explaining itself.

Unit 8 is where approved payments actually move: cards, bank transfers
and bills. Here's the hard part. When you send a transfer and the
provider's answer never arrives, you don't know whether the money moved.
The easy fix is to send it again. That's how a rider gets paid twice.

So Àṣẹ follows one rule: write it down first, then call. Every call to a
provider is recorded as "unknown" before it is made. If the answer is
lost, Àṣẹ asks about that payment by its reference (after 10 seconds,
30 seconds, 2 minutes, 10 minutes) and never sends it again. After 30
minutes a person is told, and the money stays held. The database enforces
the same rule, so it has two walls: the code and the schema.

Then I gave it a thousand bad days. A chaos test injects timeouts, lost
answers, crashes and jobs that run twice: 1,000 runs, plus 100 on a real
Postgres server with four workers racing. Result: 0 duplicate cards, 0
duplicate transfers.

What went wrong, because that is the useful part:

1. Chaos found 10 extra cards in the first 1,000 runs. An issuer's lookup
   failed twice and my clean-up sweeps stopped too soon. They now run past
   the card's 30-minute life.
2. A test passed while every payment failed. No duplicates, because
   nothing was ever sent. It now also demands that payments really go
   through.
3. A provider can say "not found" before it has written a payment down.
   Believing that too early could pay twice. Now it is believed only after
   2 minutes, and even then nothing is re-sent.
4. Green in CI, red on my machine. My database kept cards from earlier
   runs. When two places disagree, compare where each one started.

And to prove the test can fail: with both walls removed on purpose, 46 of
200 runs paid twice, and the test went red.

975 tests. CI green. Mock providers and sandbox money only; the first
real sandbox (Monnify) comes next.

#BuildInPublic #Fintech #AIAgents #Nigeria

## X (single post, under 280 characters)

A timeout is normal. Paying someone twice is not.

Àṣẹ Unit 8: every payment is written down before the call. A lost answer
is asked about, never re-sent.

1,000 chaos runs of timeouts and crashes: 0 duplicate payments. With the
safeguards removed: 46 of 200.

## X (optional thread)

2/ Best bug: a test passed while every single payment failed. Zero
duplicates, because nothing was ever sent. Now it also checks that
payments really go through.

3/ "Not found" is not "never happened". A provider may not have written
your payment down yet. Àṣẹ believes "not found" only after 2 minutes,
and even then never re-sends. Next: the Monnify sandbox.

## How to post

- **LinkedIn and X:** upload `ase-unit-8-square.mp4` (1080x1080, 60 s)
  natively.
- **Stories, Shorts, Reels:** `ase-unit-8-vertical.mp4` (1080x1920).
- Silent on purpose; both platforms autoplay muted.
- The N25,000.00 in the video is a sandbox amount. The providers are
  mocks; say so if anyone asks. Check every number before posting, and
  rewrite in your own voice if you like.
