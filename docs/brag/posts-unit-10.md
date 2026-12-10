# Àṣẹ, Unit 10: posts

## The message

Before: a receipt says ₦25,000. Someone with database access changes it
to ₦250,000. Nothing notices.
Shift: each receipt holds the one before it (a hash chain), and each is
signed with a key the database never sees. Then four honest lines from
building it, including one failure not yet explained.
After: 10,000 entries verify in 1.8 seconds. One amount edited straight
in the database, and the verifier stops exactly there: "BROKEN at seq
153". The seal closes on a receipt: 17 kinds of tampering tried, 17
caught, 0 broken chains in chaos, 1,154 tests, CI green.

## LinkedIn

A receipt is only as honest as whoever can edit it.

I'm building Àṣẹ, a spend layer that lets businesses hand spending to
their AI agents, within limits, with every payment explaining itself.

Unit 10 is about proof. Every finished payment now leaves a receipt: who
asked, under which mandate, every check and its verdict, the exchange
rate, what the provider said, and where the money went in the ledger.

A record in a database can be changed by anyone with access to the
database. So each receipt is locked three ways:

1. It is stored as the exact bytes that were fingerprinted (hashed), in
   one strict format, so the same receipt always gives the same bytes.
2. Each fingerprint covers the one before it. Change one receipt, and
   every link after it breaks.
3. Each is signed with a private key the database never sees. Rewrite
   the whole chain with fresh fingerprints, and the signature still gives
   it away.

Anyone with the public key can check a receipt themselves, without
asking us.

What went wrong, because that is the useful part:

1. 9 came after 10. The newest receipt was found by sorting numbers as
   text, so the 11th receipt was refused. My tests never went past 9. A
   benchmark with 10,000 found it at once.
2. Tearing off the last page looked fine. The first checker only asked
   whether every payment had a receipt. Delete the newest addition and it
   still did. Now it asks whether the latest entry matches what actually
   happened.
3. A card turned up after its receipt was written. Nothing asked for an
   update. Now the database itself queues one whenever anything changes.
4. One failure I could not explain. One of ten runs of the real-database
   stress test failed once, and I had not saved its output. It stays
   open, and every run now keeps its output.

And speed: verifying 10,000 entries took 18.7 seconds. It now takes 1.8.
The slow part was 70,000 separate trips to the database, now about 70.

1,154 tests. CI green. Mock providers and sandbox money only.

Next: an MCP server, so an agent in Claude Desktop can pay through Àṣẹ.

#BuildInPublic #Fintech #AIAgents #Nigeria

## X (single post, under 280 characters)

A receipt is only as honest as whoever can edit it.

Àṣẹ Unit 10: every payment's receipt is chained to the one before it and
signed with a key the database never sees.

17 kinds of tampering tried. 17 caught. Change one kobo, and it says
where.

## X (optional thread)

2/ Best bug: "9" sorts after "10" when numbers are compared as text. The
11th receipt was refused. My tests stopped at 9; a 10,000-entry benchmark
found it in seconds. Test past the small numbers.

3/ Verifying 10,000 receipts took 18.7 s: 70,000 trips to the database,
one payment at a time. Batched, it takes 1.8 s. Next: agents pay through
MCP.

## How to post

- **LinkedIn and X:** upload `ase-unit-10-square.mp4` (1080x1080, 63 s)
  natively.
- **Stories, Shorts, Reels:** `ase-unit-10-vertical.mp4` (1080x1920).
- Silent on purpose; both platforms autoplay muted.
- The ₦25,000.00 and ₦250,000.00 in the video are sandbox amounts, and
  the "seq 153" break is an illustration of the tamper tests, not a real
  incident. Check every number before posting, and rewrite in your own
  voice if you like.
