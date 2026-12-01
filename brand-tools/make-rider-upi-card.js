// The card the rider holds up at the door.
//
// Every deep-link route into a UPI app has a phone it fails on. A upi:// link lands in
// whichever app claimed the scheme, and on iOS that is a gamble that was actually lost
// on a real iPhone. A printed code sidesteps the whole problem: the customer scans it
// with the app they already use and trust, on their own terms, and no scheme handler is
// involved at any point. It works identically on iPhone and Android.
//
// The amount is deliberately NOT in this code. One printed card has to serve every
// order, so the customer types the figure — which is why the card says so in as many
// words, and why the rider should say the amount out loud rather than assume.
//
//   node make-rider-upi-card.js  →  ../public/marketing/print/rider-upi-card.png
//
// 4x6in at 300dpi with 3mm bleed: a standard Indian print size, meant to be laminated
// and kept in the delivery bag. Needs sharp, installed in this folder (see README).
const sharp = require('sharp');

const OUT = 'C:/Users/shant/Demo/ironing-app/public/marketing/print';

// Hardcoded, not fetched: the app gates upi_details out of the public /api/prices
// response, so there is no unauthenticated endpoint to read this from. The consequence
// is that changing the UPI ID in the admin panel does NOT update this card — it has to
// be re-run and reprinted.
//
// This is PressGo's own address, not the ironing shop's. PressGo takes the payment and
// pays the shop for the work, so the customer's money belongs here. Having direct UPI
// land in one account while Cashfree settles to another would split one business's
// takings across two people depending on which button the customer pressed.
//
// PAYEE must match the name the bank holds against this address, because some banks
// refuse a payment whose payee name disagrees and it fails at the moment of sending.
// Send a rupee to it and read the name back before printing a stack of these.
const VPA = 'shanthi.jayaraman7@okaxis';
const PAYEE = 'SHANTHI JAYARAMAN';
const SHOP_PHONE = '99644 66253';

// The same shape the server accepts, because a printed QR carrying a malformed or
// mistyped address is money leaving a customer's account towards nobody, discovered
// after a hundred cards have been printed.
const VPA_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,255}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
if (!VPA_RE.test(VPA)) throw new Error(`refusing to print: "${VPA}" is not a valid UPI address`);
if (!PAYEE.trim()) throw new Error('refusing to print: payee name is empty, and pn is mandatory');

// pa unencoded — percent-encoding the @ breaks the naive parsers in some apps.
// No am= : see the note at the top about one card serving every order.
const PAY_URI = `upi://pay?pa=${VPA}&pn=${encodeURIComponent(PAYEE)}&cu=INR`;

const DPI = 300;
const MM = DPI / 25.4;
const BLEED = Math.round(3 * MM);            // 35px
const TRIM_W = 4 * DPI;                      // 1200
const TRIM_H = 6 * DPI;                      // 1800
const W = TRIM_W + BLEED * 2;                // 1270
const H = TRIM_H + BLEED * 2;                // 1870
const SAFE = BLEED + Math.round(5 * MM);     // 94px in from the artwork edge
const MID = W / 2;

const SANS = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";

const hanger = (scale, cx, cy, sw) => `
  <g transform="translate(${cx - 24 * scale}, ${cy - 20 * scale}) scale(${scale})" fill="none"
     stroke="#FFFFFF" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">
    <path d="M32 8c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke-width="${sw - 0.4}" opacity="0.9"/>
    <path d="M36 6c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke-width="${sw - 0.4}" opacity="0.9"/>
    <circle cx="24" cy="9" r="2"/>
    <path d="M24 11v3"/>
    <path d="M24 14 L9 27a2.5 2.5 0 0 0 1.5 4.5h27a2.5 2.5 0 0 0 1.5-4.5L24 14Z"/>
    <path d="M14.5 34h19"/>
  </g>`;

const text = (x, y, s, { size, weight = 600, family = SANS, fill = '#FFFFFF', opacity = 1, anchor = 'middle', spacing = 0 }) =>
  `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${weight}"
     fill="${fill}" opacity="${opacity}" text-anchor="${anchor}" letter-spacing="${spacing}">${s}</text>`;

// The code gets a white field of its own. A QR printed over a gradient is a QR that a
// fair share of phones refuse to read, and this one is the entire point of the card.
const QR = 680;
const PAD = 55;
const LABEL = 80;
const TILE_W = QR + PAD * 2;
const TILE_H = QR + PAD * 2 + LABEL;
const TILE_X = MID - TILE_W / 2;
const TILE_Y = 560;

