# Print-ready files

Things meant for a printer, not for the website. Kept apart from `public/brand/` so the
folder you hand to a print shop contains only what they need.

| File | What it is |
| --- | --- |
| `shop-card-front.png` | Card front — QR to the site, three steps, the shop's number |
| `shop-card-back.png` | Card back — the ironing prices |

## What to tell the print shop

> Visiting card size, 3.5 × 2 inches. 300 dpi, 3 mm bleed, double sided.

The files are 1120 × 670 px, which is the 1050 × 600 trim plus that bleed. They will
cut into it, so nothing that matters sits near the edge.

Matte or soft-touch lamination survives a damp laundry bag better than gloss.

## Before printing a hundred

**Scan the QR with a phone** and check it opens the site. A card is the one thing you
cannot fix after the fact.

## Changing them

The phone number and the prices are written into `brand-tools/make-shop-card.js`, not
into the images. Edit there and regenerate:

```bash
cd brand-tools
npm install     # first time only
node make-shop-card.js
```

It fetches the QR from `api.qrserver.com`, so it needs a connection.

---

## The shop poster

`shop-poster-a3.png` — for the wall, the shutter or the counter.

> A3, 297 × 420 mm. 300 dpi, 3 mm bleed.

Built to be read from two or three metres by someone walking past, so it carries one
message and one action. The three prices are headline rates only: a poster that lists
all eighteen items is a price board, and nobody reads a price board from across the
road.

If the shop wants a larger flex banner, give the printer this same file and ask them to
scale it — the artwork is flat colour and type, so it enlarges without falling apart.

---

## The rider's payment card

`rider-upi-card.png` — the one the rider holds up at the door.

> 4 × 6 inches. 300 dpi, 3 mm bleed. **Matt lamination** — it gets handled every day.

Print a few. One lives in the delivery bag, one stays at the shop counter.

### Why it exists

Every way of opening a UPI app *from inside the app* has a phone it fails on. A `upi://`
link goes to whichever app claimed the scheme, and on a real iPhone that opened an app
which then failed outright — leaving a customer who reasonably concluded PressGo was
broken. A printed code avoids the question entirely: the customer scans it with the app
they already use, and no scheme handler is involved at any point. It behaves the same on
every phone.

### The amount is deliberately not in the code

One card has to serve every order, so the customer types the figure. **The rider must say
the amount out loud** — the card says to type what the rider tells you, and that only
works if he tells them.

After paying, the customer shows the rider their confirmation, and the rider taps
**Mark Paid** on the order in the app. That sends the customer an SMS and a notification.

### If the shop's UPI ID ever changes

This card will be wrong, and nothing will warn you — the admin panel does not reach into
printed paper. The address is written into `brand-tools/make-rider-upi-card.js`. Edit it
there and regenerate:

```bash
cd brand-tools
npm install     # first time only
node make-rider-upi-card.js
```

The script refuses to write a card whose address is malformed, refuses one whose QR came
back too small to print sharply, and **decodes the finished artwork** to confirm the code
really carries the intended address. It still prints `Scan the written file yourself
before printing a stack of them` — do that too. This one moves money.
