# Unit 65: the supplier agent pays bills

The second unit of supplier payments (ADR 0021). Unit 64 could hold a bill.
Now a built-in agent pays it at 09:00 on its due date, inside what the owner
allowed that supplier a week, and asks a person about the rest. Sandbox money
only. The screens are unit 66.

## What was built

- **The agent** (`packages/application/src/suppliers/runner.ts`): ordinary code
  on the every-minute check. It has no key, and it pays through the same engine
  as every other payment.
- **Rules** (`packages/domain/src/supplier/agent.ts`): when to pay, ask, try
  again or stop.
- **Database** (migration `0053`): one bill has at most one live payment,
  whatever the code does.
- **Regular bills**, weekly or monthly, and "try again".
- **Migration `0054`**: monthly invoices left out the last day of a 31-day
  month. Our own test caught it on 31 December.

## What the review found, all fixed

| Severity | Problem                                                                                 | Fix                                                     |
| -------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Medium   | A declined bill, recorded again inside the allowance, was paid without asking           | It asks a person                                        |
| Medium   | One payment or regular bill that kept failing held up every other bill in that business | Only that one waits                                     |
| Medium   | After a long pause, all the missed regular bills would be paid at once                  | None is made, and people are told once                  |
| Low      | Claude's check could send the same bill to a person every day without end               | It stops after three                                    |
| Low      | Two payments at the same moment could pass the database's own weekly limit              | It takes them one at a time, as the engine already did  |
| Low      | Two runs, or a run and a person, could get in each other's way                          | A lease only ends its own run, and locks keep one order |

## What was measured

On a real Postgres 16 in the cloud, with 2 ms added to each database trip. One
busy business with 50 suppliers and 10,000 paid bills, and 300 small ones. A
stand-in for Claude's check answered after 0.8 seconds.

| What                                                 | Before     | After     |
| ---------------------------------------------------- | ---------- | --------- |
| 300 businesses, one bill each at 09:00, all paid in  | 63 minutes | 8 minutes |
| The same, when Claude's check answers at once        | 30 minutes | 5 minutes |
| Finding what a person approved this week (see below) | 17.6 ms    | 5.5 ms    |
| One look at a business with 300 open bills, none due | 47 ms      | unchanged |
| List 300 open bills                                  | 30 ms      | unchanged |
| List the latest 100 of 10,000 paid bills             | 18 ms      | unchanged |

- **Ten businesses side by side.** Most of a bill's time is waiting for Claude's
  check, so the agent looks at ten businesses at once. Inside one business, bills
  still go one at a time, because that keeps the weekly limit simple.
- **One index, one join.** With 200,000 payments from other businesses, the
  database read all of them to find one business's week. Now it reads only that
  business's.
- **Left alone:** the agent reads a business again before each bill. That is
  about 12 ms with 300 open bills, far less than the check it waits for. One
  business with 100 bills due the same morning would need about 11 minutes.

## Lessons

- **Let the database hold the rule that matters most.** The code can crash at
  any line, and "one bill, one live payment" still holds.
- **Unknown is not failed.** When a bank doesn't answer, the money may have
  left. Trying again could pay twice, so a person settles it.
- **A limit in the code can be the bottleneck.** "Ten businesses a minute" looked
  safe, and the tick then sat idle for most of its time. Only timing it showed that.
- **Do the waiting together.** Ten things that each wait a second take one
  second side by side, and ten in a row.

## Before it works on the hosted site

1. Apply `0053` and `0054` to `ase-dev`, **before** merging: the API reads the
   new columns.
2. Merge the pull request.
3. Run `db/ops/worker-tick.sql` again, so the every-minute check also looks for
   supplier bills.

## Commands to run yourself

In cmd, from the repo folder, after merging. One at a time:

```
git checkout main
git pull
pnpm install
pnpm --filter @ase/domain exec vitest run src/supplier
pnpm --filter @ase/api exec vitest run src/v1/supplier-agent.test.ts
```

The first test is the rules alone, in a second or two. The second is a
restaurant's week, from a recorded bill to money leaving a pretend wallet.

## One line to post

> Àṣẹ now pays a restaurant's suppliers on the day each bill is due, inside the
> limit the owner set, and asks first about anything else.
