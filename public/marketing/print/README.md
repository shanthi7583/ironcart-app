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
