// The card that goes in the bag.
//
// A shop with no Play Store listing has one way to get a customer onto the app: put it
// in their hand with the clean clothes. So this is a visiting card at the size every
// Indian print shop already quotes for — 3.5 x 2 inches, 300dpi, with 3mm bleed — and
// it is built around the QR rather than around the logo. The customer is standing at
// their door holding a bag; they will scan or they will not, and nothing else on the
// card changes that.
//
// Front: scan, three steps, his number. Back: his price list, so the card is worth
// keeping on the fridge even by someone who never scans it.
//
//   node make-shop-card.js
//     → shop-card-front.png
//     → shop-card-back.png
//
// Needs sharp, installed in this folder (see README) — not an app dependency.
const sharp = require('sharp');

const OUT = 'C:/Users/shant/Demo/ironing-app/public/marketing/print';

// 3.5" x 2" at 300dpi, plus 3mm bleed all round. Printers trim into the bleed, so
// nothing that must survive goes within ~5mm (59px) of the trim edge.
const DPI = 300;
const MM = DPI / 25.4;
const BLEED = Math.round(3 * MM);          // 35px
const TRIM_W = Math.round(3.5 * DPI);      // 1050
const TRIM_H = Math.round(2.0 * DPI);      // 600
const W = TRIM_W + BLEED * 2;              // 1120
const H = TRIM_H + BLEED * 2;              // 670
const SAFE = BLEED + Math.round(5 * MM);   // 94px in from the artwork edge

const SANS = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";

const SHOP_PHONE = '99644 66253';
const SITE = 'pressgo.co.in';

const GRAD = `
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="#1E3A8A"/>
    <stop offset="55%" stop-color="#0E7490"/>
    <stop offset="100%" stop-color="#0F766E"/>
  </linearGradient>`;

// The same hanger-and-steam glyph as the app icon, authored in a 48x40 box.
const hanger = (scale, cx, cy, sw, colour = '#FFFFFF') => `
  <g transform="translate(${cx - 24 * scale}, ${cy - 20 * scale}) scale(${scale})" fill="none"
     stroke="${colour}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">
    <path d="M32 8c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke-width="${sw - 0.5}" opacity="0.9"/>
    <path d="M36 6c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke-width="${sw - 0.5}" opacity="0.9"/>
    <circle cx="24" cy="9" r="2"/>
    <path d="M24 11v3"/>
    <path d="M24 14 L9 27a2.5 2.5 0 0 0 1.5 4.5h27a2.5 2.5 0 0 0 1.5-4.5L24 14Z"/>
    <path d="M14.5 34h19"/>
  </g>`;

const text = (x, y, s, { size, weight = 600, family = SANS, fill = '#FFFFFF', opacity = 1, anchor = 'start', spacing = 0 }) =>
  `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${weight}"
     fill="${fill}" opacity="${opacity}" text-anchor="${anchor}" letter-spacing="${spacing}">${s}</text>`;

// --- front -----------------------------------------------------------------
// The QR sits right, big, on its own white tile: a code printed over a gradient is a
// code that half the phones in the building will refuse to read.
// The label lives inside the white tile with the code. Set on the gradient it was teal
// on teal and effectively invisible, which is a poor fate for the one instruction the
// card exists to give.
const QR_BOX = 340;
const QR_PAD = 18;
const QR_LABEL = 46;
const TILE_W = QR_BOX + QR_PAD * 2;
const TILE_H = QR_BOX + QR_PAD * 2 + QR_LABEL;
const TILE_X = W - SAFE - TILE_W;
const TILE_Y = Math.round((H - TILE_H) / 2);
const QR_X = TILE_X + QR_PAD;
const QR_Y = TILE_Y + QR_PAD;

