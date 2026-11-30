// The poster for the shop wall or shutter.
//
// Read from two or three metres by someone walking past, so it carries one message and
// one action: you can order this from your phone, here is the code. Everything else —
// the prices, the number — is for whoever has already stopped.
//
// A3 at 300dpi with 3mm bleed, which is the size every print shop in India quotes for
// without being asked twice.
//
//   node make-shop-poster.js  →  ../public/print/shop-poster-a3.png
//
// Needs sharp (installed in this folder) and a connection, for the QR.
const sharp = require('sharp');

const OUT = 'C:/Users/shant/Demo/ironing-app/public/marketing/print';

const DPI = 300;
const MM = DPI / 25.4;
const BLEED = Math.round(3 * MM);              // 35px
const TRIM_W = Math.round(297 * MM);           // A3 portrait
const TRIM_H = Math.round(420 * MM);
const W = TRIM_W + BLEED * 2;
const H = TRIM_H + BLEED * 2;
const SAFE = BLEED + Math.round(10 * MM);      // keep content 10mm clear of the trim

const SANS = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";

const SHOP_PHONE = '99644 66253';
const SITE = 'pressgo.co.in';

// One starting price per service, read from the live catalogue so the wall can never
// disagree with the app.
//
// It used to name garments instead — "Shirt ₹10", "Saree ₹50". That reads as if ten
// rupees washes a shirt, when ten rupees irons one, washing is thirty and dry cleaning
// a hundred and twenty-five. Somebody walks in expecting a ten-rupee wash and the shop
// has an argument it never agreed to. A floor price per service cannot be misread the
// same way.
const SERVICE_LABELS = [
  ['Ironing', 'Ironing'],
  ['Laundry', 'Wash &amp; iron'],
  ['Dry Cleaning', 'Dry cleaning'],
];

async function startingPrices() {
  const res = await fetch(`https://${SITE}/api/prices`);
  if (!res.ok) throw new Error(`the catalogue answered ${res.status} — poster not written`);
  const rows = (await res.json()).filter(r => r.category !== 'system');

  return SERVICE_LABELS.map(([service, label]) => {
    const prices = rows.filter(r => r.service_type === service).map(r => Number(r.price));
    if (prices.length === 0) return null;   // a service the shop does not offer
    return [label, `from ₹${Math.min(...prices)}`];
  }).filter(Boolean);
}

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

const MID = W / 2;

// The QR is the point of the poster, so it gets the middle third and a white field —
// a code printed over a gradient is a code half the phones in the building refuse.
const QR = 1560;
const PAD = 90;
const TILE = QR + PAD * 2 + 150;
const TILE_X = MID - TILE / 2;
const TILE_Y = 1760;

function poster(prices) {
  const priceRows = prices.map(([item, price], i) => {
    const y = 3900 + i * 150;
    return text(SAFE + 120, y, item, { size: 108, weight: 500, anchor: 'start', opacity: 0.92 }) +
      text(W - SAFE - 120, y, price, { size: 118, weight: 800, anchor: 'end' });
  }).join('');

  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="0.6" y2="1">
        <stop offset="0%" stop-color="#1E3A8A"/>
        <stop offset="55%" stop-color="#0E7490"/>
        <stop offset="100%" stop-color="#0F766E"/>
      </linearGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>

    <!-- Glyph and wordmark centred as one lockup. Positioning them independently about
         the midline put the hanger straight through the P. -->
    ${hanger(7.6, MID - 420, 420, 2.3)}
    ${text(MID - 177, 480, 'PressGo', { size: 215, weight: 700, family: SERIF, spacing: -3, anchor: 'start' })}
    ${text(MID, 620, 'IRONING · LAUNDRY · DRY CLEANING', { size: 72, weight: 700, opacity: 0.75, spacing: 7 })}

    ${text(MID, 1040, 'Order from', { size: 265, weight: 700, family: SERIF })}
    ${text(MID, 1310, 'your phone', { size: 265, weight: 700, family: SERIF })}
    ${text(MID, 1510, 'Collected and returned to your door', { size: 102, weight: 600, opacity: 0.9 })}

    <rect x="${TILE_X}" y="${TILE_Y}" width="${TILE}" height="${TILE}" rx="80" fill="#FFFFFF"/>
    <image x="${MID - QR / 2}" y="${TILE_Y + PAD}" width="${QR}" height="${QR}" href="QR_DATA_URI"/>
    ${text(MID, TILE_Y + PAD + QR + 135, 'SCAN TO ORDER', { size: 100, weight: 800, fill: '#0E7490', spacing: 8 })}

    <rect x="${SAFE}" y="3700" width="${W - SAFE * 2}" height="3" fill="#FFFFFF" opacity="0.25"/>
    ${priceRows}
    ${text(MID, 4370, 'Full price list on the app · 18 items', { size: 76, weight: 500, opacity: 0.72 })}

    <rect x="${SAFE}" y="4530" width="${W - SAFE * 2}" height="3" fill="#FFFFFF" opacity="0.25"/>
    ${text(MID, 4740, SHOP_PHONE, { size: 200, weight: 800 })}
    ${text(MID, 4870, SITE, { size: 86, weight: 600, opacity: 0.8 })}
  </svg>`;
}

(async () => {
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=1000x1000&margin=0&ecc=M&data=${encodeURIComponent('https://' + SITE)}`;
  const res = await fetch(qrUrl);
  if (!res.ok) throw new Error(`QR service returned ${res.status} — poster not written`);
  const qrUri = `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;

  const file = `${OUT}/shop-poster-a3.png`;
  const prices = await startingPrices();
  console.log('from the live catalogue: ' + prices.map(([l, p]) => `${l} ${p}`).join(' · '));

  await sharp(Buffer.from(poster(prices).replace('QR_DATA_URI', qrUri)))
    .png({ compressionLevel: 9 })
    .toFile(file);

  const { width, height, size } = await sharp(file).metadata();
  console.log(`written: shop-poster-a3.png · ${width}x${height}px · A3 at ${DPI}dpi with ${BLEED}px bleed · ${(size / 1048576).toFixed(1)} MB`);
  console.log(`Trim ${TRIM_W}x${TRIM_H}px (297x420mm). Tell the printer: A3, 300dpi, 3mm bleed.`);
})().catch(e => { console.error(e.message); process.exit(1); });
