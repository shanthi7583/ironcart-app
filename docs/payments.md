# How customers pay

There are more routes here than anyone wanted. Each exists because the one before it
failed on somebody's actual phone, and the differences are real — not cosmetic.

## The constraint everything else follows from

**A direct UPI payment is invisible to this app.** The money goes from the customer's
bank to the shop's VPA. PressGo is not in that path, nothing reports back, and so nothing
in this codebase can *know* a payment happened.

Only a payment gateway changes that, because the gateway is in the path. Ours is Cashfree
and it is **blocked on account activation**, not on code — see
`memory/compliance-and-billing-setup.md`. The whole gateway flow is built and working:
payment session (`server.js`), hosted checkout (`App.tsx`), HMAC-verified webhook, and a
server-side re-check of the real amount against Cashfree's API before any order is marked
paid. Do not re-diagnose it as a config problem.

Everything below is what we do *without* a gateway.

## The routes

| Route | Where | Auto-confirms? | Notes |
| --- | --- | --- | --- |
| Native UPI intent | Android app | **yes, marks Paid** | The only gateway-free automatic return |
| App-picker buttons | Android browser | no | `intent://` names PhonePe / GPay / Paytm |
| Copy the UPI ID | iOS, everything else | no | Works everywhere, two extra taps |
| Rider's QR | rider's phone | no | Amount baked in; works on every phone |
| Printed card | paper | no | Open amount; see `public/marketing/print/` |
| Pay On Pickup | — | n/a | Rider settles at the door |
| Wallet | — | yes | Server deducts the balance itself |

### Why the browser splits by platform

Tapping a `upi://` link hands control to whichever app claimed the scheme. On a real
iPhone that opened an app which then failed outright — and the customer reasonably
concluded PressGo was broken.

Android can name its target, so it does: `intent://…#Intent;scheme=upi;package=…;end`
(see `UPI_APPS` in `App.tsx`, and Chrome's Android intents documentation). iOS has no
equivalent, so iPhones lead with the copy route and the link is demoted into a
disclosure.

Deliberately **no `S.browser_fallback_url`**: the cart lives in React state and is not
persisted, so sending Chrome back to the page would hand the customer an empty basket.

> **Known risk, not yet fixed.** Because the cart is not persisted, a customer who leaves
> to pay and whose tab gets evicted by a low-memory phone returns to an empty cart —
> having already paid. Persisting the cart would fix it and also make a fallback URL safe.

### The native Android route

`android/…/UpiPlugin.java` plus `src/upi-native.ts`. NPCI's deep-linking contract requires
the UPI app to return its outcome to the app that launched it, so here — and only here —
the customer pays and lands back with the order placed and the bank's reference attached.

Three things that are easy to get wrong:

1. **`<queries>` in `AndroidManifest.xml` is mandatory.** From Android 11, without it
   `queryIntentActivities` returns an empty list on a phone with every UPI app installed.
   Silent, and nothing in the logs explains it.
2. **`registerPlugin()` goes before `super.onCreate()`** in `MainActivity`, because
   `BridgeActivity` builds the bridge inside its own `onCreate`.
3. **The result is not proof.** It is the payment app's word, unsigned, on the customer's
   own device, and we cannot check it — the money went to a personal VPA with no API to
   query. A modified phone could claim SUCCESS.

A SUCCESS therefore places the order **and marks it Paid**, with `txnRef` recorded
against it. That is a deliberate decision by the shop, not an oversight: the exposure is
one order of ironing, the shop sees the money in their own payment app within seconds
anyway, and the alternative was confirming every single order by hand, which is the thing
this route exists to avoid. Such an order carries `(Ref: …)`, where a gateway-verified one
carries `(Txn: …)`, so the two stay distinguishable in the data.

Anything unclear is reported `PENDING`, never `FAILED` — telling someone whose money has
left that their payment failed is the one error here that sends them to their bank.

Android app only. iOS has no equivalent and the browser has none either.

## Confirming payment

`PATCH /api/orders/:id/payment` (admin or rider) marks an order paid and sends the
customer **both an SMS and a push notification**. In the UI:

- Admin: a **Mark Paid** button on any pending order.
- Rider: **Collect ₹X — show QR**, then *Payment received* behind a confirm — it is
  behind one because a mis-tap at a doorway tells a customer their payment is in, and
  the shop cannot take that message back.

In practice the shop's own UPI app notifies them the moment money lands, so this human
step costs seconds. It is the gateway's job done by a person.

## If the shop's UPI ID changes

Three places, and none of them update each other:

1. Admin → UPI settings (drives the app and the rider's QR).
2. `brand-tools/make-rider-upi-card.js` → rerun and **reprint** the rider's card.
3. Any printed card already in a customer's hands is simply wrong. Nothing can fix that.