function front() {
  const steps = ['Scan this code', 'Pick your clothes', 'We collect and return'];
  const stepRows = steps.map((s, i) => {
    const y = 330 + i * 54;
    return `<circle cx="${SAFE + 13}" cy="${y - 9}" r="13" fill="#FFFFFF" opacity="0.16"/>` +
      text(SAFE + 13, y - 3, String(i + 1), { size: 19, weight: 800, anchor: 'middle', opacity: 0.95 }) +
      text(SAFE + 40, y, s, { size: 26, weight: 500, opacity: 0.93 });
  }).join('');

  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <defs>${GRAD}</defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    ${hanger(2.4, SAFE + 26, SAFE + 26, 2.4)}
    ${text(SAFE + 70, SAFE + 38, 'PressGo', { size: 54, weight: 700, family: SERIF, spacing: -1 })}
    ${text(SAFE, 232, 'Ironing &amp; laundry,', { size: 34, weight: 600, opacity: 0.95 })}
    ${text(SAFE, 272, 'collected from your door.', { size: 34, weight: 600, opacity: 0.95 })}
    ${stepRows}
    ${text(SAFE, H - SAFE - 26, SITE, { size: 27, weight: 700, opacity: 0.92 })}
    ${text(SAFE, H - SAFE + 8, SHOP_PHONE, { size: 31, weight: 800 })}

    <rect x="${TILE_X}" y="${TILE_Y}" width="${TILE_W}" height="${TILE_H}" rx="26" fill="#FFFFFF"/>
    <image x="${QR_X}" y="${QR_Y}" width="${QR_BOX}" height="${QR_BOX}" href="QR_DATA_URI"/>
    ${text(TILE_X + TILE_W / 2, QR_Y + QR_BOX + 34, 'SCAN TO ORDER', { size: 21, weight: 800, anchor: 'middle', fill: '#0E7490', spacing: 1.8 })}
  </svg>`;
}

// --- back ------------------------------------------------------------------
// His board, so the card earns a place on the fridge whether or not they ever scan it.
// The ironing rates people ask for most, read from the live catalogue at build time so
// the card in someone's bag cannot contradict the app they order from. Named garments
// here rather than a starting price per service: this card is read by somebody who
// already uses the shop and wants to know what their own washing costs.
const IRONING_ROWS = [
  ['Shirt, pant', ['Shirt']],
  ['Kurta, pyjama', ['Kurta & Pyjama']],
  ['Ladies dress', ['Ladies Dress']],
  ['Ladies long top', ['Ladies Long Top']],
  ['Saree', ['Saree']],
  ['Bed cover', ['Bed Cover']],
];

async function livePrices() {
  const res = await fetch(`https://${SITE}/api/prices`);
  if (!res.ok) throw new Error(`the catalogue answered ${res.status} — card not written`);
  const rows = (await res.json()).filter(r => r.category !== 'system');

  const priceOf = (name, service) => {
    const hit = rows.find(r => r.item_name === name && r.service_type === service);
    return hit ? Number(hit.price) : null;
  };
  const floorOf = (service) => {
    const p = rows.filter(r => r.service_type === service).map(r => Number(r.price));
    return p.length ? Math.min(...p) : null;
  };

  const listed = IRONING_ROWS
    .map(([label, [item]]) => {
      const price = priceOf(item, 'Ironing');
      return price === null ? null : [label, `₹${price}`];
    })
    .filter(Boolean);

  // What the other two services start at, so the card never says "ask for rates" —
  // which is the line that makes somebody ring instead of ordering.
  const wash = floorOf('Laundry');
  const dry = floorOf('Dry Cleaning');
  const footer = [
    // &amp; not &: this string is dropped straight into SVG, and a bare ampersand is a
    // parse error that kills the whole render.
    wash !== null ? `Wash &amp; iron from ₹${wash}` : null,
    dry !== null ? `Dry cleaning from ₹${dry}` : null,
  ].filter(Boolean).join('  ·  ');

  return { listed, footer };
}

function back({ listed, footer }) {
  const rows = listed.map(([item, price], i) => {
    const y = 236 + i * 52;
    return text(SAFE, y, item, { size: 27, weight: 500, fill: '#1F2937', opacity: 0.9 }) +
      text(W - SAFE, y, price, { size: 28, weight: 800, fill: '#0E7490', anchor: 'end' }) +
      (i < listed.length - 1
        ? `<rect x="${SAFE}" y="${y + 16}" width="${W - SAFE * 2}" height="1.5" fill="#1F2937" opacity="0.1"/>`
        : '');
  }).join('');

  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <defs>${GRAD}</defs>
    <rect width="${W}" height="${H}" fill="#FFFFFF"/>
    <rect x="0" y="0" width="${W}" height="118" fill="url(#g)"/>
    ${hanger(1.7, SAFE + 18, 62, 2.6)}
    ${text(SAFE + 54, 74, 'Ironing, per piece', { size: 38, weight: 700, family: SERIF })}
    ${rows}
    ${text(SAFE, H - SAFE - 30, footer, { size: 22, weight: 600, fill: '#0E7490', opacity: 0.95 })}
    ${text(SAFE, H - SAFE + 4, 'Full price list on the app', { size: 20, weight: 500, fill: '#1F2937', opacity: 0.55 })}
    ${text(W - SAFE, H - SAFE - 4, SHOP_PHONE, { size: 24, weight: 800, fill: '#0E7490', anchor: 'end' })}
  </svg>`;
}

(async () => {
  // Fetched rather than drawn: a QR has error correction and alignment rules that are
  // not worth reimplementing, and this is the same service the app's UPI QR already
  // uses. Asked for at well over the printed size so the modules stay crisp at 300dpi.
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=1000x1000&margin=0&ecc=M&data=${encodeURIComponent('https://' + SITE)}`;
  const res = await fetch(qrUrl);
  if (!res.ok) throw new Error(`QR service returned ${res.status} — card not written`);
  const qrPng = Buffer.from(await res.arrayBuffer());
  const qrUri = `data:image/png;base64,${qrPng.toString('base64')}`;

  const write = async (name, svg) => {
    const file = `${OUT}/${name}.png`;
    await sharp(Buffer.from(svg)).png().toFile(file);
    const { width, height } = await sharp(file).metadata();
    console.log(`written: ${name}.png · ${width}x${height}px · ${(width / DPI).toFixed(2)}x${(height / DPI).toFixed(2)}in with ${BLEED}px bleed`);
  };

  await write('shop-card-front', front().replace('QR_DATA_URI', qrUri));
  const prices = await livePrices();
  console.log('from the live catalogue: ' + prices.listed.map(([l, p]) => `${l} ${p}`).join(' · '));
  await write('shop-card-back', back(prices));
  console.log(`\nTrim size ${TRIM_W}x${TRIM_H}px (3.5x2in). Tell the printer: 300dpi, 3mm bleed, double sided.`);
})().catch(e => { console.error(e.message); process.exit(1); });
