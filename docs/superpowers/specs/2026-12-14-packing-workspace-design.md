# The packing workspace — design

**A role-gated area of this application in which staff pack confirmed orders:
the queue, one order under a claim, a replacement or an addition, and the
change put to the customer.**

| | |
|---|---|
| **Status** | Written on 2026-12-14 for blueprint-frontend#844, whose *Owner decisions* settle what §2 states |
| **Screens' source** | `blueprint-backend`'s `docs/superpowers/specs/2026-12-04-measured-goods-and-order-amendment-design.md`, §5.10, §5.6a and §5.6b |
| **Wire contract** | `blueprint-backend`'s `docs/backend-architecture/appendix-e-reference-domain.md`, E.6.16. It outranks the design above, which names one route the service did not build |
| **Argument** | [`client-architecture.md`](../../client-architecture.md) §24, which outranks this file wherever the two disagree |

## 1. Who it is for

Somebody who packs orders, with a phone or a tablet on a bench. They take an
order nobody else has, weigh and count what it holds, say what was packed, and
hand it on. They are not the customer, and nothing here tells them who the
customer is: the platform's packing reads select no name, address or contact,
so there is none for this client to leave out.

## 2. The client is hostile

The owner's decision: the area is part of this application, behind
`orders:fulfil`, and a phone in a packer's hand is treated as tampered with.

1. **Hiding is convenience.** The tab shows, and the guard admits, whoever's
   token carries `orders:fulfil`. Neither is a control. Every `/v1/packing`
   route asks for the permission itself, and every command checks the claim and
   the order's state.
2. **The server decides every right.** A control this client disables, or words
   it says before a press, are a guess at the answer. The answer is the
   platform's, and a refusal is shown as it was sent.
3. **No price travels.** An amendment names lines, products and quantities. The
   client shows the platform's amounts and computes none.
4. **Nothing is kept beyond the session.** Orders, the packer's unsent changes
   and the lines they have ticked live in the memory of the page that shows
   them. Nothing of the area is written to storage of any kind, its reads ask
   the browser not to store the answer, and the service worker caches no
   response of the platform's. What is in memory goes the moment the session
   ends, another person signs in, or the token stops carrying the permission.

The price of the fourth is that a reload, or a web sign-in after a 401, loses
changes not yet sent. That is the side the decision falls on.

## 3. Where it sits

| Route | Screen | Guard |
|---|---|---|
| `tabs/packing` | The queue | `permissionGuard` on `orders:fulfil` |
| `tabs/packing/:id` | One order, pushed on the same tab's stack | the same |

The **Packing** tab stands after Publish and is shown on the same terms: only to
somebody holding its permission. The feature is `src/app/features/packing/`, and
the calls are `PackingApi`'s in `core/api/`.

## 4. The queue

The confirmed orders nobody has packed yet, oldest first, paged by cursor as
every list here is. A row holds:

- a short reference, the end of the order's id. The start is a timestamp, which
  orders placed together share;
- how many lines it has, and when it was placed;
- whether the reader or somebody else holds it, and whether it waits for its
  customer's answer.

The queue is read on every entry and again on a timer while it is on screen,
because another packer's claim changes it and nothing tells this client so. A
timed read keeps the rows it has until its own land. It waits while a later page
is on screen, which it would throw away, while a read is out, while the page is
hidden, and while a rate-limit window is open. A failed one raises the banner,
since a queue left on a bench must not go stale in silence, and the next tick
tries again.

An empty queue says so. It is also what the platform answers where it runs
without its packing step.

## 5. The order

Every state but the last shows the reference, the customer's answer about
substitutes, the amount held and what the order comes to now.

| The order | What the page offers |
|---|---|
| Nobody holds it | **Start packing**, which claims it |
| Somebody else holds it | A sentence saying so, and nothing to press |
| The reader holds it | The lines and the work below, when the claim lapses, **Keep it longer**, which claims again, and **Put back**, which releases it |
| It is not in the workspace, a 404 | That it is not waiting to be packed, and a way back to the queue. Unknown, packed and cancelled are one answer |

### 5.1 The lines

A line shows its product, its quantity now, what was ordered where that
differs, and the most it can be packed as without asking where that is above
what it holds. A line packed in place of another says which. The packer may:

- **tick** it once it is in the bag. A tick is this page's memory aid and is
  sent nowhere;
- **say what was packed**, in the product's unit;
- **take it out**, which is a quantity of nought;
- **replace** it, or **add** a product beside the lines, through §5.2.

Changes gather on the page and go together, as one amendment, when the packer
presses the one button that sends them. Until then each can be undone. The
button reads **Ask the customer** where the platform is expected to ask, which
is an added or replacing product under `ask`, or a quantity above both the
line's bound and what it holds, and **Save changes** otherwise. The answer is a
204 in both cases, and the next read says which it was.

Under `refuse`, replacing and adding are not offered, and the page says why.

### 5.2 Choosing a product

A search over the products an order could be placed for, by name, a page at a
time. Each shows its unit price in the order's currency. One with no price in
that currency, and one the order already holds, are listed and cannot be chosen.
A chosen product takes a quantity, which starts at the replaced line's where the
unit is the same and at the product's own step otherwise.

### 5.3 The proposal

While the customer is being asked, the page shows what was proposed, what the
order would come to and when the question expires, as the platform sent it, and
offers **Withdraw**. Nothing else can be changed and the order cannot be packed.
The order is read again on §4's timer, so the answer arrives by itself. Once it
has ended, one sentence says how: accepted, declined, expired or withdrawn.

### 5.4 Packed

**Packed** asks for a second press, because nothing undoes it, and says then how
many lines are not ticked. It waits until unsent changes are sent or undone. A
204 goes back to the queue, unless the packer has left the page already.

## 6. Sending

- **One command at a time.** Every one converges on the server, so a repeat
  after a lost answer is safe.
- **An amendment's id belongs to its content.** It is kept for a retry of the
  same changes and replaced by any edit. The platform answers a repeated id with
  success and changes nothing, so an edited amendment under the old id would be
  reported as saved and never applied.
- **After an answer the order is read again**, a refusal included, because that
  usually means that it moved. Three answers are not followed by a read: a 429,
  whose window would refuse it, a 401, which signs in and sends the command
  again, and the 204 to Packed, which leaves the page.
- **Unsent changes are dropped when the order moved under them**: its revision
  changed, somebody else holds it, or the amendment itself turns up as the
  proposal. A claim that merely lapsed keeps them, and taking it again carries on.
- A 401 follows spec §6's row, and a 403 names `orders:fulfil`.

## 7. Testing

The unit suite drives each screen through the mapped errors and holds §2's
fourth point: that the feature imports nothing which stores, and that a change of
person clears both pages. The accessibility walk scans both routes, over stubbed
answers, since the stack it runs on has no packing step and so an empty queue.
The wire types are held to Ordering's document by `e2e/wire-drift.ts`.

## 8. Out of scope

- Scanning a barcode, printing a label, and reading a scale.
- A notice to the packer. The timer is the channel, as the source design says.
- Packing offline: a claim cannot be taken without the platform.