function card() {
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="0.6" y2="1">
        <stop offset="0%" stop-color="#1E3A8A"/>
        <stop offset="55%" stop-color="#0E7490"/>
        <stop offset="100%" stop-color="#0F766E"/>
      </linearGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>

    <!-- Glyph and wordmark placed as one lockup; positioning them independently about
         the midline runs the hanger through the P. -->
    ${hanger(2.7, 462, 196, 2.3)}
    ${text(MID + 48, 218, 'PressGo', { size: 86, weight: 700, family: SERIF, spacing: -1.5 })}
    ${text(MID, 302, 'PAY BY UPI', { size: 42, weight: 700, opacity: 0.72, spacing: 7 })}

    ${text(MID, 452, 'Scan to pay', { size: 126, weight: 700, family: SERIF })}
    ${text(MID, 514, 'with PhonePe, Google Pay, Paytm or any UPI app', { size: 32, weight: 500, opacity: 0.88 })}

    <rect x="${TILE_X}" y="${TILE_Y}" width="${TILE_W}" height="${TILE_H}" rx="46" fill="#FFFFFF"/>
    <image x="${TILE_X + PAD}" y="${TILE_Y + PAD}" width="${QR}" height="${QR}" href="QR_DATA_URI"/>
    ${text(MID, TILE_Y + PAD + QR + 58, PAYEE, { size: 46, weight: 800, fill: '#0E7490', spacing: 1.5 })}

    <!-- The address in plain text as well. Somebody whose camera will not focus, or
         whose scanner is being difficult at a dark doorway, can still type this. -->
    ${text(MID, TILE_Y + TILE_H + 78, VPA, { size: 44, weight: 700, opacity: 0.95 })}

    <rect x="${SAFE + 60}" y="${TILE_Y + TILE_H + 128}" width="${W - (SAFE + 60) * 2}" height="3" fill="#FFFFFF" opacity="0.28"/>

    <!-- The one instruction the open-amount code makes necessary. -->
    ${text(MID, TILE_Y + TILE_H + 206, 'Type the amount the rider tells you.', { size: 42, weight: 700 })}
    ${text(MID, TILE_Y + TILE_H + 262, 'Then show the rider your payment confirmation.', { size: 32, weight: 500, opacity: 0.85 })}

    ${text(MID, H - SAFE - 4, `Shop ${SHOP_PHONE}`, { size: 40, weight: 800, opacity: 0.9 })}
  </svg>`;
}

(async () => {
  // 1000x1000 is this service's ceiling. Asking for more does not fail — it quietly
  // serves the 250px default instead, which upscaled to the printed size is a blurred
  // code and a stack of cards that scan badly at a dark doorway. So: ask for exactly
  // the maximum, then refuse anything smaller than the size it will be printed at.
  // margin=0 because the white tile already gives the scanner its quiet zone, and
  // ecc=M to match the app's own QR.
  const QR_REQUEST = 1000;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=${QR_REQUEST}x${QR_REQUEST}&margin=0&ecc=M&data=${encodeURIComponent(PAY_URI)}`;
  const res = await fetch(qrUrl);
  if (!res.ok) throw new Error(`QR service returned ${res.status} — card not written`);
  const qrPng = Buffer.from(await res.arrayBuffer());

  // Confirm what came back is actually an image before it is embedded, rather than an
  // error page the printer would discover as a grey rectangle.
  const qrMeta = await sharp(qrPng).metadata();
  if (qrMeta.format !== 'png' || !qrMeta.width) throw new Error('QR service did not return a PNG — card not written');
  if (qrMeta.width < QR) {
    throw new Error(
      `QR came back ${qrMeta.width}px but prints at ${QR}px — it would be upscaled and ` +
      `scan poorly. Card not written.`
    );
  }

  const file = `${OUT}/rider-upi-card.png`;
  const svg = card().replace('QR_DATA_URI', `data:image/png;base64,${qrPng.toString('base64')}`);
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(file);

  // Read the code back out of the finished artwork.
  //
  // Everything above only proves the right string was sent to the QR service. This
  // proves the right string is in the file that goes to the printer — through the
  // service, the base64 embed, the SVG render and the PNG encode. A card carrying the
  // wrong address is a customer's money sent to a stranger, discovered after a hundred
  // of them are laminated, so it is worth decoding rather than assuming.
  const { data, info } = await sharp(file)
    .extract({ left: TILE_X + PAD, top: TILE_Y + PAD, width: QR, height: QR })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const decoded = require('jsqr')(new Uint8ClampedArray(data), info.width, info.height);
  if (!decoded) throw new Error('the QR in the finished card could not be read back — card is suspect');
  if (decoded.data !== PAY_URI) {
    throw new Error(`the card's QR decodes to "${decoded.data}", not "${PAY_URI}" — card is wrong`);
  }
  console.log(`decoded back from the artwork: ${decoded.data}`);
  console.log(`  matches intended payment URI: yes`);
  console.log();

  const { width, height } = await sharp(file).metadata();
  // From the filesystem, not sharp's metadata: `size` is only populated when sharp
  // read from a buffer, so reading it off a file gives NaN.
  const bytes = require('fs').statSync(file).size;
  console.log(`QR encodes : ${PAY_URI}`);
  console.log(`  payee    : ${PAYEE}`);
  console.log(`  amount   : open — the customer types it`);
  console.log(`  source QR: ${qrMeta.width}x${qrMeta.height} ${qrMeta.format}, printed at ${QR}px`);
  console.log();
  console.log(`written: rider-upi-card.png · ${width}x${height}px · ${(width / DPI).toFixed(0)}x${(height / DPI).toFixed(0)}in at ${DPI}dpi with ${BLEED}px bleed · ${(bytes / 1048576).toFixed(2)} MB`);
  console.log(`Trim ${TRIM_W}x${TRIM_H}px (4x6in). Tell the printer: 4x6 inch, 300dpi, 3mm bleed, matt lamination.`);
  console.log();
  console.log('Scan the written file yourself before printing a stack of them.');
})().catch(e => { console.error(e.message); process.exit(1); });
