# Unit 68: the four rules of a standing authority

Michael agreed these on 29 December. They finish what unit 63 found: a bill
inside its authority could still wait for a person nobody had. (Units 64 to 67
belong to supplier payments, ADR 0021.)

| Rule                   | Before                                                 | Now                                                                         |
| ---------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| 1. Claude can't answer | The bill waited for a second person                    | It is paid when payee, amount and date match                                |
| 2. A new payee         | Blocked for 24 hours                                   | Paid at once, if the owner confirmed the bank's name and had just signed in |
| 3. Above the amount    | Waited for a second person, whom the owner couldn't be | Nothing is paid; an owner is told and can allow that one payment            |
| 4. The first payment   | Waited for a second person                             | The set-up yes covers it                                                    |

## How

- **One engine.** `Authority` in `intents/decide.ts` holds what a person
  authorised before a payment was made. `authorisedAhead` is the one place
  that says which payments rules 1 and 4 cover. Supplier payments (unit 65)
  will follow
  the same rules (Michael, 29 December) and can build on it; nothing here gives
  them an authority.
- **Rule 1** passes the `intent_match` check with the code
  `covered_by_authority`, for a timeout, an error or a paused check only. The
  record still says Claude didn't answer. If the agent's rules changed while
  Claude was being asked, a person decides, as before.
- **Rule 2** keeps the owner's yes, the bank's name and the sign-in time with
  the terms. The database checks the name again, refuses details that replaced
  another payee's, and lets a payment name the owner only when it pays a date
  of those terms. New terms ask again.
- **Rule 3** makes the approved amount one of the limits an owner can pass for
  one date (unit 61). The yes is now bound to the amount: an approver may set a
  bill's amount, so before this they could have raised it after the owner's yes.
- **Rule 4** leaves out the first-payment reason only. Night and changed bank
  details still need a person.

## Assumptions, for Michael to correct

1. **Above the desk's own line (₦600,000 by default) someone else still
   approves.** Rule 3 lets the owner allow a payment up to that line. Above
   it, the ladder's rule that nobody approves alone is unchanged.
2. **A date held above its amount is still reminded every 4 hours and declined
   after 72,** as unit 61 set.
3. **Billers still wait 24 hours.** They have no bank name to confirm.
4. **An unusual amount inside the authority still asks.** A bill more than
   twice the usual payment, even under its "up to" amount, still goes to a
   second person. The four rules don't cover this. When an owner allows a
   payment above its amount, its size is no longer questioned.
5. **`refused` and `invalid` still go to a person.** Claude did reply, so
   someone should see it.

## Before this is merged

Apply migration 0052 to ase-dev first. The API writes its new columns with
every payment, so without it every payment fails. 0052 needs nothing from 0051
(suppliers): the runner applies whichever is missing, in either order.
