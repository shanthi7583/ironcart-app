import { useState, useEffect, useRef } from 'react'
import {
  Plus, Minus, Clock, Check, MapPin,
  TrendingUp, Users, Smartphone,
  ChevronRight, ShoppingBag,
  FileText, CreditCard, ArrowLeft, Settings,
  Bell, HelpCircle, LogOut, Eye, RefreshCw, Key, Star, Navigation, Wallet, X, Phone, Gift, Landmark, Truck, User, Sparkles,
  MessageCircle
} from 'lucide-react'
import { auth as firebaseAuth, RecaptchaVerifier } from './firebaseConfig'
import { signInWithPhoneNumber, type ConfirmationResult } from 'firebase/auth'
import { load as loadCashfree } from '@cashfreepayments/cashfree-js'
import { Upi, nativeUpiReady } from './upi-native'
import { Capacitor } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { FirebaseAuthentication } from '@capacitor-firebase/authentication'
import { PushNotifications } from '@capacitor/push-notifications'
import LandingPage from './LandingPage'

// The SDK's load() re-fetches/re-initializes Cashfree's checkout script, so this
// caches one instance per mode instead of reloading it on every checkout attempt.
let cashfreeInstancePromise: ReturnType<typeof loadCashfree> | null = null;
let cashfreeInstanceMode: 'sandbox' | 'production' | null = null;
function getCashfreeInstance(mode: 'sandbox' | 'production') {
  if (!cashfreeInstancePromise || cashfreeInstanceMode !== mode) {
    cashfreeInstanceMode = mode;
    cashfreeInstancePromise = loadCashfree({ mode });
  }
  return cashfreeInstancePromise;
}

// Define interfaces
interface GarmentItem {
  name: string;
  price: number;
  category: string;
  serviceType?: string;
  icon?: string;
}

interface OrderItem {
  name: string;
  qty: number;
  price: number;
}

interface AddressInfo {
  id: string;
  label: string;
  fullAddress: string;
}

interface CustomerProfile {
  phone: string;
  name: string;
  email?: string;
  password?: string;
  walletBalance?: number;
  subscriptionQuota?: number;
  activePlan?: string;
  apartmentNo: string;
  address: string;
  addresses?: AddressInfo[];
  referralCode?: string;
  referredBy?: string;
}

interface Order {
  id: string;
  invoiceNo: string;
  customerName: string;
  customerPhone: string;
  apartmentNo: string;
  address: string;
  pickupDate: string;
  pickupTime: string;
  speed: 'Normal' | 'Express' | 'Urgent';
  service: string;
  items: OrderItem[];
  subtotal: number;
  discount: number;
  markup: number;
  tax: number;
  total: number;
  couponApplied: string;
  status: 'Placed' | 'Picked Up' | 'Ironing' | 'Ready' | 'Delivered' | 'Cancelled';
  paymentStatus: 'Pending' | 'Paid';
  paymentMethod: string;
  specialInstructions: string;
  cancelReason?: string;
  createdAt: string;
  // Set by staff while an order is in flight, so the customer can see who is bringing
  // it back and roughly when instead of ringing to ask. Optional: absent on every
  // order placed before this existed.
  riderName?: string;
  riderPhone?: string;
  eta?: string;
  // How many bags the order was collected in. 0 or absent means nobody has counted
  // yet — on every order placed before bag tagging existed, and on new ones until the
  // rider records it at the door.
  bagCount?: number;
}

// The two moments worth messaging a customer about: their clothes have left the house,
// and they can expect them back. The rest they can see on their tracking screen.
//
// This is a link somebody taps, not a window the code opens. Opening one from a status
// handler is a pop-up as far as a phone browser is concerned, and most block it without
// saying so — which is why pressing Mark Picked appeared to do nothing on a phone. A
// real link also means a missed message can still be sent five minutes later.
const WHATSAPP_AT: Record<string, (o: Order) => string> = {
  'Picked Up': o => `Hello ${o.customerName}, your garments for order *${o.id}* have been Picked Up! 🛵💨`,
  'Ready': o => `Great news ${o.customerName}! Your order *${o.id}* is Ready for delivery. 🎉`,
};

const whatsappLink = (o: Order) => {
  const compose = WHATSAPP_AT[o.status];
  if (!compose || !o.customerPhone) return null;
  return `https://wa.me/91${o.customerPhone}?text=${encodeURIComponent(compose(o))}`;
};

// A UPI intent needs the payee's address AND their name — NPCI treats both as
// mandatory, and an app handed only an address will happily resolve it, show whose it
// is, and then refuse to pay.
//
// Which is what happened. The QR's URL dropped the UPI string into a `data=` parameter
// without encoding it, so the & before `pn` ended that parameter and handed pn and cu to
// the QR service as settings of its own. Every code the shop ever showed a customer
// carried the address alone. The address looked right, the name came back right, and the
// payment failed with "something went wrong" — the hardest kind of bug to see, because
// the part you can check is the part that works.
// The address goes in raw. Percent-encoding it turns the @ into %40, and a UPI app that
// reads the parameter literally — most of them do — is handed "9964466253%40ybl", which
// is not an address at all. Only the payee name is encoded, because that one can carry
// spaces. Everything else here is already URL-safe.
const upiPayUri = (vpa: string, payee?: string, amount?: number) => {
  // The amount belongs in the intent. Without it the customer has to read the total off
  // one screen and type it into another, which is a step, and a chance to type the wrong
  // number into the one field nobody checks afterwards.
  const am = Number(amount) > 0 ? `&am=${Number(amount).toFixed(2)}` : '';
  return `upi://pay?pa=${vpa.trim()}&pn=${encodeURIComponent((payee || '').trim() || 'PressGo')}${am}&cu=INR`;
};

const upiQrSrc = (vpa: string, size: number, payee?: string, amount?: number) =>
  `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(upiPayUri(vpa, payee, amount))}`;

// Which app the payment is handed to.
//
// A plain upi:// link goes to whichever app the phone has set as default for that
// scheme. On some phones that is WhatsApp Pay, which fails with "something went wrong"
// and no indication that the address was fine and only the app was wrong — so the
// customer concludes the app is broken, which is a fair conclusion from what they saw.
//
// Android Chrome can name the target: an intent:// URL carries a package, and Chrome
// launches that package. Documented at developer.chrome.com/docs/android/intents, and
// it is the same shape every Indian gateway uses for UPI intent. It must be triggered
// by a real tap — Chrome refuses one fired from a timer.
//
// Deliberately no S.browser_fallback_url: the cart lives in React state and is not
// persisted, so sending Chrome back to this page would hand the customer an empty
// basket. A tap that does nothing is better than a tap that quietly discards an order.
const UPI_APPS = [
  { label: 'PhonePe', pkg: 'com.phonepe.app' },
  { label: 'Google Pay', pkg: 'com.google.android.apps.nbu.paisa.user' },
  { label: 'Paytm', pkg: 'net.one97.paytm' },
] as const;

// Capacitor's WebView is excluded too: a custom scheme there is the native layer's
// business, not a link's, and it is untested — so those builds get the copy route.
const canPickUpiApp = () =>
  /android/i.test(navigator.userAgent) && !Capacitor.isNativePlatform();

const upiAppUri = (pkg: string, vpa: string, payee?: string, amount?: number) =>
  `intent://${upiPayUri(vpa, payee, amount).replace(/^upi:\/\//, '')}#Intent;scheme=upi;package=${pkg};end`;

// The basket, kept on the phone.
//
// Paying by UPI means leaving the browser entirely, and a phone short on memory is free
// to discard the page while the customer is in their payment app. Without this they come
// back to an empty basket having already paid: the money has reached the shop, no order
// exists, and nothing in the app knows to look. It is the worst outcome on the checkout
// screen, and it gets likelier the longer the payment takes.
//
// Only the basket itself. Name, phone and address come from the signed-in customer, and
// nothing here is worth keeping beyond a day — somebody returning on Thursday to
// Monday's half-finished order wants a fresh start, not a surprise.
const BASKET_KEY = 'pressgo_basket';
const BASKET_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type SavedBasket = {
  items: { [key: string]: number };
  service: 'Ironing' | 'Dry Cleaning' | 'Laundry';
  speed: 'Normal' | 'Express' | 'Urgent';
  notes: string;
};

// Read once, at load. Every field is checked rather than trusted: this is the only place
// where data the page did not create this session becomes React state, and a value that
// came back wrong — hand-edited, half-written, left by an older build — must not take the
// checkout screen down with it.
const savedBasket: SavedBasket | null = (() => {
  try {
    const raw = localStorage.getItem(BASKET_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return null;
    if (typeof saved.at !== 'number' || Date.now() - saved.at > BASKET_MAX_AGE_MS) return null;

    const items: { [key: string]: number } = {};
    for (const [k, v] of Object.entries(saved.items || {})) {
      // Unknown garments are dropped by buildCartItems against the live catalogue, so
      // only the shape has to hold up here.
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) items[k] = Math.min(Math.floor(v), 99);
    }
    if (Object.keys(items).length === 0) return null;

    const service = ['Ironing', 'Dry Cleaning', 'Laundry'].includes(saved.service) ? saved.service : 'Ironing';
    const speed = ['Normal', 'Express', 'Urgent'].includes(saved.speed) ? saved.speed : 'Normal';
    return { items, service, speed, notes: typeof saved.notes === 'string' ? saved.notes.slice(0, 500) : '' };
  } catch {
    // A private window, blocked site data, or storage that is simply full. The checkout
    // works without this; it just gets no second chance.
    return null;
  }
})();

// The number written on a physical bag tag. ORD-481920 collected in three bags is
// tagged 481920-1, 481920-2, 481920-3: the stem says whose it is, the suffix says
// which of their bags, and nothing has to be stored or kept in sync because both come
// out of the order id and the count.
const tagStem = (orderId: string) => orderId.replace(/^ORD-/i, '');

const bagTags = (orderId: string, bags: number) =>
  Array.from({ length: Math.max(1, bags) }, (_, i) => `${tagStem(orderId)}-${i + 1}`);

// A bag arrives at the shop with "481920-2" biroed on it and the shop needs to know
// whose it is. This takes whatever is on the tag in front of them — with or without
// the bag suffix, with or without the ORD- prefix — and also matches a name or a phone
// number, so one box answers "who does this belong to" and "where is Priya's order".
const orderMatchesTag = (o: Order, query: string) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  // Drop a trailing bag suffix before reading the digits, or "481920-2" becomes the
  // seven-digit 4819202 and matches nothing.
  const digits = needle.replace(/-\d{1,2}$/, '').replace(/\D/g, '');
  return (
    o.id.toLowerCase().includes(needle) ||
    o.customerName.toLowerCase().includes(needle) ||
    (digits.length >= 3 && (tagStem(o.id).includes(digits) || o.customerPhone.includes(digits)))
  );
};



const BASE_GARMENTS = [
  // --- Light Weight ---
  { name: 'Baby Clothes', price: 20, category: 'Light Weight', icon: '👶' },
  { name: 'Kids Wear', price: 20, category: 'Light Weight', icon: '🧒' },
  { name: 'Uniform', price: 20, category: 'Light Weight', icon: '👔' },
  { name: 'Legging', price: 20, category: 'Light Weight', icon: '👖' },
  { name: 'Pajama', price: 20, category: 'Light Weight', icon: '🩳' },
  { name: 'Salwar', price: 20, category: 'Light Weight', icon: '🥻' },
  { name: 'Kurta', price: 20, category: 'Light Weight', icon: '👚' },
  { name: 'T-Shirt', price: 20, category: 'Light Weight', icon: '👕' },
  { name: 'Trouser/Pant', price: 20, category: 'Light Weight', icon: '👖' },

  // --- Medium/Heavy ---
  { name: 'Jacket', price: 50, category: 'Medium/Heavy', icon: '🧥' },
  { name: 'Blazer', price: 80, category: 'Medium/Heavy', icon: '🧥' },
  { name: 'Skirt', price: 45, category: 'Medium/Heavy', icon: '👗' },
  { name: 'Dhoti', price: 30, category: 'Medium/Heavy', icon: '🥻' },
  { name: 'Party Top', price: 35, category: 'Medium/Heavy', icon: '👚' },
  { name: 'Silk Kurta', price: 40, category: 'Medium/Heavy', icon: '👘' },
  { name: 'Sweater', price: 60, category: 'Medium/Heavy', icon: '🧶' },

  // --- Premium ---
  { name: 'Bridal Set', price: 250, category: 'Premium', icon: '✨' },
  { name: 'Designer Blouse', price: 60, category: 'Premium', icon: '👚' },
  { name: 'Designer Saree', price: 100, category: 'Premium', icon: '🥻' },
  { name: 'Formal Suit', price: 120, category: 'Premium', icon: '🕴️' },
  { name: 'Lehenga', price: 200, category: 'Premium', icon: '👗' },
  { name: 'Sherwani', price: 250, category: 'Premium', icon: '🧥' },
  { name: 'Silk Saree', price: 120, category: 'Premium', icon: '🥻' },
  { name: 'Winter Coat', price: 150, category: 'Premium', icon: '🧥' },

  // --- Household ---
  { name: 'Cushion Cover', price: 20, category: 'Household', icon: '🛋️' },
  { name: 'Face Towel', price: 20, category: 'Household', icon: '🧻' },
  { name: 'Handkerchief', price: 20, category: 'Household', icon: '🧣' },
  { name: 'Kitchen Towel', price: 20, category: 'Household', icon: '🧺' },
  { name: 'Pillow Cover', price: 20, category: 'Household', icon: '🛏️' },
  { name: 'Table Mat', price: 20, category: 'Household', icon: '🍽️' },
  { name: 'Bed Sheet', price: 65, category: 'Household', icon: '🛏️' },
  { name: 'Blanket', price: 100, category: 'Household', icon: '🛌' },
  { name: 'Comforter', price: 120, category: 'Household', icon: '🛌' },
  { name: 'Curtain', price: 80, category: 'Household', icon: '🪟' },
  { name: 'Sofa Cover', price: 90, category: 'Household', icon: '🛋️' },

  // From Nagaraj N P's price board. Shirt was the glaring absence — the most-ironed
  // garment in the country, and the catalogue only had T-Shirt. Dupatta is his
  // "VEL (HONI)"; Saree here is the plain one, Designer and Silk being listed above.
  // Live prices come from db/nagaraj-garments.sql, not from this list.
  { name: 'Shirt', price: 20, category: 'Light Weight', icon: '👔' },
  { name: 'Ladies Dress', price: 20, category: 'Light Weight', icon: '👗' },
  { name: 'Ladies Long Top', price: 30, category: 'Light Weight', icon: '👚' },
  { name: 'Jubba', price: 20, category: 'Light Weight', icon: '🥻' },
  { name: 'Dupatta', price: 20, category: 'Light Weight', icon: '🧣' },
  { name: 'Saree', price: 100, category: 'Medium/Heavy', icon: '🥻' },
  { name: 'Bed Cover', price: 80, category: 'Household', icon: '🛏️' },
  { name: 'Carpet', price: 600, category: 'Household', icon: '🧶', services: ['Dry Cleaning'] },
];

const DEFAULT_PRICE_LIST: GarmentItem[] = [];
BASE_GARMENTS.forEach(item => {
  // Most garments take all three services. A few only make sense for one — nobody irons
  // a carpet — and the customer screen lists an item under a service only where a row
  // exists, so leaving the others out keeps it off those screens entirely.
  const offered = (item as { services?: string[] }).services;
  const takes = (service: string) => !offered || offered.includes(service);
  if (takes('Ironing')) DEFAULT_PRICE_LIST.push({ ...item, serviceType: 'Ironing' });
  if (takes('Dry Cleaning')) DEFAULT_PRICE_LIST.push({ ...item, price: Math.round(item.price * 2.5), serviceType: 'Dry Cleaning' });
  if (takes('Laundry')) DEFAULT_PRICE_LIST.push({ ...item, price: Math.round(item.price * 1.5), serviceType: 'Laundry' });
});

// Category picker thumbnails. Deliberately covers both taxonomies that have existed in
// this codebase (the newer Light Weight/Medium-Heavy/Premium/Household set, and the
// older Apparel/Outerwear/Bedding set some deployments' databases were seeded with) so
// the picker never silently shows an empty item list just because a category name
// wasn't in a hardcoded list — anything unrecognized still gets a sensible fallback image.
const CATEGORY_IMAGES: Record<string, string> = {
  'Light Weight': '/img-category-light.jpg',
  'Medium/Heavy': '/img-category-medium-heavy.jpg',
  'Premium': '/img-category-premium.jpg',
  'Household': '/img-household-linens.jpg',
  'Apparel': '/img-category-light.jpg',
  'Outerwear': '/img-category-medium-heavy.jpg',
  'Bedding': '/img-household-linens.jpg'
};
const FALLBACK_CATEGORY_IMAGE = '/img-category-premium.jpg';

// Pre-login hero carousel — five rotating slides shown above the phone-number form.
const LOGIN_HERO_SLIDES = [
  {
    img: '/img-steam-ironing-blue.jpg',
    // Hand-ironed, not steam-pressed. The shop runs a hand iron, and a claim about
    // equipment it does not own is the kind a customer only checks when something has
    // already gone wrong.
    title: 'Pressed by hand, properly',
    subtitle: 'Every piece ironed by hand — no burns, no shine, just crisp results.'
  },
  {
    img: '/img-doorstep-pickup.jpg',
    title: 'Doorstep Pickup, Zero Hassle',
    subtitle: 'Schedule a pickup in seconds — we handle the rest, door to door.'
  },
  {
    img: '/img-folded-shirts-blue.jpg',
    title: 'Fresh, Folded, On Time',
    subtitle: 'Every order quality-checked and delivered back within 24 hours.'
  },
  {
    img: '/img-service-laundry.jpg',
    title: 'State-of-the-Art Laundry Care',
    subtitle: 'Modern equipment and trained hands, treating every load with real care.'
  },
  {
    img: '/img-category-premium.jpg',
    title: 'Formal Wear, Perfected',
    subtitle: 'Suits, blazers and special-occasion wear — pressed sharp, every time.'
  }
];

export default function App() {
  // --- Persistent State using Backend API & LocalStorage ---
  // The native app has no origin of its own (Capacitor serves the bundle from a local
  // WebView host), so a relative '/api' would resolve to that local host instead of the
  // real backend — it must always use the absolute production URL there.
  const API_URL = Capacitor.isNativePlatform()
    ? 'https://pressgo.co.in/api'
    : (import.meta.env.PROD ? '/api' : (import.meta.env.VITE_API_URL || 'http://localhost:5000/api'));

  // Signed session token issued by the backend after OTP or admin-PIN verification.
  // Sent as a Bearer token on every authenticated request instead of trusting the client.
  const [sessionToken, setSessionToken] = useState<string | null>(() => localStorage.getItem('iron_session_token'));
  const authHeaders = (extra?: Record<string, string>) => ({
    'Content-Type': 'application/json',
    ...(sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {}),
    ...extra
  });
  const setSession = (token: string | null) => {
    setSessionToken(token);
    if (token) localStorage.setItem('iron_session_token', token);
    else localStorage.removeItem('iron_session_token');
  };

  const [orders, setOrders] = useState<Order[]>([]);
  const [priceList, setPriceList] = useState<GarmentItem[]>(DEFAULT_PRICE_LIST);
  
  const DEFAULT_OFFERS = [
    { name: 'Everyday', img: '/img-category-light.jpg', cat: 'Light Weight' },
    { name: 'Party Wear', img: '/img-category-medium-heavy.jpg', cat: 'Medium/Heavy' },
    { name: 'Premium', img: '/img-category-premium.jpg', cat: 'Premium' },
    { name: 'Home', img: '/img-household-linens.jpg', cat: 'Household' }
  ];
  // Kept because the admin screen still writes it and the database still carries it, but
  // the home page no longer reads it: those tiles are built from the catalogue's real
  // categories now, so they cannot point at a category that has been renamed away.
  const [, setFlashOffers] = useState<{name: string, img: string, cat: string}[]>(DEFAULT_OFFERS);
  const [editingOffers, setEditingOffers] = useState<{name: string, img: string, cat: string}[]>(DEFAULT_OFFERS);

  // Promo codes, edited as one list. The server stores a percentage as a fraction, the
  // way welcomePercent is kept; the form works in whole numbers because nobody types a
  // discount as 0.2.
  type Coupon = { code: string, type: 'percent' | 'flat', value: number, minOrder: number, enabled: boolean, note: string };
  const [editingCoupons, setEditingCoupons] = useState<Coupon[]>([]);

  const DEFAULT_FESTIVE_OFFER = {
    enabled: false,
    title: 'Diwali Special Offer',
    subtitle: 'Get 20% off on all Premium Dry Cleaning!',
    img: '/img-festive-diwali.jpg'
  };
  const [festiveOffer, setFestiveOffer] = useState<{enabled: boolean, title: string, subtitle: string, img: string}>(DEFAULT_FESTIVE_OFFER);
  const [editingFestive, setEditingFestive] = useState<{enabled: boolean, title: string, subtitle: string, img: string}>(DEFAULT_FESTIVE_OFFER);
  
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  
  const [currentCustomer, setCurrentCustomer] = useState<CustomerProfile | null>(() => {
    const saved = localStorage.getItem('iron_current_user');
    return saved ? JSON.parse(saved) : null;
  });

  // Everything now goes through the Express API instead of talking to Supabase directly
  // from the browser. The old direct-to-Supabase path shipped a working read/write
  // client (URL + anon key) inside the public JS bundle, which meant anyone could read
  // or delete the entire orders/customers tables from devtools regardless of any RLS
  // that may or may not have been configured. The API now checks a signed session
  // token on every request instead.
  // Every list below insists on an array before it reaches state. A 200 carrying
  // something else — an error object, a proxy's HTML, a half-written response — used to
  // land straight in `orders`, and the first `.filter` on it threw during render and
  // took the entire app down to a white screen. A shop losing its whole app because one
  // response came back malformed is not a trade worth making for two words of code.
  const asList = <T,>(data: unknown): T[] => Array.isArray(data) ? data as T[] : [];

  const fetchMyOrders = (token: string) => {
    fetch(`${API_URL}/orders/mine`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(res => res.ok ? res.json() : [])
      .then(data => setOrders(asList<Order>(data)))
      .catch(err => console.error('Failed to fetch orders:', err));
  };

  // The overview tiles count every order the shop has ever taken, which the order list no
  // longer carries now that it is paged. Null until the server has answered, so the tiles
  // can fall back to counting what is loaded rather than flashing a zero.
  const [orderStats, setOrderStats] = useState<{ totalRevenue: number, placed: number, inProgress: number, delivered: number, total: number } | null>(null);

  const fetchAllOrdersAndCustomers = (token: string, role: 'admin' | 'rider') => {
    const auth = { headers: { 'Authorization': `Bearer ${token}` } };
    // A rider works open jobs and nothing else, so there is no reason to send them the
    // whole history — and the customer list and takings are not theirs to see anyway.
    const scope = role === 'rider' ? '?status=open' : '';

    fetch(`${API_URL}/orders${scope}`, auth)
      .then(res => res.ok ? res.json() : [])
      .then(data => setOrders(asList<Order>(data)))
      .catch(err => console.error('Failed to fetch orders:', err));

    if (role !== 'admin') return;

    fetch(`${API_URL}/customers`, auth)
      .then(res => res.ok ? res.json() : [])
      .then(data => setCustomers(asList<CustomerProfile>(data)))
      .catch(err => console.error('Failed to fetch customers:', err));

    fetch(`${API_URL}/orders/stats`, auth)
      .then(res => res.ok ? res.json() : null)
      .then(data => setOrderStats(data))
      .catch(err => console.error('Failed to fetch order stats:', err));

    loadCoupons(token);
  };

  // Paging the list would otherwise put the shop's older orders out of reach entirely —
  // including from the bag-tag search, which only looks at what is loaded. This fetches the
  // next page and adds it on. Orders placed between the two calls shift the offset, so
  // anything already held is skipped rather than appearing twice.
  const [loadingOlderOrders, setLoadingOlderOrders] = useState(false);
  const loadOlderOrders = () => {
    if (!sessionToken || loadingOlderOrders) return;
    setLoadingOlderOrders(true);
    fetch(`${API_URL}/orders?limit=200&offset=${orders.length}`, { headers: { 'Authorization': `Bearer ${sessionToken}` } })
      .then(res => res.ok ? res.json() : [])
      .then((older: Order[]) => setOrders(prev => {
        const held = new Set(prev.map(o => o.id));
        return [...prev, ...older.filter(o => !held.has(o.id))];
      }))
      .catch(err => console.error('Failed to fetch older orders:', err))
      .finally(() => setLoadingOlderOrders(false));
  };

  // The catalogue and the offers are public — they are meant to be seen by anyone. The
  // shop's UPI address and support number ride along in the same response but travel
  // only to a request carrying a session, so this re-runs on sign-in to collect them.
  useEffect(() => {
    fetch(`${API_URL}/prices`, sessionToken ? { headers: { 'Authorization': `Bearer ${sessionToken}` } } : undefined)
      .then(res => res.json())
      .then(data => {
        if (data && data.length > 0) {
          const upiRow = data.find((p: any) => p.category === 'system' && (p.item_name === 'upi_details' || p.name === 'upi_details'));
          if (upiRow && upiRow.icon) {
            // A third part, optional, carrying the payee name as the bank registered
            // it. NPCI expects the real account name in a UPI intent, and some banks
            // refuse a payment whose payee name does not match the one behind the
            // address — which fails at the moment of sending, after everything on
            // screen has looked correct.
            // Trimmed on the way in as well as on the way out. A stray space around the
            // address survives into the Copy button, and a customer who pastes
            // " 9964466253@ybl " into Google Pay is told the ID does not exist — which
            // looks exactly like a wrong address and sends everyone hunting in the wrong
            // place.
            const [phone, id, payeeName] = upiRow.icon.split('|').map((s: string) => (s || '').trim());
            setUpiDetails({ phone, id, payeeName: payeeName || '' });
          }
          const supportRow = data.find((p: any) => p.category === 'system' && (p.item_name === 'support_contact' || p.name === 'support_contact'));
          if (supportRow && supportRow.icon) {
            const [phone, whatsapp] = supportRow.icon.split('|');
            if (phone && whatsapp) setSupportContact({ phone, whatsapp });
          }
          const pricingRow = data.find((p: any) => p.category === 'system' && (p.item_name === 'pricing_rules' || p.name === 'pricing_rules'));
          if (pricingRow && pricingRow.icon) {
            try {
              const parsed = JSON.parse(pricingRow.icon);
              setPricingRules(prev => ({ ...prev, ...parsed }));
              setEditingPricing(prev => ({ ...prev, ...parsed }));
            } catch(e) {}
          }
          const offersRow = data.find((p: any) => p.category === 'system' && (p.item_name === 'flash_offers' || p.name === 'flash_offers'));
          if (offersRow && offersRow.icon) {
            try {
              const parsed = JSON.parse(offersRow.icon);
              setFlashOffers(parsed);
              setEditingOffers(parsed);
            } catch(e) {}
          }
          const festiveRow = data.find((p: any) => p.category === 'system' && (p.item_name === 'festive_offer' || p.name === 'festive_offer'));
          if (festiveRow && festiveRow.icon) {
            try {
              const parsed = JSON.parse(festiveRow.icon);
              setFestiveOffer(parsed);
              setEditingFestive(parsed);
            } catch(e) {}
          }
          const garments = data.filter((p: any) => p.category !== 'system');
          const mapped = garments.map((p: any) => ({
            name: p.item_name || p.name,
            price: p.price,
            category: p.category,
            icon: p.icon || '👕',
            serviceType: p.service_type || p.serviceType || 'Ironing'
          }));
          setPriceList(mapped);
        }
      })
      .catch(err => console.error('Failed to fetch prices:', err));
  }, [sessionToken]);

  // A website opened in a browser always carries the browser's own address bar, so the
  // app looks like a web page rather than an app — which is exactly the impression a
  // shop with no Play Store listing cannot afford. Adding it to the home screen fixes
  // that (the manifest already asks for standalone), but nobody discovers that menu on
  // their own. Android hands us a prompt to raise; iPhone has no such API, so there it
  // is a short instruction instead. Dismissal is remembered so this is asked once.
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [showInstallHint, setShowInstallHint] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem('iron_install_dismissed')) return;
    } catch { /* private browsing — just offer it */ }
    const standalone = window.matchMedia('(display-mode: standalone)').matches
      || (window.navigator as any).standalone === true;
    if (standalone || Capacitor.isNativePlatform()) return;

    // Registering this is what makes Chrome consider the app installable at all — with
    // no service worker the event below never fires, so the bar sat there with nothing
    // behind it and tapping it did nothing. It caches nothing; see public/sw.js.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(err => console.error('Service worker registration failed:', err));
    }

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
      setShowInstallHint(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);

    // Shown regardless. Chrome may never offer its own prompt — an older version, a
    // browser that does not implement it, a visit too brief to qualify — and iOS never
    // does. In those cases the bar explains where the menu item is instead of waiting
    // for an event that is not coming.
    setShowInstallHint(true);

    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  // What to tell someone whose browser gives us no prompt to raise.
  const manualInstallSteps = () => {
    const ua = navigator.userAgent;
    if (/iphone|ipad|ipod/i.test(ua)) {
      // Naming the icon and the list matters: "scroll down" on its own reads as scroll
      // the page, and the page is not what needs scrolling.
      return 'On iPhone:\n\n1. Tap the Share button at the bottom of Safari — the square with an arrow pointing up.\n2. A list slides up. Scroll THAT list down.\n3. Tap "Add to Home Screen".\n\nThis only works in Safari, not Chrome.';
    }
    if (/android/i.test(ua)) {
      return 'Tap the ⋮ menu at the top right of your browser, then tap "Add to Home screen" or "Install app".';
    }
    return 'Open your browser menu and look for "Install" or "Add to Home screen".';
  };

  const dismissInstallHint = () => {
    setShowInstallHint(false);
    try { localStorage.setItem('iron_install_dismissed', '1'); } catch { /* nothing to remember it with */ }
  };

  const acceptInstall = async () => {
    // No prompt to raise — say where the menu item is rather than doing nothing, which
    // is what the bar used to do on every browser that withheld the event.
    //
    // A modal, not customAlert: that is a red error toast that clears itself after three
    // and a half seconds, which is not long enough to read three steps and nowhere near
    // long enough to follow them with the phone in your other hand.
    if (!installPrompt) {
      setModalConfig({ title: 'Add PressGo to your home screen', message: manualInstallSteps(), type: 'alert' });
      return;
    }
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    setInstallPrompt(null);
    dismissInstallHint();
  };

  // Sync user session to LocalStorage
  useEffect(() => {
    if (currentCustomer) {
      localStorage.setItem('iron_current_user', JSON.stringify(currentCustomer));
    } else {
      localStorage.removeItem('iron_current_user');
    }
  }, [currentCustomer]);

  // --- Layout and Navigation State ---
  // Default to 'customer' view ONLY, so the customer app is used alone!
  const [viewMode, setViewMode] = useState<'customer' | 'admin' | 'dual' | 'rider'>('customer');

  // Load whichever order/customer data this session is entitled to see, once we know
  // who's logged in (and again whenever the role changes, e.g. customer -> admin).
  useEffect(() => {
    if (!sessionToken) return;
    if (viewMode === 'dual' || viewMode === 'rider' || viewMode === 'admin') {
      fetchAllOrdersAndCustomers(sessionToken, viewMode === 'rider' ? 'rider' : 'admin');
    } else if (currentCustomer) {
      fetchMyOrders(sessionToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken, viewMode]);

  // Nothing told the shop an order had arrived. The list loaded once at sign-in and then
  // sat there, so the only way to find a new order was to think to pull the page down —
  // which means the first a shop hears of a booking could be the customer ringing to ask
  // why nobody came. This checks every 45 seconds while a staff screen is open and says
  // so when something lands. New orders are merged in rather than replacing the list, so
  // older history pulled in through "Show older orders" stays put.
  const knownOrderIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    const isStaffScreen = viewMode === 'rider' || viewMode === 'dual' || viewMode === 'admin';
    if (!sessionToken || !isStaffScreen) {
      knownOrderIds.current = null;
      return;
    }
    const scope = viewMode === 'rider' ? '?status=open' : '';
    const check = () => {
      fetch(`${API_URL}/orders${scope}`, { headers: { 'Authorization': `Bearer ${sessionToken}` } })
        .then(res => res.ok ? res.json() : null)
        .then((fresh: Order[] | null) => {
          if (!fresh) return;
          const seen = knownOrderIds.current;
          if (seen) {
            const arrived = fresh.filter(o => !seen.has(o.id));
            if (arrived.length > 0) {
              setOrders(prev => {
                const held = new Set(prev.map(o => o.id));
                return [...arrived.filter(o => !held.has(o.id)), ...prev];
              });
              triggerNotification(arrived.length === 1
                ? `🔔 New order from ${arrived[0].customerName} — ${arrived[0].apartmentNo || arrived[0].address}`
                : `🔔 ${arrived.length} new orders have come in`);
            }
          }
          knownOrderIds.current = new Set(fresh.map(o => o.id));
        })
        .catch(() => { /* a dropped poll is not worth interrupting anyone about */ });
    };
    check();
    const timer = setInterval(check, 45000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken, viewMode]);
  const [customerActiveTab, setCustomerActiveTab] = useState<'home' | 'order' | 'prices' | 'history' | 'support' | 'subscriptions' | 'rewards' | 'notifications' | 'profile'>('home');
  const [adminActiveTab, setAdminActiveTab] = useState<'overview' | 'orders' | 'prices' | 'customers' | 'settings' | 'offers'>('overview');
  const userSubscription = currentCustomer?.activePlan || 'None';
  const [upiDetails, setUpiDetails] = useState<{ phone: string, id: string, payeeName?: string }>(() => {
    const saved = localStorage.getItem('iron_upi_details');
    return saved ? JSON.parse(saved) : { phone: '9791019505', id: '9791019505@ybl' };
  });

  // Customer-facing support contact, admin-configurable so handing support to someone
  // else doesn't need a code change. The literals here are only the first-run fallback
  // before the server's saved value arrives.
  const [supportContact, setSupportContact] = useState<{ phone: string, whatsapp: string }>(() => {
    const saved = localStorage.getItem('iron_support_contact');
    return saved ? JSON.parse(saved) : { phone: '9611362505', whatsapp: '9611362505' };
  });
  const [editingSupport, setEditingSupport] = useState<{ phone: string, whatsapp: string } | null>(null);

  const [currentSlide, setCurrentSlide] = useState(0);
  const slideImages = [
    "/img-steam-ironing.jpg", // Steam Ironing
    "/img-service-laundry.jpg", // Laundry
    "/img-service-dry-cleaning.jpg", // Dry Cleaning
    "/img-household-linens.jpg"  // Linens/Curtains
  ];

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentSlide(prev => (prev + 1) % slideImages.length);
    }, 3500);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    localStorage.setItem('iron_upi_details', JSON.stringify(upiDetails));
  }, [upiDetails]);

  useEffect(() => {
    localStorage.setItem('iron_support_contact', JSON.stringify(supportContact));
  }, [supportContact]);


  // Customer Form / Auth State
  const [authStep, setAuthStep] = useState<'welcome' | 'login' | 'otp' | 'register'>('welcome');
  // Mirrors authStep for async OTP callbacks, which would otherwise close over a
  // stale value and can't tell whether the code was already successfully sent.
  const authStepRef = useRef(authStep);
  useEffect(() => { authStepRef.current = authStep; }, [authStep]);
  const [authPhone, setAuthPhone] = useState('');
  const [authName, setAuthName] = useState('');
  const [authApartment, setAuthApartment] = useState('');
  const [authAddress, setAuthAddress] = useState('');
  const [authReferredBy, setAuthReferredBy] = useState('');
  const [authOTP, setAuthOTP] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  // Set only when Firebase handled this OTP round — verification then goes through
  // Firebase's own confirm() rather than our /api/auth/verify-otp fallback.
  const [firebaseConfirmation, setFirebaseConfirmation] = useState<ConfirmationResult | null>(null);

  const [loginHeroIndex, setLoginHeroIndex] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setLoginHeroIndex(i => (i + 1) % LOGIN_HERO_SLIDES.length);
    }, 2800);
    return () => clearInterval(timer);
  }, []);
  const [notification, setNotification] = useState<string | null>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => setResendCooldown(s => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [resendCooldown > 0]);

  // Admin access state
  const [adminPin, setAdminPin] = useState('');

  // Email sign-in fallback state.
  const [emailLoginOpen, setEmailLoginOpen] = useState(false);
  const [profileEmail, setProfileEmail] = useState('');
  const [backupEmailDismissed, setBackupEmailDismissed] = useState(() => {
    try { return localStorage.getItem('pressgo_backup_email_dismissed') === '1'; } catch { return false; }
  });
  const [authEmail, setAuthEmail] = useState('');
  const [authEmailCode, setAuthEmailCode] = useState('');
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [isEmailBusy, setIsEmailBusy] = useState(false);

  // Customer Placing Order State
  const [selectedService, setSelectedService] = useState<'Ironing' | 'Dry Cleaning' | 'Laundry'>(savedBasket?.service ?? 'Ironing');

  // A service is on offer when the catalogue actually carries prices for it, rather
  // than when somebody remembers to flip a flag. Dry Cleaning and Laundry were both
  // hardcoded to "coming soon" from when ironing was all the shop did — which left
  // Nagaraj's eleven dry-cleaning rates and three washing rates priced, live, and
  // unreachable. Derived this way, a service opens the moment it is priced and closes
  // again if those prices are ever removed.
  const servicesOffered = new Set(priceList.map(p => p.serviceType));
  // Still sent to the server on every quote so a future campaign code works end to
  // end without replumbing; there is simply no way to set it while COUPONS is empty.
  const appliedCoupon = '';

  // Mirrors PRICING_DEFAULTS on the server. These are display estimates only — the
  // server recomputes every one of them authoritatively before anything is charged.
  const PRICING_FALLBACK = { welcomePercent: 0.25, welcomeMinOrder: 150, freeDeliveryAbove: 250, deliveryFee: 30, expressMarkup: 1.0, urgentMarkup: 2.0, primeEnabled: false, gstPercent: 0 };
  const [pricingRules, setPricingRules] = useState(PRICING_FALLBACK);
  const [editingPricing, setEditingPricing] = useState(PRICING_FALLBACK);

  // Margin analysis: what each garment costs to service versus what it's priced at.
  const [marginReport, setMarginReport] = useState<any>(null);
  const [editingCosts, setEditingCosts] = useState<{
    processingPerGarment: number; deliveryCostPerTrip: number; avgBasketSize: number; targetMarginPct: number;
  } | null>(null);

  const [orderSpeed, setOrderSpeed] = useState<'Normal' | 'Express' | 'Urgent'>(savedBasket?.speed ?? 'Normal');
  const [pickupDate, setPickupDate] = useState('');
  const [pickupTime, setPickupTime] = useState('');
  const [showNotifications, setShowNotifications] = useState(false);
  const [activeCategory, setActiveCategory] = useState<string>('Light Weight');

  // Whatever categories actually exist in the loaded price catalog for the selected
  // service — jump to a real one whenever the current selection doesn't exist there
  // (first load, or after switching service type), instead of silently showing nothing.
  useEffect(() => {
    const categoriesForService = Array.from(new Set(priceList.filter(p => p.serviceType === selectedService).map(p => p.category)));
    if (categoriesForService.length > 0 && !categoriesForService.includes(activeCategory)) {
      setActiveCategory(categoriesForService[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceList, selectedService]);
  const [showConsoleInput, setShowConsoleInput] = useState(false);

  // Cancel & Reschedule Modal State
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReasonInput, setCancelReasonInput] = useState('');
  const [showRescheduleModal, setShowRescheduleModal] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  
  
  const generateDates = () => {
    const dates = [];
    const today = new Date();
    for (let i = 0; i < 30; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      const isToday = i === 0;
      const isTomorrow = i === 1;
      let label = d.toLocaleDateString('en-US', { weekday: 'short' });
      if (isToday) label = 'Today';
      if (isTomorrow) label = 'Tmrw';
      dates.push({
        value: d.toISOString().split('T')[0],
        label: label,
        dateNum: d.getDate()
      });
    }
    return dates;
  };
  const availableDates = generateDates();
  
  useEffect(() => {
    if (!pickupDate && availableDates.length > 0) {
      setPickupDate(availableDates[0].value);
    }
  }, [pickupDate]);

  const [orderName, setOrderName] = useState('');
  const [orderPhone, setOrderPhone] = useState('');
  const [orderAddress, setOrderAddress] = useState('');

  useEffect(() => {
    if (currentCustomer) {
      setOrderName(currentCustomer.name || '');
      setOrderPhone(currentCustomer.phone || '');
      if (currentCustomer.addresses && currentCustomer.addresses.length > 0) {
        setOrderAddress(currentCustomer.addresses[0].fullAddress);
      } else {
        setOrderAddress(currentCustomer.address || '');
      }
    } else {
      setOrderName('');
      setOrderPhone('');
      setOrderAddress('');
    }
  }, [currentCustomer]);
  const [selectedItems, setSelectedItems] = useState<{ [key: string]: number }>(savedBasket?.items ?? {});
  const [specialInstructions, setSpecialInstructions] = useState(savedBasket?.notes ?? '');

  // Written on every change, so the basket on disk is never older than the one on
  // screen — the page can be discarded at any moment without warning. Cleared the
  // instant the basket empties, which includes the order being placed successfully.
  useEffect(() => {
    try {
      if (!Object.values(selectedItems).some(q => q > 0)) {
        localStorage.removeItem(BASKET_KEY);
        return;
      }
      localStorage.setItem(BASKET_KEY, JSON.stringify({
        at: Date.now(),
        items: selectedItems,
        service: selectedService,
        speed: orderSpeed,
        notes: specialInstructions,
      }));
    } catch { /* nothing to remember it with; the checkout still works */ }
  }, [selectedItems, selectedService, orderSpeed, specialInstructions]);
  const [paymentMethod, setPaymentMethod] = useState<'UPI' | 'Card' | 'COD' | 'Wallet' | 'NetBanking'>('UPI');
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [selectedOrderForTracking, setSelectedOrderForTracking] = useState<Order | null>(null);

  // Admin edit prices state
  const [editingPrices, setEditingPrices] = useState<{ [key: string]: number }>({});

  // Active modal invoice state
  const [selectedInvoice, setSelectedInvoice] = useState<Order | null>(null);
  const [gatewayOrderData, setGatewayOrderData] = useState<any>(null);
  const [confirmedQuote, setConfirmedQuote] = useState<{ subtotal: number, discount: number, tax: number, total: number, couponApplied: string } | null>(null);
  const [isCreatingCheckout, setIsCreatingCheckout] = useState(false);
  // Guards against firing a second OTP request while the first is still in flight.
  // Firebase phone auth takes several seconds, so an impatient double-tap used to
  // send two requests: the first succeeded and dispatched the SMS, the second was
  // rejected as a rapid duplicate (auth/too-many-requests) and popped a scary
  // "Could not send OTP" alert — so users saw an error AND then received the code.
  const [isSendingOtp, setIsSendingOtp] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [expandedFaq, setExpandedFaq] = useState<number | null>(null);
  const [modalConfig, setModalConfig] = useState<{title: string, message: string, type: 'alert'|'confirm', onConfirm?: ()=>void} | null>(null);
  const [toastMessage, setToastMessage] = useState<{message: string, type: 'success'|'error'|'info'} | null>(null);

  const customAlert = (message: string) => {
    setToastMessage({ message, type: 'error' });
    setTimeout(() => setToastMessage(null), 3500);
  };

  const customConfirm = (message: string, onConfirm: () => void) => {
    setModalConfig({ title: 'Confirm Action', message, type: 'confirm', onConfirm });
  };

  // Show simulated WhatsApp / System Notification banners
  const triggerNotification = (message: string) => {
    setNotification(message);
    setTimeout(() => {
      setNotification(null);
    }, 4500);
  };

  // --- Auth Handlers ---
  // The OTP itself never comes back to the browser. Phone verification happens
  // entirely through Firebase's own transactional SMS route (invisible reCAPTCHA +
  // signInWithPhoneNumber), and the resulting ID token is independently re-checked
  // server-side with Firebase Admin before we issue our own session token — there is
  // no client-side bypass. There is deliberately no fallback to any other SMS
  // provider: a fallback that silently degrades to a slower, unfunded, or
  // DND-blocked route is worse than a clear "please try again" error.
  const recaptchaVerifierRef = useRef<RecaptchaVerifier | null>(null);
  // Tracks the in-flight render() so handleSendOTP can wait for it instead of racing
  // it — calling verify() while a render() on the same container is still pending
  // makes grecaptcha throw "reCAPTCHA has already been rendered in this element".
  const recaptchaRenderPromiseRef = useRef<Promise<unknown> | null>(null);
  // Native (Android/iOS) phone auth goes through @capacitor-firebase/authentication
  // instead of the web JS SDK's reCAPTCHA flow — Firebase's reCAPTCHA verification is
  // unreliable inside a WebView regardless of dashboard config (App Check, API key
  // restrictions, and Android app registration were all confirmed correct/absent and
  // it still failed with auth/invalid-app-credential). The native plugin uses Play
  // Integrity attestation instead, which has no such WebView-trust problem.
  const nativeVerificationIdRef = useRef<string | null>(null);
  // The native Firebase SDK reports phone verification purely through events, and it
  // has failure modes where it emits neither phoneCodeSent nor phoneVerificationFailed
  // — e.g. when Play Integrity rejects the build and the reCAPTCHA fallback activity
  // dies without a result. Without this watchdog the button sticks on "Sending OTP…"
  // forever and the customer has no way forward.
  const nativeOtpWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when Cashfree's return_url brings us back, so the foreground-resume handler
  // knows the payment was already settled and leaves it alone.
  const cashfreeReturnHandledRef = useRef(false);

  // Pre-warm the invisible reCAPTCHA as soon as the login screen mounts — building it
  // lazily on the first "Send OTP" tap made that first attempt eat several extra
  // seconds (sometimes long enough to time out) loading Google's recaptcha script.
  // Not needed (or wanted) on native, which uses the plugin's own verification flow.
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    if (!firebaseAuth || currentCustomer || authStep !== 'login') return;
    if (recaptchaVerifierRef.current) return;
    try {
      recaptchaVerifierRef.current = new RecaptchaVerifier(firebaseAuth, 'recaptcha-container', {
        size: 'invisible'
      });
      recaptchaRenderPromiseRef.current = recaptchaVerifierRef.current.render().catch(err => {
        console.error('Recaptcha pre-render failed:', err);
      });
    } catch (err) {
      console.error('Recaptcha pre-init failed:', err);
    }
  }, [currentCustomer, authStep]);

  // Turns a Firebase auth error code into something a customer can act on, instead
  // of the same generic "try again later" for every failure. Deliberately suppressed
  // entirely if we've already advanced to the OTP step — that means an earlier
  // request already sent the code, so an error from a duplicate request would be
  // both wrong and alarming.
  const reportOtpError = (err: unknown) => {
    if (authStepRef.current === 'otp') return;
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/too-many-requests') {
      customAlert('Too many attempts from this number. Please wait a few minutes before requesting another code.');
    } else if (code === 'auth/invalid-phone-number') {
      customAlert('That phone number doesn\'t look right. Please check it and try again.');
    } else if (code === 'auth/network-request-failed') {
      customAlert('Network problem — check your connection and try again.');
    } else {
      customAlert('Could not send OTP right now. Please try again in a moment.');
    }
  };

  // Firebase's raw verification errors are developer-facing ("Firebase: Error
  // (auth/invalid-verification-code)."), which is what customers were being shown.
  const reportVerifyError = (err: unknown): string => {
    const code = (err as { code?: string })?.code || '';
    if (code.includes('invalid-verification-code')) return 'That code doesn\'t match. Please check it and try again.';
    if (code.includes('code-expired')) return 'That code has expired. Please request a new one.';
    if (code.includes('network-request-failed')) return 'Network problem — check your connection and try again.';
    if (code.includes('too-many-requests')) return 'Too many attempts. Please wait a few minutes and try again.';
    return 'Could not verify that code. Please try again.';
  };

  const saveProfileEmail = () => {
    fetch(API_URL + '/customers/email', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: profileEmail })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not save your email.');
        setCurrentCustomer(prev => prev ? { ...prev, email: data.email } : prev);
        triggerNotification('✅ Backup email saved.');
      })
      .catch(err => customAlert(err.message));
  };

  const handleSendEmailOtp = async () => {
    if (isEmailBusy) return;
    setIsEmailBusy(true);
    try {
      const res = await fetch(`${API_URL}/auth/email-otp/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: authEmail })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not send the code.');
      setEmailCodeSent(true);
      // Says "if" rather than "we have", because the server deliberately stays silent
      // about whether the address is registered.
      triggerNotification('📧 If that email is on your account, a code is on its way.');
    } catch (e) {
      customAlert((e as Error).message);
    } finally {
      setIsEmailBusy(false);
    }
  };

  const handleVerifyEmailOtp = async () => {
    if (isEmailBusy) return;
    setIsEmailBusy(true);
    try {
      const res = await fetch(`${API_URL}/auth/email-otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: authEmail, code: authEmailCode })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'That code did not work.');
      // Same session the phone route issues, so everything downstream is unchanged —
      // reuses the phone flow's own completion path rather than a parallel one.
      setSession(data.token);
      if (data.exists && data.customer) {
        setCurrentCustomer(data.customer);
        setCustomerActiveTab('home');
      } else {
        setAuthStep('register');
      }
      setEmailLoginOpen(false);
      setAuthEmailCode('');
      setEmailCodeSent(false);
    } catch (e) {
      customAlert((e as Error).message);
    } finally {
      setIsEmailBusy(false);
    }
  };

  const handleSendOTP = async () => {
    if (!authPhone || authPhone.length < 10) {
      customAlert('Please enter a valid 10-digit mobile number');
      return;
    }
    if (isSendingOtp) return;
    setIsSendingOtp(true);

    if (Capacitor.isNativePlatform()) {
      let codeSentListener: { remove: () => void } | null = null;
      let failedListener: { remove: () => void } | null = null;
      const cleanup = () => {
        if (nativeOtpWatchdogRef.current) {
          clearTimeout(nativeOtpWatchdogRef.current);
          nativeOtpWatchdogRef.current = null;
        }
        codeSentListener?.remove();
        failedListener?.remove();
      };
      nativeOtpWatchdogRef.current = setTimeout(() => {
        console.error('Native phone verification timed out with no SDK callback');
        cleanup();
        setIsSendingOtp(false);
        if (authStepRef.current !== 'otp') {
          customAlert('Could not send OTP right now. Please check your connection and try again.');
        }
      }, 45000);
      try {
        codeSentListener = await FirebaseAuthentication.addListener('phoneCodeSent', event => {
          nativeVerificationIdRef.current = event.verificationId;
          setAuthStep('otp');
          setResendCooldown(30);
          triggerNotification(`💬 Please enter the 6-digit code sent to +91 ${authPhone}`);
          setIsSendingOtp(false);
          cleanup();
        });
        failedListener = await FirebaseAuthentication.addListener('phoneVerificationFailed', event => {
          console.error('Native phone verification failed:', event.message);
          reportOtpError(event);
          setIsSendingOtp(false);
          cleanup();
        });
        await FirebaseAuthentication.signInWithPhoneNumber({ phoneNumber: `+91${authPhone}` });
      } catch (err) {
        console.error('Native phone sign-in failed:', err);
        cleanup();
        reportOtpError(err);
        setIsSendingOtp(false);
      }
      return;
    }

    if (!firebaseAuth) {
      customAlert('Sign-in is not available right now. Please try again in a moment.');
      setIsSendingOtp(false);
      return;
    }

    try {
      if (!recaptchaVerifierRef.current) {
        recaptchaVerifierRef.current = new RecaptchaVerifier(firebaseAuth, 'recaptcha-container', {
          size: 'invisible'
        });
        recaptchaRenderPromiseRef.current = recaptchaVerifierRef.current.render();
      }
      // Wait out any still-in-flight render (pre-warm, or the one just started above)
      // before handing the verifier to signInWithPhoneNumber.
      if (recaptchaRenderPromiseRef.current) {
        await recaptchaRenderPromiseRef.current;
      }
      signInWithPhoneNumber(firebaseAuth, `+91${authPhone}`, recaptchaVerifierRef.current)
        .then(confirmationResult => {
          setFirebaseConfirmation(confirmationResult);
          setAuthStep('otp');
          setResendCooldown(30);
          triggerNotification(`💬 Please enter the 6-digit code sent to +91 ${authPhone}`);
          setIsSendingOtp(false);
        })
        .catch(err => {
          console.error('Firebase send OTP failed:', err);
          recaptchaVerifierRef.current?.clear();
          recaptchaVerifierRef.current = null;
          recaptchaRenderPromiseRef.current = null;
          reportOtpError(err);
          setIsSendingOtp(false);
        });
    } catch (err) {
      console.error('Firebase RecaptchaVerifier setup failed:', err);
      recaptchaVerifierRef.current?.clear();
      recaptchaVerifierRef.current = null;
      recaptchaRenderPromiseRef.current = null;
      setIsSendingOtp(false);
      customAlert('Could not send OTP right now. Please try again in a moment.');
    }
  };

  const completeFirebaseLogin = async (idToken: string) => {
    const res = await fetch(`${API_URL}/auth/firebase-login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ idToken })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Sign-in failed');
    setSession(data.token);
    if (data.exists && data.customer) {
      setCurrentCustomer(data.customer);
      setCustomerActiveTab('home');
    } else {
      setAuthStep('register');
    }
  };

  const handleVerifyOTP = () => {
    // Same re-entry guard as sending: a verification code is single-use, so a
    // double-tap would spend it on the first call and the second would come back
    // "invalid code" for a code that was actually correct.
    if (isVerifyingOtp) return;
    if (!authOTP || authOTP.length < 6) {
      customAlert('Please enter the full 6-digit code.');
      return;
    }
    setIsVerifyingOtp(true);

    if (Capacitor.isNativePlatform()) {
      if (!nativeVerificationIdRef.current) {
        customAlert('Your verification session expired. Please request a new OTP.');
        setAuthStep('login');
        setIsVerifyingOtp(false);
        return;
      }
      FirebaseAuthentication.confirmVerificationCode({
        verificationId: nativeVerificationIdRef.current,
        verificationCode: authOTP
      })
        .then(async () => {
          const { token: idToken } = await FirebaseAuthentication.getIdToken();
          if (!idToken) throw new Error('Sign-in failed');
          await completeFirebaseLogin(idToken);
        })
        .catch(err => {
          customAlert(reportVerifyError(err));
        })
        .finally(() => setIsVerifyingOtp(false));
      return;
    }

    if (!firebaseConfirmation) {
      customAlert('Your verification session expired. Please request a new OTP.');
      setAuthStep('login');
      setIsVerifyingOtp(false);
      return;
    }

    firebaseConfirmation.confirm(authOTP)
      .then(async result => {
        const idToken = await result.user.getIdToken();
        await completeFirebaseLogin(idToken);
      })
      .catch(err => {
        customAlert(reportVerifyError(err));
      })
      .finally(() => setIsVerifyingOtp(false));
  };

  const handleRegister = () => {
    if (!authName.trim() || !authApartment.trim() || authAddress.trim().length < 5) {
      customAlert('Please enter a valid name, apartment number, and full street address (at least 5 characters).');
      return;
    }
    const newProfile = {
      name: authName,
      apartmentNo: authApartment,
      address: authAddress,
      referredBy: authReferredBy.trim() ? authReferredBy.trim().toUpperCase() : undefined
    };

    fetch(`${API_URL}/customers`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(newProfile)
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Registration failed');
        setCustomers(prev => [...prev, data]);
        setCurrentCustomer(data);
        setAuthPhone('');
        setAuthOTP('');
        triggerNotification(`🎉 Welcome to PressGo, ${data.name}!`);
      })
      .catch(err => {
        customAlert('Could not complete registration: ' + err.message + '. Please try again.');
      });
  };

  const handleLogout = () => {
    localStorage.removeItem('iron_current_user');
    setSession(null);
    setCurrentCustomer(null);
    setAuthStep('welcome');
    if (Capacitor.isNativePlatform()) {
      FirebaseAuthentication.signOut().catch(() => {});
      nativeVerificationIdRef.current = null;
    } else {
      recaptchaVerifierRef.current?.clear();
      recaptchaVerifierRef.current = null;
    }
    setAuthPhone('');
    setAuthOTP('');
    setAuthName('');
    setAuthApartment('');
    setAuthAddress('');
    setSelectedItems({});
    window.location.reload();
  };

  // --- Calculation Helpers ---
  const calculateTotals = () => {
    let subtotal = 0;
    let totalItems = 0;
    Object.entries(selectedItems).forEach(([key, qty]) => {
      const item = priceList.find(p => `${p.serviceType}-${p.name}` === key);
      if (item && qty > 0) {
        totalItems += qty;
        subtotal += item.price * qty;
      }
    });

    // Standard has no surcharge; Express/Urgent add a turnaround premium. Purely a
    // client-side estimate for display — the server independently recomputes this
    // same way from the authoritative price catalog before it's ever charged.
    const markupMultiplier = orderSpeed === 'Urgent' ? pricingRules.urgentMarkup : orderSpeed === 'Express' ? pricingRules.expressMarkup : 0;
    const markup = parseFloat((subtotal * markupMultiplier).toFixed(2));
    
    // Apply discount to subtotal
    let discount = 0;
    
    if (userSubscription !== 'None') {
      Object.entries(selectedItems).forEach(([key, qty]) => {
        const item = priceList.find(p => `${p.serviceType}-${p.name}` === key);
        if (item && qty > 0) {
          let catDiscountPercent = 0;
          if (userSubscription === 'Bronze') {
            if (item.category === 'Light Weight') catDiscountPercent = 0.05;
            else if (item.category === 'Medium/Heavy') catDiscountPercent = 0.10;
            else if (item.category === 'Premium') catDiscountPercent = 0.15;
            else if (item.category === 'Household') catDiscountPercent = 0.10;
          } else if (userSubscription === 'Silver') {
            if (item.category === 'Light Weight') catDiscountPercent = 0.10;
            else if (item.category === 'Medium/Heavy') catDiscountPercent = 0.20;
            else if (item.category === 'Premium') catDiscountPercent = 0.30;
            else if (item.category === 'Household') catDiscountPercent = 0.15;
          } else if (userSubscription === 'Gold') {
            if (item.category === 'Light Weight') catDiscountPercent = 0.15;
            else if (item.category === 'Medium/Heavy') catDiscountPercent = 0.30;
            else if (item.category === 'Premium') catDiscountPercent = 0.45;
            else if (item.category === 'Household') catDiscountPercent = 0.20;
          }
          discount += item.price * qty * catDiscountPercent;
        }
      });
    }

    // The server applies whichever single discount saves the most, so mirror that here
    // rather than letting the estimate disagree with the amount actually charged.
    let discountLabel = userSubscription !== 'None' && discount > 0 ? `${userSubscription} Prime` : '';

    const isFirstOrder = orders.length === 0;
    if (isFirstOrder && subtotal >= pricingRules.welcomeMinOrder) {
      const welcome = subtotal * pricingRules.welcomePercent;
      if (welcome > discount) {
        discount = welcome;
        discountLabel = 'First order';
      }
    }

    // No promo codes are active — the welcome discount applies automatically instead.
    // See COUPONS in server.js for why the old shareable codes were withdrawn.

    // Ensure discount doesn't exceed subtotal
    if (discount > subtotal) discount = subtotal;
    discount = parseFloat(discount.toFixed(2));

    // Charged on the order value before discounts, matching the server.
    const deliveryFee = subtotal > 0 && subtotal < pricingRules.freeDeliveryAbove ? pricingRules.deliveryFee : 0;

    const taxableAmount = Math.max(0, subtotal - discount + markup + deliveryFee);
    const tax = parseFloat((taxableAmount * (pricingRules.gstPercent / 100)).toFixed(2));
    const total = parseFloat((taxableAmount + tax).toFixed(2));

    return { subtotal, discount, markup, deliveryFee, tax, total, totalItems, discountLabel };
  };

  // --- Order Submission ---
  // Raw {serviceType, name, qty} identifiers only — never a price. The server looks up
  // its own authoritative price for each and computes the total; that's the whole point.
  const buildCartItems = () => Object.entries(selectedItems)
    .filter(([_, qty]) => qty > 0)
    .map(([key, qty]) => {
      const pItem = priceList.find(p => `${p.serviceType}-${p.name}` === key);
      return pItem ? { serviceType: pItem.serviceType, name: pItem.name, qty } : null;
    })
    .filter((x): x is { serviceType: string, name: string, qty: number } => x !== null);

  const handlePlaceOrder = () => {
    if (isCreatingCheckout) return; // guard against double-tap creating duplicate gateway sessions
    const { subtotal } = calculateTotals();
    const cartItems = buildCartItems();

    if (!orderName.trim() || !orderPhone.trim() || orderAddress.trim().length < 5) {
      customAlert('Please fill out all pickup details (Name, Phone, and Full Address) correctly.');
      return;
    }

    if (subtotal === 0 || cartItems.length === 0) {
      customAlert('Please add at least one garment to your basket');
      return;
    }
    if (!pickupDate) {
      customAlert('Please select a pickup date');
      return;
    }

    setIsCreatingCheckout(true);
    // Ask the server for a real, priced quote and create the payment gateway session
    // against that — never against whatever total the browser computed.
    fetch(`${API_URL}/payments/create-order`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ cartItems, couponCode: appliedCoupon, speed: orderSpeed })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to start checkout');
        setGatewayOrderData(data);
        setConfirmedQuote(data.quote || null);
        triggerNotification(`🏦 Payment Gateway Session: ${data.gatewayOrderId} created!`);
        setShowCheckoutModal(true);
      })
      .catch(err => {
        // The gateway is only needed for card, UPI and net banking. Losing it must not
        // also stop someone paying cash on pickup, which needs nothing from Cashfree —
        // yet this used to leave the checkout screen unopened, so a gateway outage took
        // the whole shop offline rather than just its card payments. Open it anyway, on
        // the one method that still works, and let the server price the order as it
        // always does.
        console.error('Checkout gateway unavailable:', err);
        setGatewayOrderData(null);
        setConfirmedQuote(null);
        setPaymentMethod('COD');
        setShowCheckoutModal(true);
        triggerNotification('Online payment is unavailable right now — you can still book and pay on pickup.');
      })
      .finally(() => setIsCreatingCheckout(false));
  };

  // Shared by the normal in-page-modal flow and by resumeAfterCashfreeRedirect (native
  // full-page checkout can't run a .then() continuation after redirecting away).
  const submitOrder = (newOrder: any) => {
    fetch(`${API_URL}/orders`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(newOrder)
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to place order');
        setOrders(prev => [data, ...prev]);
        setSelectedItems({});
        setSpecialInstructions('');
        setUpiReference('');
        setShowCheckoutModal(false);
        setConfirmedQuote(null);
        setSelectedOrderForTracking(data);
        setCustomerActiveTab('history');
        triggerNotification(`🎉 Order Placed Successfully! We care for your clothes as much as you do! ❤️`);
        if (newOrder.paymentMethod?.startsWith('Wallet') && currentCustomer) {
          fetch(`${API_URL}/customers/${currentCustomer.phone}`, { headers: authHeaders() })
            .then(res => res.ok ? res.json() : null)
            .then(refreshed => { if (refreshed) setCurrentCustomer(refreshed); });
          fetchWalletTransactions();
        }
      })
      .catch(err => customAlert(err.message || 'API Connection Error, please try again.'))
      .finally(() => setIsSubmittingOrder(false));
  };

  // Split out from confirmOrderPayment so the native pre-redirect path (which has to
  // persist the order before Cashfree takes over the whole page) can build the exact
  // same object without duplicating every field.
  // upiIntent carries what the Android payment app reported back. It exists because the
  // native route places the order in the same breath as the payment, so reading the
  // reference from state here would read the value from before setUpiReference and the
  // order would go in without the one number the shop reconciles against.
  const buildNewOrder = (
    cashfreeDetails?: { orderId: string },
    upiIntent?: { status: string; reference: string },
  ) => {
    const upiRef = (upiIntent?.reference ?? upiReference).trim();
    const newOrder: any = {
      id: `ORD-${Math.floor(100000 + Math.random() * 900000)}`,
      invoiceNo: `IC-${Math.floor(1000 + Math.random() * 9000)}`,
      customerName: orderName || 'Walk-in Customer',
      customerPhone: orderPhone || '',
      apartmentNo: currentCustomer?.apartmentNo || '',
      address: orderAddress || '',
      pickupDate,
      pickupTime,
      speed: orderSpeed,
      service: selectedService,
      cartItems: buildCartItems(),
      couponCode: appliedCoupon,
      status: 'Placed',
      paymentMethod: cashfreeDetails
        ? `${paymentMethod} (Txn: ${cashfreeDetails.orderId})`
        : (paymentMethod === 'UPI' && upiRef ? `UPI (Ref: ${upiRef})` : paymentMethod),
      specialInstructions,
      createdAt: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    };
    // The server independently decides the real paymentStatus (asking Cashfree what
    // actually happened to this order_id, or deducting the wallet balance itself) —
    // this is just its input.
    if (cashfreeDetails) {
      newOrder.cashfreeOrderId = cashfreeDetails.orderId;
    }
    // The server decides what this is worth. Sent as its own field rather than folded
    // into paymentMethod so it cannot be confused with a gateway-verified payment.
    if (upiIntent) {
      newOrder.upiIntentResult = { status: upiIntent.status, reference: upiIntent.reference };
    }
    return newOrder;
  };

  const confirmOrderPayment = (
    cashfreeDetails?: { orderId: string },
    upiIntent?: { status: string; reference: string },
  ) => {
    // isSubmittingOrder is already set by handleCheckoutSubmit before this runs (immediately
    // for COD/Wallet, or later once the Cashfree checkout modal closes) — just clear it when done.
    submitOrder(buildNewOrder(cashfreeDetails, upiIntent));
  };

  // The native Android UPI route: hand the payment to a UPI app and get the outcome
  // back. This is the only path in the whole app where the customer pays and returns
  // automatically without a gateway, because NPCI requires the payment app to report
  // back to the app that called it. A web page gets no such answer, which is why the
  // browser still asks the customer to come back by hand.
  const payWithNativeUpi = async () => {
    if (isSubmittingOrder) return;
    const total = confirmedQuote?.total ?? calculateTotals().total;
    setIsSubmittingOrder(true);
    try {
      const res = await Upi.pay({ uri: upiPayUri(upiDetails.id, upiDetails.payeeName, total) });

      if (res.status === 'SUCCESS') {
        // Placed and marked paid, carrying the bank's reference. The server makes that
        // call, not this line — see the upiIntentResult branch in server.js for what
        // that confirmation is actually worth.
        setUpiReference(res.reference);
        confirmOrderPayment(undefined, { status: res.status, reference: res.reference });
        triggerNotification(
          res.reference
            ? `✅ Paid — reference ${res.reference}`
            : '✅ Paid'
        );
        return;
      }

      if (res.status === 'FAILED') {
        customAlert('That payment did not go through. Nothing has been charged — you can try again or pick another payment method.');
        return;
      }

      // PENDING covers a back-press, a bank still processing, and an app that simply
      // said nothing. The customer may or may not have paid, and guessing either way is
      // worse than asking: telling someone whose money has left that it failed is the
      // one mistake here that sends them to their bank.
      customAlert('We could not tell whether that payment completed. Check your UPI app — if the money has left your account, tap "Confirm & Submit Order" and the shop will match it up.');
    } catch (e: any) {
      if (e?.code === 'NO_UPI_APP') {
        customAlert('No UPI app was found on this phone. Install PhonePe, Google Pay or Paytm, or choose Pay On Pickup.');
      } else {
        customAlert(e?.message || 'Could not open a UPI app.');
      }
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  const handleCheckoutSubmit = () => {
    if (isSubmittingOrder) return; // guard against double-tap while a submission is already in flight
    setIsSubmittingOrder(true);

    if (paymentMethod === 'Wallet') {
      const total = confirmedQuote?.total ?? calculateTotals().total;
      if (!currentCustomer || (currentCustomer.walletBalance || 0) < total) {
        customAlert('Insufficient wallet balance! Please add funds or choose another payment method.');
        setIsSubmittingOrder(false);
        return;
      }
      // The wallet is checked and debited server-side inside order creation itself,
      // so there's nothing to do here but place the order.
      confirmOrderPayment();
      return;
    }

    // Card and net banking have no path that avoids the gateway. Without a live session
    // this used to fall through to plain order creation, so the customer was told their
    // order was confirmed, no money was taken, and nothing recorded that any was owed by
    // card. UPI is deliberately not in this guard — it falls through on purpose, to the
    // QR on the screen behind this, which the customer can pay without the gateway.
    if ((paymentMethod === 'Card' || paymentMethod === 'NetBanking') && !gatewayOrderData?.liveMode) {
      customAlert('Card and net banking are unavailable right now. Please choose UPI, your wallet, or pay on pickup.');
      setIsSubmittingOrder(false);
      return;
    }

    if ((paymentMethod === 'UPI' || paymentMethod === 'Card' || paymentMethod === 'NetBanking') && gatewayOrderData?.liveMode) {
      // The gateway order created back in handlePlaceOrder (before the customer had
      // picked a method) can't be restricted to one method yet, so Cashfree's checkout
      // would show every method it has enabled — Card, UPI, NetBanking, Pay Later,
      // Cardless EMI, wallets, all of it. Now that we know exactly which method they
      // picked, create a fresh, correctly-restricted order for it before opening
      // checkout, so the customer only ever sees the one method they chose.
      const methodCode = paymentMethod === 'UPI' ? 'upi' : paymentMethod === 'Card' ? 'cc,dc' : 'nb';
      // Built ONCE and reused for both the server-side draft and the local pending
      // entry. buildNewOrder mints a fresh random ORD- id on every call, so calling it
      // twice gave the webhook and the return path different primary keys — both
      // inserts then succeeded and a single payment produced two orders 53ms apart.
      const gatewayDraft = buildNewOrder();
      fetch(`${API_URL}/payments/create-order`, {
        method: 'POST',
        headers: authHeaders(),
        // orderDraft is the safety net: the server stashes it against the gateway order
        // so Cashfree's webhook can still create this order if the customer never makes
        // it back here (closed tab, lost connection, dead battery).
        body: JSON.stringify({ cartItems: buildCartItems(), couponCode: appliedCoupon, currency: 'INR', paymentMethods: methodCode, speed: orderSpeed, orderDraft: gatewayDraft })
      })
        .then(async res => {
          const restrictedOrder = await res.json().catch(() => ({}));
          if (!res.ok || !restrictedOrder.paymentSessionId) throw new Error(restrictedOrder.error || 'Failed to prepare payment');

          // Cashfree's in-page modal (redirectTarget: '_modal') depends on a native JS
          // bridge (PaymentJSInterface) that only exists in Cashfree's own native Android
          // SDK — inside a plain Capacitor WebView it throws and the checkout hangs on
          // "Processing…" forever. A '_self' full-page redirect avoids that, but Cashfree
          // also checks the referring page's own origin, which is still the WebView's
          // unwhitelistable "https://localhost" either way. So native opens the checkout
          // in a genuine external browser tab instead (Chrome Custom Tab), landing first
          // on our own already-whitelisted /api/payments/cashfree-redirect page (a tiny
          // auto-submitting form — Cashfree's checkout is a POST, not a plain URL) so the
          // referrer Cashfree sees is real. The order is persisted first since Cashfree's
          // return_url brings the app back as a fresh page load with no in-memory state
          // left — see resolvePendingCashfreeAction, which picks this back up.
          if (Capacitor.isNativePlatform()) {
            localStorage.setItem('pendingCashfreeOrder', JSON.stringify({
              gatewayOrderId: restrictedOrder.gatewayOrderId,
              order: {
                ...gatewayDraft,
                cashfreeOrderId: restrictedOrder.gatewayOrderId,
                paymentMethod: `${paymentMethod} (Txn: ${restrictedOrder.gatewayOrderId})`
              }
            }));
            await Browser.open({ url: `${API_URL}/payments/cashfree-redirect?session_id=${encodeURIComponent(restrictedOrder.paymentSessionId)}` });
            return;
          }
          const cashfree = await getCashfreeInstance(restrictedOrder.cashfreeEnv === 'production' ? 'production' : 'sandbox');
          const result: any = await cashfree.checkout({
            paymentSessionId: restrictedOrder.paymentSessionId,
            redirectTarget: '_modal'
          });
          if (result?.error) {
            // User closed the modal, or the attempt failed inside it — nothing to verify.
            setIsSubmittingOrder(false);
            return;
          }
          // Whatever the modal reported, Cashfree's own Get Order status is the only
          // thing worth trusting — confirmOrderPayment hands that off to the server.
          confirmOrderPayment({ orderId: restrictedOrder.gatewayOrderId });
        })
        .catch((err: any) => {
          console.error('Cashfree checkout failed:', err);
          customAlert('Could not open the payment gateway. Please try again.');
          setIsSubmittingOrder(false);
        });
    } else {
      // Demo Mode or COD
      confirmOrderPayment();
    }
  };

  // --- Admin Actions ---
  const [etaDraft, setEtaDraft] = useState<Record<string, string>>({});
  // Per-order bag count the rider is adjusting but hasn't saved, and the tag number the
  // shop is looking up in the admin queue.
  const [bagDraft, setBagDraft] = useState<Record<string, number>>({});
  // Which order the rider is currently collecting for, if any. The QR goes in a
  // full-screen overlay rather than inline on the card: it is held up for somebody
  // else's camera at a doorway, often in poor light, so it needs the whole screen.
  const [collectFor, setCollectFor] = useState<string | null>(null);

  // Whether this build can hand a payment to a UPI app and get the result back. Android
  // app only, and only when a UPI app is actually installed — asked of the phone rather
  // than assumed, so the button is never offered where it cannot work.
  const [nativeUpi, setNativeUpi] = useState(false);
  useEffect(() => { nativeUpiReady().then(setNativeUpi); }, []);
  const [tagSearch, setTagSearch] = useState('');

  // Sends the ETA, and the support number as the contact, so the customer has someone
  // to ring. Reuses the status endpoint rather than adding another, keeping one place
  // where staff-only order fields are written.
  const setDeliveryContact = (orderId: string, eta: string) => {
    const order = orders.find(o => o.id === orderId);
    fetch(API_URL + '/orders/' + orderId + '/status', {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ status: order?.status, eta, riderPhone: supportContact.phone })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not save.');
        setOrders(prev => prev.map(o => o.id === orderId ? { ...o, eta, riderPhone: supportContact.phone } : o));
        triggerNotification('✅ Customer updated.');
      })
      .catch(err => customAlert(err.message));
  };

  // Recorded at the door: the number of bags is only knowable at the moment the clothes
  // go into them. Reuses the status endpoint, like the ETA above, so every staff-only
  // order field is written in one place — and because that endpoint now only messages
  // the customer when the status actually moves, saving a count stays silent.
  const setBagCount = (orderId: string, bags: number) => {
    const order = orders.find(o => o.id === orderId);
    fetch(`${API_URL}/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ status: order?.status, bagCount: bags })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not save the bag count.');
        setOrders(prev => prev.map(o => o.id === orderId ? { ...o, bagCount: bags } : o));
        triggerNotification(`🏷️ ${bags} bag${bags === 1 ? '' : 's'} recorded — write the tags on them.`);
      })
      .catch(err => customAlert(err.message));
  };

  const updateOrderStatus = (orderId: string, nextStatus: 'Placed' | 'Picked Up' | 'Ironing' | 'Ready' | 'Delivered') => {
    const order = orders.find(o => o.id === orderId);
    // No WhatsApp is opened from here any more — see WHATSAPP_AT. The order card grows
    // a Send WhatsApp link once it reaches Picked Up or Ready, which a phone browser
    // will actually open because the person tapped it themselves.

    let payload: any = { status: nextStatus };
    if (nextStatus === 'Delivered' && order?.paymentStatus === 'Pending') {
      payload.paymentStatus = 'Paid';
    }

    fetch(`${API_URL}/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(payload)
    })
      .then(res => res.json())
      .then(data => {
        setOrders(prev => prev.map(o => o.id === orderId ? { ...o, ...data } : o));
        triggerNotification(`Order ${orderId} updated to ${nextStatus}!`);
      })
      .catch(err => customAlert('API Connection Error: ' + err.message));
  };

  const markOrderPaid = (orderId: string) => {
    fetch(`${API_URL}/orders/${orderId}/payment`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ paymentStatus: 'Paid' })
    })
      .then(res => res.json())
      .then(data => {
        setOrders(prev => prev.map(o => o.id === orderId ? { ...o, ...data } : o));
        triggerNotification(`💳 Payment received for order ${orderId}`);
      })
      .catch(err => customAlert('API Connection Error: ' + err.message));
  };

  const deleteOrder = (orderId: string) => {
    customConfirm('Delete this order record?', () => {
      fetch(`${API_URL}/orders/${orderId}`, { method: 'DELETE', headers: authHeaders() })
        .then(res => {
          if (!res.ok) throw new Error('Failed to delete order');
          setOrders(prev => prev.filter(o => o.id !== orderId));
        })
        .catch(err => customAlert('Could not delete order: ' + err.message));
    });
  };

  // Loaded only for the admin screen — a list of live promo codes is not something to
  // hand to anyone who asks, so the server keeps it behind the admin role.
  const loadCoupons = (token: string) => {
    fetch(`${API_URL}/settings/coupons`, { headers: { 'Authorization': `Bearer ${token}` } })
      .then(res => res.ok ? res.json() : [])
      .then((rows: any[]) => setEditingCoupons(asList<any>(rows).map(c => ({
        code: String(c.code || ''),
        type: c.type === 'flat' ? 'flat' : 'percent',
        // Back to whole numbers for the form: stored as a fraction, shown as a percentage.
        value: c.type === 'flat' ? Number(c.value) || 0 : Math.round((Number(c.value) || 0) * 100),
        minOrder: Number(c.minOrder) || 0,
        enabled: c.enabled !== false,
        note: String(c.note || ''),
      }))))
      .catch(err => console.error('Failed to fetch offers:', err));
  };

  const saveCoupons = () => {
    const blank = editingCoupons.find(c => !c.code.trim());
    if (blank) return customAlert('Every offer needs a code. Fill it in or delete the empty one.');

    fetch(`${API_URL}/settings/coupons`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(editingCoupons),
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not save the offers.');
        triggerNotification(editingCoupons.length === 0
          ? '🏷️ All offers removed.'
          : `🏷️ ${editingCoupons.length} offer${editingCoupons.length === 1 ? '' : 's'} saved.`);
      })
      .catch(err => customAlert(err.message));
  };

  const saveAdminPrices = () => {
    const updated = priceList.map(item => {
      const key = `${item.serviceType}-${item.name}`;
      if (editingPrices[key] !== undefined) {
        return { ...item, price: editingPrices[key] };
      }
      return item;
    });

    fetch(`${API_URL}/prices`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(updated)
    })
      .then(res => res.json())
      .then(data => {
        setPriceList(data.prices);
        setEditingPrices({});
        triggerNotification(`⚙️ Price rates updated successfully!`);
      })
      .catch(err => customAlert('API Connection Error: ' + err.message));
  };

  // One-time (or occasional) resync: replaces the whole garment catalog with the
  // current DEFAULT_PRICE_LIST, for when the database has drifted out of sync with
  // the code's item list (see /api/admin/reseed-prices on the server for why that
  // can happen even though prices normally seed themselves on a first empty read).
  const reseedPriceCatalog = () => {
    customConfirm('This replaces every garment price entry with the current full catalog. Existing custom price edits will be lost. Continue?', () => {
      fetch(`${API_URL}/admin/reseed-prices`, {
        method: 'POST',
        headers: authHeaders()
      })
        .then(res => res.json())
        .then(data => {
          if (data.error) return customAlert(data.error);
          triggerNotification(`✅ Catalog resynced — removed ${data.removed}, added ${data.inserted} items.`);
          return fetch(`${API_URL}/prices`).then(res => res.json()).then(setPriceList);
        })
        .catch(err => customAlert('API Connection Error: ' + err.message));
    });
  };

  const saveUpiSettings = () => {
    fetch(`${API_URL}/settings/upi`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(upiDetails)
    })
      .then(async res => {
        // The server explains exactly what is wrong with a UPI ID. Replacing that with
        // "Failed to save" throws away the one sentence that tells you how to fix it.
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not save the UPI settings.');
        triggerNotification('✅ UPI settings saved. Send ₹1 to it before any customer does.');
      })
      .catch(err => customAlert(err.message));
  };

  const saveSupportSettings = () => {
    if (!editingSupport) return;
    fetch(`${API_URL}/settings/support`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(editingSupport)
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to save');
        setSupportContact(editingSupport);
        setEditingSupport(null);
        triggerNotification('✅ Support contact updated!');
      })
      .catch(err => customAlert(err.message));
  };

  const [densityReport, setDensityReport] = useState<any>(null);

  const loadDensity = () => {
    fetch(`${API_URL}/admin/density?days=30`, { headers: authHeaders() })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not load the run report');
        setDensityReport(data);
      })
      .catch(err => customAlert(err.message));
  };

  const loadMargins = () => {
    fetch(`${API_URL}/admin/margins`, { headers: authHeaders() })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not load margins');
        setMarginReport(data);
        setEditingCosts({
          processingPerGarment: data.model.processingPerGarment,
          deliveryCostPerTrip: data.model.deliveryCostPerTrip,
          avgBasketSize: data.model.avgBasketSize,
          targetMarginPct: data.model.targetMarginPct
        });
      })
      .catch(err => customAlert(err.message));
  };

  const saveCostSettings = () => {
    if (!editingCosts) return;
    fetch(`${API_URL}/settings/costs`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({
        processingPerGarment: editingCosts.processingPerGarment,
        deliveryCostPerTrip: editingCosts.deliveryCostPerTrip,
        avgBasketSize: editingCosts.avgBasketSize,
        targetMargin: editingCosts.targetMarginPct
      })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to save');
        triggerNotification('✅ Cost model updated!');
        loadMargins();
      })
      .catch(err => customAlert(err.message));
  };

  const savePricingSettings = () => {
    fetch(`${API_URL}/settings/pricing`, {
      method: 'PUT',
      headers: authHeaders(),
      // The form works in whole percent (25); the server stores a fraction.
      body: JSON.stringify({
        welcomePercent: Math.round(editingPricing.welcomePercent * 100),
        welcomeMinOrder: editingPricing.welcomeMinOrder,
        freeDeliveryAbove: editingPricing.freeDeliveryAbove,
        deliveryFee: editingPricing.deliveryFee,
        primeEnabled: editingPricing.primeEnabled,
        gstPercent: editingPricing.gstPercent,
        expressMarkup: Math.round(editingPricing.expressMarkup * 100),
        urgentMarkup: Math.round(editingPricing.urgentMarkup * 100)
      })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to save');
        setPricingRules(editingPricing);
        triggerNotification('✅ Offer & delivery settings updated!');
      })
      .catch(err => customAlert(err.message));
  };

  const handleAdminAccess = () => {
    fetch(`${API_URL}/auth/admin-login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ pin: adminPin })
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Invalid PIN');
        setSession(data.token);
        setAdminPin('');
        setShowConsoleInput(false);
        if (data.role === 'admin') {
          setViewMode('dual');
          triggerNotification('🔓 Admin mode activated successfully!');
        } else {
          setViewMode('rider');
          triggerNotification('🏍️ Rider mode activated successfully!');
        }
      })
      .catch(err => customAlert(err.message || 'Invalid PIN.'));
  };

  // Metrics calculations
  const completedOrders = orders.filter(o => o.status === 'Delivered');
  const totalRevenue = orders.filter(o => o.paymentStatus === 'Paid').reduce((acc, o) => acc + o.total, 0);
  // The server counts the whole history; these two only count the page that is loaded, so
  // they stand in until it answers and understate the figure if it never does.
  const stat = (fromServer: number | undefined, fromLoadedPage: number) =>
    orderStats ? (fromServer ?? 0) : fromLoadedPage;

  const [showAddMoney, setShowAddMoney] = useState(false);
  const [addMoneyAmount, setAddMoneyAmount] = useState('');

  // The reference number a UPI app shows after a successful payment. Money paid straight
  // to the shop's own UPI never passes through PressGo, so nothing here can know it
  // happened — this is the customer handing over the one thing that lets the shop find
  // it on their statement instead of taking their word for it.
  const [upiReference, setUpiReference] = useState('');
  const [showWalletHistory, setShowWalletHistory] = useState(false);
  const [walletTransactions, setWalletTransactions] = useState<{ id: string, type: 'credit' | 'debit', amount: number, description: string, createdAt: string }[]>([]);

  const fetchWalletTransactions = () => {
    fetch(`${API_URL}/wallet/transactions`, { headers: authHeaders() })
      .then(res => res.ok ? res.json() : [])
      .then(data => setWalletTransactions(data))
      .catch(() => {});
  };

  const handleRescheduleOrder = () => {
    if (!selectedOrderForTracking) return;
    if (!rescheduleDate || !rescheduleTime) {
      customAlert("Please select a new date and time slot.");
      return;
    }

    fetch(`${API_URL}/orders/${selectedOrderForTracking.id}/reschedule`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ pickupDate: rescheduleDate, pickupTime: rescheduleTime })
    })
      .then(res => res.json())
      .then(updated => {
        setOrders(prev => prev.map(o => o.id === updated.id ? { ...o, ...updated } : o));
        setSelectedOrderForTracking(prev => prev ? { ...prev, ...updated } : null);
        setShowRescheduleModal(false);
        triggerNotification(`🔔 Order ${updated.id} rescheduled to ${updated.pickupDate}`);
      })
      .catch(err => customAlert('Failed to reschedule order: ' + err.message));
  };

  const handleCancelOrder = () => {
    if (!selectedOrderForTracking) return;
    if (!cancelReasonInput.trim()) {
      customAlert("Please provide a reason for cancellation.");
      return;
    }

    const paymentStatusUpdate = selectedOrderForTracking.paymentStatus === 'Pending' ? 'Cancelled' : selectedOrderForTracking.paymentStatus;
    fetch(`${API_URL}/orders/${selectedOrderForTracking.id}/status`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ 
        status: 'Cancelled', 
        cancelReason: cancelReasonInput,
        paymentStatus: paymentStatusUpdate
      })
    })
      .then(res => res.json())
      .then(updated => {
        setOrders(prev => prev.map(o => o.id === updated.id ? { ...o, ...updated } : o));
        setSelectedOrderForTracking(prev => prev ? { ...prev, ...updated } : null);
        setShowCancelModal(false);
        setCancelReasonInput('');
        triggerNotification(`🔔 Order ${updated.id} has been Cancelled.`);
      })
      .catch(err => customAlert('Failed to cancel order: ' + err.message));
  };
  
  const [newAddressLabel, setNewAddressLabel] = useState('Home');
  const [newAddressText, setNewAddressText] = useState('');
  const [showAddAddress, setShowAddAddress] = useState(false);


  const [checkoutAddAmount, setCheckoutAddAmount] = useState('');

  // Shared by the "Add Money" and in-checkout top-up buttons: creates a Cashfree order,
  // then hands the resulting payment (or nothing, in demo mode) to the server, which is
  // the only party that actually credits the wallet — the client can no longer just
  // tell the API what the new balance should be.
  // Promoted out of topUpWallet so resumeAfterCashfreeRedirect can also call it once
  // the native full-page checkout redirects back with no in-memory onDone to run.
  const creditWalletTopup = async (amount: number, cashfreeDetails?: { orderId: string }, onDone?: () => void) => {
    const payload: any = { amount };
    if (cashfreeDetails) {
      payload.cashfreeOrderId = cashfreeDetails.orderId;
    }
    const verifyRes = await fetch(`${API_URL}/payments/verify-wallet-topup`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload)
    });
    const updated = await verifyRes.json().catch(() => ({}));
    if (!verifyRes.ok) {
      customAlert(updated.error || 'Could not verify payment.');
      return;
    }
    setCurrentCustomer(updated);
    fetchWalletTransactions();
    customAlert(`₹${amount} added to wallet successfully!`);
    onDone?.();
  };

  const topUpWallet = async (amount: number, onDone: () => void) => {
    if (!currentCustomer || !amount || amount <= 0) return;

    try {
      const res = await fetch(`${API_URL}/payments/create-order`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ amount, currency: 'INR', paymentMethods: 'nb,cc,dc' })
      });
      const gatewayOrderData = await res.json();

      // A failed response still parses as JSON, and nothing here looked at the status —
      // so when the gateway refused a session this read liveMode off an error object,
      // found it absent, and fell through to the branch that asks the server to credit
      // the wallet with no payment behind it. The server refuses that, correctly, but
      // the customer was left with "Payment verification failed" and no idea why.
      if (!res.ok || gatewayOrderData.error) {
        customAlert('Online top-up is unavailable at the moment. You can still pay by UPI or on pickup.');
        return;
      }

      if (gatewayOrderData.liveMode) {
        // See the order-checkout branch above for why native opens an external browser
        // tab via our own /cashfree-redirect page instead of Cashfree's in-page modal.
        if (Capacitor.isNativePlatform()) {
          localStorage.setItem('pendingCashfreeWalletTopup', JSON.stringify({
            gatewayOrderId: gatewayOrderData.gatewayOrderId,
            amount
          }));
          await Browser.open({ url: `${API_URL}/payments/cashfree-redirect?session_id=${encodeURIComponent(gatewayOrderData.paymentSessionId)}` });
          return;
        }
        const cashfree = await getCashfreeInstance(gatewayOrderData.cashfreeEnv === 'production' ? 'production' : 'sandbox');
        const result: any = await cashfree.checkout({
          paymentSessionId: gatewayOrderData.paymentSessionId,
          redirectTarget: '_modal'
        });
        if (result?.error) return; // user closed the modal or the attempt failed
        await creditWalletTopup(amount, { orderId: gatewayOrderData.gatewayOrderId }, onDone);
      } else {
        await creditWalletTopup(amount, undefined, onDone);
      }
    } catch (e) {
      console.error(e);
      customAlert('Failed to initialize payment gateway.');
    }
  };

  const handleAddFunds = async () => {
    const amount = parseInt(addMoneyAmount);
    await topUpWallet(amount, () => { setShowAddMoney(false); setAddMoneyAmount(''); });
  };

  const handleCheckoutAddFunds = async () => {
    const amount = parseInt(checkoutAddAmount);
    await topUpWallet(amount, () => setCheckoutAddAmount(''));
  };

  // Promoted out of handleSubscribe so resumeAfterCashfreeRedirect can also call it.
  const activateSubscriptionPlan = async (planName: string, cashfreeDetails?: { orderId: string }) => {
    const payload: any = { planName };
    if (cashfreeDetails) {
      payload.cashfreeOrderId = cashfreeDetails.orderId;
    }
    const activateRes = await fetch(`${API_URL}/subscriptions/activate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload)
    });
    const updated = await activateRes.json().catch(() => ({}));
    if (!activateRes.ok) {
      customAlert(updated.error || 'Could not activate plan.');
      return;
    }
    setCurrentCustomer(updated);
    triggerNotification(`🎉 ${planName} Subscription Activated!`);
  };

  // Activating a Prime plan used to just PUT the plan name onto the customer record —
  // meaning anyone could grant themselves a permanent order discount for free. Now it
  // goes through the same pay-then-verify flow as everything else.
  const handleSubscribe = async (planName: string) => {
    if (!currentCustomer) return;

    try {
      const res = await fetch(`${API_URL}/payments/create-order`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ planName, currency: 'INR' })
      });
      const gatewayOrderData = await res.json();

      if (gatewayOrderData.liveMode) {
        // See the order-checkout branch above for why native opens an external browser
        // tab via our own /cashfree-redirect page instead of Cashfree's in-page modal.
        if (Capacitor.isNativePlatform()) {
          localStorage.setItem('pendingCashfreeSubscription', JSON.stringify({
            gatewayOrderId: gatewayOrderData.gatewayOrderId,
            planName
          }));
          await Browser.open({ url: `${API_URL}/payments/cashfree-redirect?session_id=${encodeURIComponent(gatewayOrderData.paymentSessionId)}` });
          return;
        }
        const cashfree = await getCashfreeInstance(gatewayOrderData.cashfreeEnv === 'production' ? 'production' : 'sandbox');
        const result: any = await cashfree.checkout({
          paymentSessionId: gatewayOrderData.paymentSessionId,
          redirectTarget: '_modal'
        });
        if (result?.error) return; // user closed the modal or the attempt failed
        await activateSubscriptionPlan(planName, { orderId: gatewayOrderData.gatewayOrderId });
      } else {
        await activateSubscriptionPlan(planName);
      }
    } catch (e) {
      console.error(e);
      customAlert('Failed to initialize payment gateway.');
    }
  };

  // Finishes whichever Cashfree action (order/wallet top-up/subscription) was pending
  // before the native full-page checkout took over the WebView, using whatever was
  // stashed in localStorage beforehand — the redirect back wipes all in-memory state.
  const resolvePendingCashfreeAction = (cfOrderId: string) => {
    const pendingOrderRaw = localStorage.getItem('pendingCashfreeOrder');
    if (pendingOrderRaw) {
      localStorage.removeItem('pendingCashfreeOrder');
      const pending = JSON.parse(pendingOrderRaw);
      if (pending.gatewayOrderId === cfOrderId) {
        setIsSubmittingOrder(true);
        submitOrder(pending.order);
      }
      return;
    }
    const pendingWalletRaw = localStorage.getItem('pendingCashfreeWalletTopup');
    if (pendingWalletRaw) {
      localStorage.removeItem('pendingCashfreeWalletTopup');
      const pending = JSON.parse(pendingWalletRaw);
      if (pending.gatewayOrderId === cfOrderId) {
        creditWalletTopup(pending.amount, { orderId: cfOrderId });
      }
      return;
    }
    const pendingSubRaw = localStorage.getItem('pendingCashfreeSubscription');
    if (pendingSubRaw) {
      localStorage.removeItem('pendingCashfreeSubscription');
      const pending = JSON.parse(pendingSubRaw);
      if (pending.gatewayOrderId === cfOrderId) {
        activateSubscriptionPlan(pending.planName, { orderId: cfOrderId });
      }
    }
  };

  // Cashfree's return_url for native is a custom URL scheme (in.co.pressgo.app://
  // payment-return?cf_order_id=...) since its own WebView origin, "https://localhost",
  // can never be whitelisted as a real website — see return_url in server.js. Android
  // routes that scheme back into this same app (singleTask launchMode) as an
  // appUrlOpen event instead of a normal page navigation.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let removeListener: (() => void) | undefined;
    CapacitorApp.addListener('appUrlOpen', (event: { url: string }) => {
      const cfOrderId = new URL(event.url).searchParams.get('cf_order_id');
      if (cfOrderId) {
        cashfreeReturnHandledRef.current = true;
        Browser.close().catch(() => {}); // best-effort — dismiss the checkout tab now that we're back
        resolvePendingCashfreeAction(cfOrderId);
      }
    }).then((handle: { remove: () => void }) => { removeListener = () => handle.remove(); });
    return () => removeListener?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // appUrlOpen above only fires when Cashfree actually redirects back. If the customer
  // taps the Custom Tab's close/back button instead, nothing fires at all and the
  // checkout button sits on "Processing…" forever with no way out — verified on device.
  // So on every return to the foreground, settle any still-pending gateway order by
  // asking our server what Cashfree says: paid means finish it (the redirect was simply
  // lost), not paid means they backed out, so release the button and say so plainly.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let removeListener: (() => void) | undefined;
    CapacitorApp.addListener('appStateChange', ({ isActive }: { isActive: boolean }) => {
      if (!isActive) return;
      // Let appUrlOpen win when both are coming; it fires within a few hundred ms.
      setTimeout(async () => {
        if (cashfreeReturnHandledRef.current) {
          cashfreeReturnHandledRef.current = false;
          return;
        }
        const pendingRaw =
          localStorage.getItem('pendingCashfreeOrder') ||
          localStorage.getItem('pendingCashfreeWalletTopup') ||
          localStorage.getItem('pendingCashfreeSubscription');
        if (!pendingRaw) {
          setIsSubmittingOrder(false);
          return;
        }
        let gatewayOrderId = '';
        try { gatewayOrderId = JSON.parse(pendingRaw).gatewayOrderId || ''; } catch { /* corrupt entry — treat as cancelled */ }
        if (!gatewayOrderId) {
          setIsSubmittingOrder(false);
          return;
        }
        try {
          const res = await fetch(`${API_URL}/payments/status/${encodeURIComponent(gatewayOrderId)}`, { headers: authHeaders() });
          const { paid } = await res.json();
          if (paid) {
            resolvePendingCashfreeAction(gatewayOrderId);
            return;
          }
        } catch (err) {
          // Couldn't reach the server — leave the pending entry in place so a later
          // return can still settle it rather than silently dropping a real payment.
          console.error('Payment status check failed:', err);
          setIsSubmittingOrder(false);
          return;
        }
        localStorage.removeItem('pendingCashfreeOrder');
        localStorage.removeItem('pendingCashfreeWalletTopup');
        localStorage.removeItem('pendingCashfreeSubscription');
        setIsSubmittingOrder(false);
        customAlert('Payment was not completed. Nothing has been charged — you can pick a payment method and try again.');
      }, 1200);
    }).then((handle: { remove: () => void }) => { removeListener = () => handle.remove(); });
    return () => removeListener?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Native push notifications for order status updates — registered once a customer
  // is logged in so the resulting device token can be tied to their phone number
  // server-side. Purely additive: SMS/WhatsApp keep going out regardless, so a device
  // that never registers (permission denied, or the web build with no push channel
  // at all) still gets every update the way it always has.
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !currentCustomer) return;
    const removeListeners: (() => void)[] = [];

    PushNotifications.requestPermissions().then(perm => {
      if (perm.receive === 'granted') PushNotifications.register();
    });

    PushNotifications.addListener('registration', (token: { value: string }) => {
      fetch(`${API_URL}/customers/fcm-token`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ token: token.value })
      }).catch(() => {}); // best-effort — a failed save just falls back to SMS for this device
    }).then(handle => removeListeners.push(() => handle.remove()));

    PushNotifications.addListener('registrationError', (err: unknown) => {
      console.error('Push registration failed:', err);
    }).then(handle => removeListeners.push(() => handle.remove()));

    // App already open — surface it the same way an in-app WhatsApp/system alert is shown.
    PushNotifications.addListener('pushNotificationReceived', (notification: { title?: string; body?: string }) => {
      triggerNotification(notification.body || notification.title || 'Order update');
    }).then(handle => removeListeners.push(() => handle.remove()));

    // Tapped from the notification tray — take them straight to their order history.
    PushNotifications.addListener('pushNotificationActionPerformed', () => {
      setCustomerActiveTab('history');
    }).then(handle => removeListeners.push(() => handle.remove()));

    return () => removeListeners.forEach(remove => remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCustomer?.phone]);

  const handleAddAddress = () => {
    if (!currentCustomer || !newAddressText.trim()) return;
    const newAddr: AddressInfo = { id: Date.now().toString(), label: newAddressLabel, fullAddress: newAddressText };
    const addresses = currentCustomer.addresses ? [...currentCustomer.addresses, newAddr] : [newAddr];
    const updated = { ...currentCustomer, addresses };
    setCurrentCustomer(updated);
    
    fetch(`${API_URL}/customers/${currentCustomer.phone}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(updated)
    });
    setNewAddressLabel('Home');
    setNewAddressText('');
    setShowAddAddress(false);
    setOrderAddress(newAddressText);
  };

  // A fresh web visitor (not the installed native app, not mid-login, not already a
  // customer, not admin/rider mode) sees a proper marketing homepage instead of the
  // single-column app UI trying to double as one — matching how a native app's own
  // web presence normally works: marketing site for visitors, the app itself for
  // people who already have a reason to be in it. "Get Started" on that page just
  // advances authStep to 'login', dropping into the exact same flow as before.
  const showLandingPage = !Capacitor.isNativePlatform() && !currentCustomer && authStep === 'welcome' && viewMode === 'customer';

  // Shown over whichever screen the visitor is on, including the marketing page a
  // first-time customer lands on — that is the moment they decide whether this is a
  // shop they will use again, and it is the only moment they are reachable.
  const installBanner = showInstallHint && viewMode === 'customer' ? (
    <div className="fixed bottom-0 inset-x-0 z-[60] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pointer-events-none">
      {/* Stacked, not a single row. Three controls and two lines of text side by side
          fit a wide screen and push "Not now" off the edge of a phone — which leaves a
          bar the customer cannot dismiss, sitting over the app, for good. The buttons
          get their own row where there is always room for both. */}
      <div className="pointer-events-auto mx-auto max-w-md bg-gray-900 text-white rounded-2xl shadow-2xl p-3.5 flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <div className="size-9 rounded-xl bg-gradient-to-br from-blue-600 to-teal-500 flex items-center justify-center shrink-0">
            <Smartphone className="size-4.5 text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold leading-tight">Keep PressGo on your phone</p>
            <p className="text-[11px] text-white/70 leading-snug mt-0.5">
              Opens full screen, like an app. No download.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={acceptInstall}
            className="flex-1 bg-white text-gray-900 text-xs font-bold py-2.5 rounded-xl"
          >
            Add to home screen
          </button>
          <button
            onClick={dismissInstallHint}
            className="shrink-0 text-white/70 hover:text-white px-3 py-2.5 text-xs font-bold"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (showLandingPage) {
    return <>
      <LandingPage onGetStarted={() => setAuthStep('login')} />
      {installBanner}
    </>;
  }

  return (
    // On desktop the app is pinned to exactly one viewport (h-screen + overflow-hidden)
    // so every screen — login, OTP, Home, Book, Orders, Profile — occupies the same
    // fixed-size window and scrolls INTERNALLY. Without this the shell just grew to
    // fit its content (the Home tab measured 1255px tall), so each screen was a
    // different height and the whole page scrolled, which is why the post-login
    // screens felt like a different size from the welcome/OTP ones. Mobile keeps
    // natural min-h-screen page flow.
    <div className="min-h-screen bg-slate-100 text-gray-900 flex flex-col font-sans">
      {installBanner}
      {/* Firebase's invisible reCAPTCHA lives outside the phone-frame mockup on purpose.
          That wrapper clips anything past its edges — fine for an actually-invisible
          widget, but when Google decides a login looks risky enough to demand a real
          visible challenge, the challenge iframe rendered inside the clipped container
          becomes impossible to see or solve, and the OTP request just hangs forever
          with no error. Rendering it here, fixed over the whole viewport, means an
          escalated challenge is always visible and solvable regardless of where in the
          UI the OTP form happens to live.
          The wrapper itself must stay pointer-events-none UNCONDITIONALLY — reCAPTCHA
          renders iframes into it constantly even while operating fully invisibly, so
          any rule that flips pointer-events based on "an iframe exists in here" ends up
          permanently blocking clicks/typing on the entire page, not just during an
          actual visible challenge. Only the iframe(s) themselves get pointer-events —
          harmless when they're invisible, since there are no visible pixels to
          intercept clicks through. */}
      <div id="recaptcha-container" className="fixed inset-0 z-[300] flex items-center justify-center pointer-events-none [&_iframe]:pointer-events-auto"></div>

      {/* Global Toast */}
      {toastMessage && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[100] w-[90%] max-w-sm">
          <div className={`flex items-center gap-3 px-4 py-3 rounded-xl shadow-2xl backdrop-blur-md border text-white text-xs font-bold transition-all animate-fade-in ${toastMessage.type === 'error' ? 'bg-blue-500/95 border-blue-400' : toastMessage.type === 'success' ? 'bg-emerald-500/95 border-emerald-400' : 'bg-slate-800/95 border-slate-700'}`}>
            {toastMessage.type === 'error' ? '⚠️' : toastMessage.type === 'success' ? '✅' : 'ℹ️'}
            <div className="flex-1">{toastMessage.message}</div>
          </div>
        </div>
      )}

      {/* Global Modal */}
      {modalConfig && (
        <div className="fixed inset-0 z-[110] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-3xl shadow-2xl max-w-sm w-full p-6 text-left flex flex-col gap-4 transform transition-all scale-100">
            <h3 className="text-lg font-black text-slate-900">{modalConfig.title}</h3>
            <div className="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap max-h-[60vh] overflow-y-auto pr-2">{modalConfig.message}</div>
            <div className="flex gap-3 justify-end mt-2">
              <button 
                onClick={() => setModalConfig(null)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-xl transition-colors"
              >
                {modalConfig.type === 'confirm' ? 'Cancel' : 'Close'}
              </button>
              {modalConfig.type === 'confirm' && (
                <button 
                  onClick={() => {
                    if (modalConfig.onConfirm) modalConfig.onConfirm();
                    setModalConfig(null);
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition-colors shadow-lg shadow-blue-500/30"
                >
                  Confirm
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Simulation Banner Notification */}
      {notification && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-full max-w-sm px-4 animate-bounce">
          <div className="bg-emerald-700 text-white rounded-xl shadow-2xl p-4 border border-emerald-400 flex items-start gap-3">
            <Bell className="size-5 shrink-0 mt-0.5" />
            <div className="flex-1 text-xs font-semibold leading-relaxed">{notification}</div>
          </div>
        </div>
      )}

      {/* Main Top Header */}
      <header className={`border-b border-gray-200 bg-white px-6 py-4 flex items-center justify-between shadow-md relative ${viewMode === 'customer' && currentCustomer ? 'pb-3' : ''}`}>
        {viewMode === 'customer' && currentCustomer ? (
          <>
            <div className="flex items-start gap-2 max-w-[80%]">
              <div className="mt-1 bg-blue-500/20 p-1.5 rounded-full">
                <MapPin className="size-4 text-blue-700" />
              </div>
              <div className="flex flex-col">
                <span className="text-xs font-bold text-gray-900 uppercase tracking-wider flex items-center gap-1">
                  Home <ChevronRight className="size-3 text-gray-500" />
                </span>
                <span className="text-[11px] text-gray-500 truncate mt-0.5">
                  {currentCustomer.apartmentNo}, {currentCustomer.address}
                </span>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              <div className="relative">
                <button 
                  onClick={() => setShowNotifications(!showNotifications)}
                  className="bg-gray-50 border border-gray-200 pl-2.5 pr-3 py-2 rounded-full relative flex items-center justify-center"
                >
                  <Bell className="size-4 text-gray-700" />
                  <span className="text-[11px] font-bold text-gray-700 ml-1 whitespace-nowrap">Alerts</span>
                  {orders.some(o => o.customerPhone === currentCustomer.phone && o.status !== 'Placed') && (
                    <div className="absolute top-0 right-0 size-2 bg-blue-600 rounded-full border border-white animate-pulse"></div>
                  )}
                </button>
                
                {showNotifications && (
                  <div className="absolute top-12 right-0 w-64 bg-gray-50 border border-gray-200 rounded-2xl shadow-2xl z-50 overflow-hidden">
                    <div className="p-3 border-b border-gray-200 flex justify-between items-center bg-white">
                      <span className="text-xs font-bold text-gray-900 uppercase tracking-widest">Notifications</span>
                      <button onClick={() => setShowNotifications(false)} className="text-[11px] font-bold text-gray-500 hover:text-gray-900 px-1">Close</button>
                    </div>
                    <div className="max-h-60 overflow-y-auto">
                      {orders.filter(o => o.customerPhone === currentCustomer.phone).length === 0 ? (
                        <div className="p-4 text-center text-xs text-gray-500">No notifications yet.</div>
                      ) : (
                        orders.filter(o => o.customerPhone === currentCustomer.phone).slice(0, 5).map(o => (
                          <div key={o.id} className="p-3 border-b border-gray-200/80 hover:bg-gray-100 cursor-default">
                            <div className="text-[12px] text-gray-500 mb-0.5">Order {o.id.split('-')[0]}</div>
                            <div className="text-xs font-medium text-gray-900">Status updated to: <span className="text-blue-700">{o.status}</span></div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
              <button 
                // Goes through handleLogout rather than clearing a couple of things by
                // hand. The hand-rolled version left the session token in the browser and
                // never signed out of Firebase, so "log out" removed the name from the
                // screen and left a key that stays valid for thirty days — on a shared or
                // borrowed phone, that is somebody else's account still open.
                onClick={() => customConfirm('Are you sure you want to log out?', handleLogout)}
                className="bg-gray-50 border border-gray-200 pl-2.5 pr-3 py-2 rounded-full text-blue-700 hover:bg-blue-50 hover:border-blue-350 transition-all flex items-center justify-center"
                title="Logout"
              >
                <LogOut className="size-4" strokeWidth={2.5} />
                <span className="text-[11px] font-bold ml-1 whitespace-nowrap">Log out</span>
              </button>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-tr from-blue-500 to-teal-500 shadow-md relative overflow-hidden border border-white/20">
              <div className="absolute inset-0 bg-white/20 rotate-45 transform translate-x-[-10px]"></div>
              <svg viewBox="0 0 48 48" className="size-6 relative z-10" fill="none">
                <path d="M32 8c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke="white" strokeWidth="2.4" strokeLinecap="round" opacity="0.9" />
                <path d="M36 6c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke="white" strokeWidth="2.4" strokeLinecap="round" opacity="0.9" />
                <circle cx="24" cy="9" r="2" stroke="white" strokeWidth="2.8" />
                <path d="M24 11v3" stroke="white" strokeWidth="2.8" strokeLinecap="round" />
                <path d="M24 14 L9 27a2.5 2.5 0 0 0 1.5 4.5h27a2.5 2.5 0 0 0 1.5-4.5L24 14Z" stroke="white" strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round" />
                <path d="M14.5 34h19" stroke="white" strokeWidth="2.8" strokeLinecap="round" />
              </svg>
            </div>
            <div>
              <h1 className="font-display text-xl font-semibold tracking-tight m-0 p-0 text-left bg-clip-text text-transparent bg-gradient-to-r from-blue-600 to-teal-500">PressGo</h1>
              <p className="text-xs text-gray-500 text-left font-medium">Premium Ironing & Care</p>
            </div>
          </div>
        )}

        {/* View toggles visible only when in Dual/Admin Mode to return to Customer mode */}
        {viewMode !== 'customer' && (
          <button 
            onClick={() => setViewMode('customer')}
            className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold shadow-sm transition-all"
          >
            <Smartphone className="size-3.5" /> Exit Admin View
          </button>
        )}
      </header>

      {/* Main Workspace Layout */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row p-0 sm:p-6 gap-6 justify-center max-w-7xl mx-auto w-full">

        {/* --- 1. CUSTOMER & RIDER MOBILE APP VIEW ---
             Hidden on small screens while in dual (admin) mode — on an actual phone,
             showing a shrunk customer-app preview next to the admin dashboard left no
             usable room for either. Admin gets the full screen; "Exit Admin View"
             still gets you back to the plain customer app. */}
        {['customer', 'dual', 'rider'].includes(viewMode) && (
          <div className={`flex-1 min-h-0 flex-col items-center mx-auto ${viewMode === 'dual' ? 'max-w-[400px] hidden lg:flex' : 'w-full flex'}`}>

            {/* Phone shell container — the decorative bezel/notch is only useful for the
                admin's side-by-side "here's what the customer sees" preview (dual mode).
                For the real customer/rider experience this used to force every visitor,
                including desktop browsers, into a tiny fixed-aspect phone silhouette —
                looked like a toy on desktop and wasted screen edge on an actual phone.
                Full-bleed on mobile, a plain full-height card (no fake bezel) on desktop. */}
            <div className={viewMode === 'dual'
              ? "w-full aspect-[9/19.5] border-8 border-gray-200 bg-slate-50 rounded-[40px] shadow-2xl flex flex-col overflow-hidden relative border-t-[12px] border-b-[12px]"
              : "w-full flex-1 min-h-[100dvh] sm:min-h-0 flex flex-col relative"
            }>

              {/* Camera Notch simulation — dual-mode preview only */}
              {viewMode === 'dual' && (
                <div className="absolute top-2 left-1/2 -translate-x-1/2 w-28 h-4 bg-gray-100 rounded-full z-20"></div>
              )}

              {/* Inside Mobile App Viewport — full width all the way, no cap here (a
                  capped/centered column left visible empty page background on either
                  side, which read as unwanted white margins rather than a full page).
                  Photo elements that would otherwise stretch panoramic-wide at this
                  width (the hero carousel below) get their own max-width instead. */}
              <div
                className="flex-1 flex flex-col overflow-y-auto sm:overflow-visible px-4 pt-8 pb-4 w-full"
                style={!currentCustomer ? {
                  background: 'radial-gradient(circle at 15% -10%, rgba(37,99,235,0.40), transparent 55%), radial-gradient(circle at 108% 15%, rgba(6,182,212,0.42), transparent 50%), linear-gradient(160deg, #E3F3FF 0%, #D5EBFC 45%, #C7E6F5 100%)'
                } : { background: 'radial-gradient(circle at 15% 0%, rgba(37,99,235,0.10), transparent 45%), radial-gradient(circle at 100% 20%, rgba(6,182,212,0.12), transparent 40%), linear-gradient(180deg, #F0F9FF 0%, #E8F6FC 100%)' }}
              >
                
                {/* Rider Portal View */}
                {viewMode === 'rider' ? (
                  <div className="flex-1 flex flex-col gap-4 text-gray-900 w-full max-w-lg mx-auto">
                    <div className="flex items-center justify-between pb-4 border-b border-gray-200">
                      <div>
                        <h2 className="text-xl font-bold">Rider Portal</h2>
                        <p className="text-xs text-amber-700">Delivery Dashboard</p>
                      </div>
                      <button 
                        onClick={() => setViewMode('customer')}
                        className="bg-gray-200 hover:bg-gray-300 rounded-full px-3 py-2 flex items-center gap-1.5 text-gray-700"
                      >
                        <X className="size-3.5" />
                        <span className="text-[12px] font-bold">Exit</span>
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto space-y-4 pb-10">
                      {orders.filter(o => !['Delivered', 'Cancelled'].includes(o.status)).length === 0 ? (
                        <div className="text-center text-gray-500 py-10 text-sm">No active tasks today. Relax!</div>
                      ) : (
                        orders.filter(o => !['Delivered', 'Cancelled'].includes(o.status)).map(order => (
                          <div key={order.id} className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex flex-col gap-3">
                            <div className="flex justify-between items-start">
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[12px] bg-indigo-500/20 text-indigo-400 px-2 py-0.5 rounded-full font-bold">{order.id}</span>
                                  {/* What the customer paid extra for, and by when it has
                                      to be back. The rider card never showed it, so the
                                      one order that had to be returned the same day looked
                                      exactly like the one that had three. */}
                                  {order.speed === 'Urgent' ? (
                                    <span className="text-[11px] bg-red-500/20 text-red-700 px-2 py-0.5 rounded-full font-bold">URGENT · same day</span>
                                  ) : order.speed === 'Express' ? (
                                    <span className="text-[11px] bg-amber-500/25 text-amber-800 px-2 py-0.5 rounded-full font-bold">EXPRESS · next day</span>
                                  ) : null}
                                </div>
                                <h4 className="font-semibold text-sm mt-1">{order.customerName}</h4>
                                <div className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                                  <Phone className="size-3" /> {order.customerPhone}
                                </div>
                              </div>
                              <div className="text-right">
                                <span className="text-[12px] bg-gray-200 text-gray-700 px-2 py-0.5 rounded font-bold">{order.status}</span>
                                <div className="text-xs font-bold mt-1 text-emerald-700">₹{order.total}</div>
                              </div>
                            </div>

                            {/* Wraps rather than truncating. A flat number cut off at
                                "B-301, Lake View, 12th Main, Indiran…" is the half you
                                cannot deliver to, and the rider had no way to see the
                                rest without opening the admin screen. */}
                            <div className="bg-gray-50 p-2.5 rounded-xl flex items-start gap-2">
                              <MapPin className="size-4 text-blue-700 shrink-0 mt-0.5" />
                              <div className="text-xs text-gray-700 leading-snug break-words">{order.apartmentNo}, {order.address}</div>
                            </div>

                            {/* When the customer asked to be collected. The card showed who
                                and where but never when, so the only way to plan a round was
                                to open each order in the admin screen. */}
                            <div className="bg-blue-50 border border-blue-100 p-2.5 rounded-xl flex items-center gap-2">
                              <Clock className="size-4 text-blue-700 shrink-0" />
                              <div className="text-xs text-blue-900">
                                <span className="font-bold">{order.pickupDate}</span>
                                {order.pickupTime && <span className="text-blue-800"> · {order.pickupTime}</span>}
                              </div>
                            </div>

                            {order.specialInstructions && (
                              <div className="bg-amber-50 border border-amber-200 p-2.5 rounded-xl text-[11px] text-amber-900 italic">
                                “{order.specialInstructions}”
                              </div>
                            )}

                            <div className="grid grid-cols-2 gap-2 mt-1">
                              <a 
                                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(order.apartmentNo + ', ' + order.address)}`}
                                target="_blank"
                                rel="noreferrer"
                                className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold py-2 rounded-xl flex items-center justify-center gap-1"
                              >
                                <Navigation className="size-3.5" /> Navigate
                              </a>
                              <a 
                                href={`tel:${order.customerPhone}`}
                                className="bg-gray-200 hover:bg-gray-300 text-gray-900 text-xs font-bold py-2 rounded-xl flex items-center justify-center gap-1"
                              >
                                <Phone className="size-3.5" /> Call
                              </a>
                            </div>

                            {/* Count the bags at the door and tag them before leaving.
                                Nothing else in the app knows how many bags an order is,
                                so until this is set there is no way to tell at delivery
                                whether anything was left behind. */}
                            {order.status !== 'Delivered' && order.status !== 'Cancelled' && (() => {
                              const bags = bagDraft[order.id] ?? (order.bagCount || 0);
                              const saved = order.bagCount || 0;
                              const step = (by: number) => setBagDraft(d => ({ ...d, [order.id]: Math.max(0, Math.min(50, bags + by)) }));
                              return (
                                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex flex-col gap-2.5 mt-1">
                                  {/* Label on its own line: at 375px the stepper and the
                                      button already fill the row, and letting the label
                                      share it wraps "Bags collected" onto two lines and
                                      squashes the controls. */}
                                  <div className="flex flex-col gap-2">
                                    <span className="text-[11px] font-bold text-amber-900 uppercase tracking-wide">Bags collected</span>
                                    <div className="flex items-center gap-2">
                                      <button
                                        onClick={() => step(-1)}
                                        aria-label="One bag fewer"
                                        className="size-8 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold text-base leading-none disabled:opacity-30"
                                        disabled={bags === 0}
                                      >−</button>
                                      <span className="w-7 text-center text-lg font-extrabold text-amber-900 tabular-nums">{bags}</span>
                                      <button
                                        onClick={() => step(1)}
                                        aria-label="One bag more"
                                        className="size-8 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold text-base leading-none"
                                      >+</button>
                                      <button
                                        onClick={() => setBagCount(order.id, bags)}
                                        disabled={bags === saved}
                                        className="bg-amber-600 hover:bg-amber-700 disabled:opacity-30 disabled:pointer-events-none text-white px-3 h-8 rounded-lg text-[12px] font-bold"
                                      >
                                        {saved === 0 ? 'Save' : 'Update'}
                                      </button>
                                    </div>
                                  </div>
                                  {bags > 0 ? (
                                    <div className="flex flex-col gap-1.5">
                                      <span className="text-[11px] text-amber-800">Write one of these on each bag tag:</span>
                                      <div className="flex flex-wrap gap-1.5">
                                        {bagTags(order.id, bags).map(tag => (
                                          <span key={tag} className="bg-white border border-amber-300 text-amber-900 font-mono font-bold text-[13px] px-2 py-1 rounded-md">
                                            {tag}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-amber-800">Not counted yet — count the bags before you mark this picked up.</span>
                                  )}
                                </div>
                              );
                            })()}

                            {/* The whole cycle, not just its two ends. Ironing and Ready were
                                admin-only buttons, so someone running the shop single-handed
                                had to borrow the owner PIN — which also hands over the customer
                                list, the prices and the takings — just to say the clothes were
                                on the board. The server always let a rider set these; only the
                                buttons were missing. A step forward may be skipped, so a
                                same-day job can go straight to Delivered, but nothing moves
                                backwards. */}
                            <div className="grid grid-cols-2 gap-2 mt-1 border-t border-gray-200 pt-3">
                              {(() => {
                                const flow = ['Placed', 'Picked Up', 'Ironing', 'Ready', 'Delivered'];
                                const reached = flow.indexOf(order.status);
                                const steps: { to: 'Picked Up' | 'Ironing' | 'Ready' | 'Delivered', label: string, colour: string }[] = [
                                  { to: 'Picked Up', label: 'Mark Picked', colour: 'bg-amber-600 hover:bg-amber-700' },
                                  { to: 'Ironing', label: 'Start Ironing', colour: 'bg-blue-600 hover:bg-blue-700' },
                                  { to: 'Ready', label: 'Mark Ready', colour: 'bg-cyan-700 hover:bg-cyan-800' },
                                  { to: 'Delivered', label: 'Mark Delivered', colour: 'bg-emerald-700 hover:bg-emerald-800' },
                                ];
                                return steps.map(step => (
                                  <button
                                    key={step.to}
                                    onClick={() => updateOrderStatus(order.id, step.to)}
                                    disabled={reached < 0 || reached >= flow.indexOf(step.to)}
                                    className={`${step.colour} disabled:opacity-25 disabled:pointer-events-none text-white text-[12px] font-bold py-2 rounded-xl uppercase tracking-wide`}
                                  >
                                    {step.label}
                                  </button>
                                ));
                              })()}
                            </div>

                            {/* Collecting the money, from the rider's own phone.

                                The customer scans a code on somebody else's screen with
                                their own app, which is the one payment route that behaves
                                identically on every phone — no upi:// link, no scheme
                                handler, nothing for the operating system to route wrongly.
                                The amount is already in the code, so nobody types a figure
                                and nobody mistypes one.

                                Only while the money is still owed: a card that offers to
                                collect a payment already taken is how a customer gets
                                charged twice. */}
                            {order.paymentStatus === 'Pending' && upiDetails.id && (
                              <button
                                onClick={() => setCollectFor(order.id)}
                                className="bg-emerald-700 hover:bg-emerald-800 text-white text-[12px] font-bold py-2.5 rounded-xl flex items-center justify-center gap-1.5"
                              >
                                Collect ₹{order.total} — show QR
                              </button>
                            )}

                            {/* Appears once the order reaches a step the customer cares
                                about, and stays until it moves on, so a message missed in
                                the moment can still be sent from the doorstep. */}
                            {whatsappLink(order) && (
                              <a
                                href={whatsappLink(order)!}
                                target="_blank"
                                rel="noreferrer"
                                className="bg-[#25D366] hover:brightness-95 text-white text-[12px] font-bold py-2.5 rounded-xl flex items-center justify-center gap-1.5"
                              >
                                <MessageCircle className="size-3.5" /> Tell {order.customerName.split(' ')[0]} on WhatsApp
                              </a>
                            )}

                            {/* Tell the customer who is coming and roughly when. Saved against
                                the order and shown on their tracking screen, so they stop having
                                to ring the shop to ask. */}
                            {order.status !== 'Delivered' && order.status !== 'Cancelled' && (
                              <div className="flex gap-2 mt-2">
                                <input
                                  value={etaDraft[order.id] ?? (order.eta || '')}
                                  onChange={e => setEtaDraft(d => ({ ...d, [order.id]: e.target.value }))}
                                  placeholder="ETA e.g. about 30 mins"
                                  className="flex-1 bg-white border border-gray-200 rounded-xl px-3 py-2 text-[12px] text-gray-900 outline-none focus:border-blue-500"
                                />
                                <button
                                  onClick={() => setDeliveryContact(order.id, etaDraft[order.id] ?? (order.eta || ''))}
                                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 rounded-xl text-[12px] font-bold"
                                >
                                  Tell
                                </button>
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>

                    {/* The collection screen: one order's code, filling the phone.

                        Rendered once for whichever order is being collected rather than
                        per card, so only one can ever be open and there is no question
                        which amount is on screen. */}
                    {collectFor && (() => {
                      const o = orders.find(x => x.id === collectFor);
                      if (!o) return null;
                      return (
                        <div
                          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
                          onClick={() => setCollectFor(null)}
                        >
                          <div
                            className="bg-white rounded-3xl p-5 w-full max-w-sm flex flex-col items-center gap-3"
                            onClick={e => e.stopPropagation()}
                          >
                            <div className="text-[12px] font-bold text-gray-500 uppercase tracking-wide">{o.id}</div>
                            <div className="text-4xl font-extrabold text-gray-900 tabular-nums">₹{o.total}</div>

                            {/* White, padded, and large. A code rendered small or on a
                                tinted panel is one the customer's camera gives up on,
                                and they are scanning at arm's length in a corridor. */}
                            <img
                              src={upiQrSrc(upiDetails.id, 420, upiDetails.payeeName, o.total)}
                              alt={`Scan to pay ₹${o.total}`}
                              className="w-60 h-60 object-contain bg-white p-2 rounded-xl border border-gray-200"
                            />

                            <div className="text-center">
                              {upiDetails.payeeName && (
                                <div className="text-sm font-bold text-gray-900">{upiDetails.payeeName}</div>
                              )}
                              <div className="text-[12px] text-gray-500 select-all">{upiDetails.id}</div>
                            </div>

                            <p className="text-[12px] text-gray-600 text-center leading-snug">
                              Ask the customer to scan this with any UPI app.
                              The amount is already filled in.
                            </p>

                            {/* Behind a confirm: this tells the customer by SMS that their
                                payment is in, so a mis-tap at a doorway is a message the
                                shop cannot take back. */}
                            <button
                              onClick={() => customConfirm(
                                `Has ₹${o.total} actually arrived in your UPI app? The customer will be told their payment is confirmed.`,
                                () => { markOrderPaid(o.id); setCollectFor(null); }
                              )}
                              className="w-full bg-emerald-700 hover:bg-emerald-800 text-white font-bold py-3 rounded-xl text-sm"
                            >
                              Payment received
                            </button>
                            <button
                              onClick={() => setCollectFor(null)}
                              className="w-full bg-gray-100 hover:bg-gray-200 text-gray-900 font-bold py-2.5 rounded-xl text-[12px]"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : !currentCustomer ? (
                  <div className={`flex-1 flex flex-col gap-6 w-full max-w-lg mx-auto ${authStep === 'welcome' ? 'justify-start' : 'justify-center'}`}>
                    {authStep === 'welcome' ? (
                      <>
                        {/* Brand mark — a custom hanger-and-steam glyph, not a stock icon */}
                        <div className="flex flex-col items-center gap-3 relative">
                          <div className="absolute -top-6 size-40 bg-gradient-to-br from-blue-400 via-cyan-300 to-teal-300 rounded-full blur-3xl opacity-60 pointer-events-none"></div>

                          <div className="relative size-20 rounded-[24px] bg-gradient-to-br from-blue-600 via-cyan-500 to-teal-500 shadow-lg shadow-blue-500/40 flex items-center justify-center border-[3px] border-white overflow-hidden">
                            <div className="absolute inset-0 bg-gradient-to-tr from-white/0 via-white/5 to-white/35"></div>
                            <svg viewBox="0 0 48 48" className="size-11 relative z-10" fill="none">
                              {/* Steam rising off the hanger */}
                              <path d="M32 8c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke="white" strokeWidth="2.2" strokeLinecap="round" opacity="0.9" />
                              <path d="M36 6c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke="white" strokeWidth="2.2" strokeLinecap="round" opacity="0.9" />
                              {/* Hook */}
                              <circle cx="24" cy="9" r="2" stroke="white" strokeWidth="2.6" />
                              <path d="M24 11v3" stroke="white" strokeWidth="2.6" strokeLinecap="round" />
                              {/* Hanger body */}
                              <path d="M24 14 L9 27a2.5 2.5 0 0 0 1.5 4.5h27a2.5 2.5 0 0 0 1.5-4.5L24 14Z" stroke="white" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" />
                              <path d="M14.5 34h19" stroke="white" strokeWidth="2.6" strokeLinecap="round" />
                            </svg>
                          </div>

                          <div className="text-center flex flex-col items-center gap-3 relative">
                            <div className="bg-gradient-to-r from-blue-600 via-cyan-500 to-teal-600 rounded-2xl px-6 py-1.5 shadow-lg shadow-blue-500/30">
                              <h2 className="font-display text-4xl font-bold text-white tracking-tight">PressGo</h2>
                            </div>
                            <p className="flex items-center gap-2 text-sm font-extrabold text-blue-600 tracking-wide">
                              <Sparkles className="size-3.5 text-cyan-500 animate-spark shrink-0" />
                              <span className="text-shimmer">Pressed to perfection, picked up at your door.</span>
                              <Sparkles className="size-3.5 text-cyan-500 animate-spark shrink-0" style={{ animationDelay: '0.8s' }} />
                            </p>
                          </div>
                        </div>

                        {/* Rotating hero carousel — three slides, auto-advancing every 4s.
                            flex-1 (not a fixed height) so it grows to fill whatever room is
                            left above the button instead of leaving a blank gap on taller
                            screens, while min-h keeps it from getting too small on short ones. */}
                        <div className="relative w-full flex-1 min-h-[200px] rounded-3xl overflow-hidden shadow-xl shadow-blue-500/25">
                          {LOGIN_HERO_SLIDES.map((slide, i) => (
                            <div
                              key={slide.title}
                              className="absolute inset-0 transition-opacity duration-700 ease-out"
                              style={{ opacity: i === loginHeroIndex ? 1 : 0 }}
                            >
                              <img
                                src={slide.img}
                                alt=""
                                className="absolute inset-0 w-full h-full object-cover"
                                style={{ filter: 'saturate(1.1) contrast(1.05)' }}
                              />
                              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-transparent" />
                              <div className="absolute inset-x-0 bottom-0 p-4">
                                <h3 className="font-display italic text-white text-lg font-semibold leading-tight tracking-tight drop-shadow-md">{slide.title}</h3>
                                <p className="text-white/80 text-[10.5px] leading-snug mt-0.5 max-w-[88%]">{slide.subtitle}</p>
                              </div>
                            </div>
                          ))}
                          <div className="absolute bottom-3 right-4 flex gap-1.5">
                            {LOGIN_HERO_SLIDES.map((_, i) => (
                              <button
                                key={i}
                                onClick={() => setLoginHeroIndex(i)}
                                aria-label={`Show slide ${i + 1}`}
                                className={`h-1.5 rounded-full transition-all ${i === loginHeroIndex ? 'w-5 bg-white' : 'w-1.5 bg-white/45'}`}
                              />
                            ))}
                          </div>
                        </div>

                        <button
                          onClick={() => setAuthStep('login')}
                          className="w-full shrink-0 bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-xl text-sm font-bold shadow-lg shadow-blue-600/30 active:translate-y-0.5"
                        >
                          Get Started
                        </button>
                      </>
                    ) : (
                      <>
                        {/* Compact header for verification/registration — small brand lockup, plus a
                            back arrow at every step so there's always a way out without logging in:
                            phone entry backs out to Welcome, OTP entry backs out to phone entry
                            (clearing the stale code so a leftover digit sequence is never shown
                            again after coming back around). */}
                        <div className="flex items-center gap-3 mb-1">
                          {(authStep === 'login' || authStep === 'otp') && (
                            <button
                              onClick={() => {
                                if (authStep === 'otp') {
                                  setAuthOTP('');
                                  setAuthStep('login');
                                } else {
                                  setAuthStep('welcome');
                                }
                              }}
                              aria-label="Back"
                              className="flex items-center gap-1 pl-2 pr-3 py-2 -ml-2 rounded-full text-blue-700 hover:bg-blue-100/60 transition-colors"
                            >
                              <ArrowLeft className="size-4" />
                              <span className="text-[12px] font-bold">Back</span>
                            </button>
                          )}
                          <div className="flex items-center gap-2">
                            <div className="size-9 rounded-xl bg-gradient-to-br from-blue-600 via-cyan-500 to-teal-500 shadow-md flex items-center justify-center border-2 border-white shrink-0">
                              <svg viewBox="0 0 48 48" className="size-5" fill="none">
                                <path d="M32 8c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke="white" strokeWidth="3" strokeLinecap="round" opacity="0.9" />
                                <path d="M36 6c0 1.2-1.6 1.2-1.6 2.4s1.6 1.2 1.6 2.4" stroke="white" strokeWidth="3" strokeLinecap="round" opacity="0.9" />
                                <circle cx="24" cy="9" r="2" stroke="white" strokeWidth="3.4" />
                                <path d="M24 11v3" stroke="white" strokeWidth="3.4" strokeLinecap="round" />
                                <path d="M24 14 L9 27a2.5 2.5 0 0 0 1.5 4.5h27a2.5 2.5 0 0 0 1.5-4.5L24 14Z" stroke="white" strokeWidth="3.4" strokeLinejoin="round" strokeLinecap="round" />
                                <path d="M14.5 34h19" stroke="white" strokeWidth="3.4" strokeLinecap="round" />
                              </svg>
                            </div>
                            <span className="font-display text-lg font-bold text-transparent bg-clip-text bg-gradient-to-r from-blue-600 to-teal-600 tracking-tight">PressGo</span>
                          </div>
                        </div>

                        {authStep === 'login' && (
                          <p className="text-sm text-gray-600 -mt-2 mb-1">Enter your mobile number to continue.</p>
                        )}

                    {authStep === 'login' && (
                      <div className="flex flex-col gap-4">
                        <div className="flex flex-col gap-1.5 text-left">
                          <label className="text-[12px] font-bold text-gray-500 uppercase">Mobile Number</label>
                          <div className="flex gap-2 items-center bg-white border border-gray-200 rounded-xl px-3 py-2">
                            <span className="text-gray-500 text-sm font-semibold">+91</span>
                            <input 
                              type="tel"
                              value={authPhone}
                              onChange={e => setAuthPhone(e.target.value.replace(/\D/g, '').slice(0,10))}
                              autoComplete="off"
                              className="bg-transparent text-sm text-gray-900 w-full outline-none"
                            />
                          </div>
                        </div>
                        <button
                          onClick={handleSendOTP}
                          disabled={isSendingOtp}
                          className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed text-white py-2.5 rounded-xl text-sm font-semibold shadow-md active:translate-y-0.5"
                        >
                          {isSendingOtp ? 'Sending OTP…' : 'Send OTP Verification'}
                        </button>

                        {/* Email fallback. Phone OTP runs through Firebase, which depends on a
                            Google account we do not fully control; email sending only depends
                            on our own domain. Deliberately understated — it works for customers
                            who have linked an email, so it is a way back in rather than a
                            second front door. */}
                        {!emailLoginOpen ? (
                          <button
                            onClick={() => setEmailLoginOpen(true)}
                            className="text-[12px] text-blue-700 hover:text-blue-800 underline self-center"
                          >
                            Not receiving the SMS? Sign in with email
                          </button>
                        ) : (
                          <div className="flex flex-col gap-2 text-left border-t border-gray-200 pt-4">
                            <label className="text-[12px] font-bold text-gray-500 uppercase">Email Address</label>
                            <input
                              type="email"
                              value={authEmail}
                              onChange={e => setAuthEmail(e.target.value)}
                              placeholder="you@example.com"
                              className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-sm text-gray-900 outline-none focus:border-blue-500"
                            />
                            {emailCodeSent && (
                              <input
                                type="text" inputMode="numeric" maxLength={6}
                                value={authEmailCode}
                                onChange={e => setAuthEmailCode(e.target.value.replace(/\D/g, ''))}
                                placeholder="6-digit code"
                                className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-sm text-gray-900 outline-none focus:border-blue-500 tracking-widest"
                              />
                            )}
                            <button
                              onClick={emailCodeSent ? handleVerifyEmailOtp : handleSendEmailOtp}
                              disabled={isEmailBusy}
                              className="w-full bg-gray-900 hover:bg-black disabled:bg-gray-400 text-white py-2.5 rounded-xl text-sm font-semibold shadow-md"
                            >
                              {isEmailBusy ? 'Please wait…' : emailCodeSent ? 'Verify & Sign In' : 'Email me a code'}
                            </button>
                            <p className="text-[11px] text-gray-500">
                              Works if you've added an email to your profile. Otherwise sign in by mobile once and add one.
                            </p>
                          </div>
                        )}

                        {/* Admin Login Gateway Switcher */}
                        <div className="mt-8 pt-4 flex flex-col items-center gap-2 pb-2">
                          {showConsoleInput ? (
                            <div className="flex gap-2 items-center animate-fade-in">
                              <input 
                                type="password"
                                maxLength={4}
                                placeholder="PIN"
                                value={adminPin}
                                onChange={e => setAdminPin(e.target.value.replace(/\D/g, ''))}
                                className="bg-gray-50 border border-gray-200 rounded-lg px-2 py-1.5 text-xs text-gray-900 w-20 text-center outline-none focus:border-blue-500"
                              />
                              <button
                                onClick={handleAdminAccess}
                                className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-[12px] px-3.5 py-1.5 rounded-lg transition-colors"
                              >
                                Go
                              </button>
                              <button 
                                onClick={() => setShowConsoleInput(false)}
                                className="text-gray-500 hover:text-gray-600 text-xs px-1"
                              >
                                ✕
                              </button>
                            </div>
                          ) : (
                            <button 
                              onClick={() => setShowConsoleInput(true)}
                              className="text-[12px] font-bold text-gray-500 hover:text-blue-700 transition-colors uppercase tracking-wider"
                            >
                              Admin Login
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {authStep === 'otp' && (
                      <div className="flex flex-col gap-4">
                        <div className="flex flex-col gap-1.5 text-left">
                          <label className="text-[12px] font-bold text-gray-500 uppercase">Enter Verification OTP</label>
                          <p className="text-[11px] text-gray-600 -mt-0.5 normal-case font-normal">
                            Please enter the 6-digit code we sent to <strong className="text-gray-900">+91 {authPhone}</strong>
                          </p>
                          <input 
                            type="password"
                            maxLength={6}
                            value={authOTP}
                            onChange={e => setAuthOTP(e.target.value.replace(/\D/g, ''))}
                            autoComplete="one-time-code"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-center text-lg font-bold tracking-widest text-gray-900 outline-none"
                          />
                        </div>
                        <button 
                          onClick={handleVerifyOTP}
                          disabled={isVerifyingOtp}
                          className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed text-white py-2.5 rounded-xl text-sm font-semibold shadow-md active:translate-y-0.5"
                        >
                          {isVerifyingOtp ? 'Verifying…' : 'Verify & Continue'}
                        </button>
                        <p className="text-[11px] text-gray-500 -mt-1">Didn't get a code? You can request a new one once the timer below finishes.</p>
                        <div className="flex justify-between items-center text-xs text-gray-500 mt-1">
                          <button
                            onClick={handleSendOTP}
                            disabled={resendCooldown > 0 || isSendingOtp}
                            className="text-blue-700 hover:underline disabled:text-gray-400 disabled:no-underline disabled:cursor-not-allowed"
                          >
                            {isSendingOtp ? 'Sending…' : resendCooldown > 0 ? `Resend OTP in ${resendCooldown}s` : 'Resend OTP'}
                          </button>
                          <button onClick={() => { setAuthOTP(''); setAuthStep('login'); }} className="text-blue-700 hover:underline">Change Number</button>
                        </div>
                      </div>
                    )}

                    {authStep === 'register' && (
                      <div className="flex flex-col gap-3 max-h-[380px] overflow-y-auto pr-1">
                        <h3 className="text-sm font-bold text-gray-900 text-left">Setup New Account</h3>
                        <div className="flex flex-col gap-1 text-left mt-1">
                          <label className="text-[11px] font-semibold text-gray-500 uppercase">Full Name</label>
                          <input 
                            type="text"
                            value={authName}
                            onChange={e => setAuthName(e.target.value)}
                            autoComplete="off"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none"
                          />
                        </div>
                        <div className="flex flex-col gap-1 text-left">
                          <label className="text-[11px] font-semibold text-gray-500 uppercase">Apartment / Flat Number</label>
                          <input 
                            type="text"
                            value={authApartment}
                            onChange={e => setAuthApartment(e.target.value)}
                            autoComplete="off"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none"
                          />
                        </div>
                        <div className="flex flex-col gap-1 text-left">
                          <label className="text-[11px] font-semibold text-gray-500 uppercase">Street Address / Landmark</label>
                          <textarea 
                            value={authAddress}
                            onChange={e => setAuthAddress(e.target.value)}
                            autoComplete="off"
                            rows={3}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none resize-none"
                          />
                        </div>
                        <div className="flex flex-col gap-1 text-left">
                          <label className="text-[11px] font-semibold text-gray-500 uppercase">Referral Code (Optional)</label>
                          <input 
                            type="text"
                            value={authReferredBy}
                            onChange={e => setAuthReferredBy(e.target.value)}
                            autoComplete="off"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500 uppercase"
                          />
                        </div>
                        <button
                          onClick={handleRegister}
                          className="w-full bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-sm font-semibold shadow-md mt-2"
                        >
                          Complete Sign Up
                        </button>
                      </div>
                    )}
                      </>
                    )}
                  </div>
                ) : (
                  // --- Active Customer Screens ---
                  <div className="flex-1 flex flex-col justify-between w-full max-w-lg sm:max-w-2xl mx-auto">
                    
                    {/* Customer Top App Bar */}
                    <div className="flex items-center justify-between pb-3 border-b border-gray-200 mb-4">
                      {customerActiveTab === 'home' ? (
                        <div className="flex items-center gap-3">
                          <div className="size-10 rounded-full bg-blue-600 flex items-center justify-center text-white font-bold text-xl shadow-lg">
                            {currentCustomer.name.charAt(0).toUpperCase()}
                          </div>
                          <div className="text-left">
                            <div className="text-[12px] text-blue-600 font-bold tracking-wide uppercase">Warm Welcome Back</div>
                            <div className="text-sm font-black text-gray-900 max-w-[160px] truncate">{currentCustomer.name}</div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-3">
                          <button 
                            onClick={() => setCustomerActiveTab('home')}
                            className="flex items-center gap-1 pl-2 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-600 hover:text-blue-700 transition-colors"
                          >
                            <ArrowLeft className="size-4" />
                            <span className="text-[12px] font-bold">Back</span>
                          </button>
                          <h2 className="text-sm font-bold text-gray-900 uppercase tracking-wide">
                            {customerActiveTab === 'order' ? 'Place Order' : 
                             customerActiveTab === 'prices' ? 'Pricing' :
                             customerActiveTab === 'history' ? 'My Orders' : 
                             customerActiveTab === 'notifications' ? 'Notifications' : 
                             customerActiveTab === 'rewards' ? 'Refer & Earn' :
                             customerActiveTab === 'profile' ? 'My Profile' :
                             customerActiveTab === 'subscriptions' ? 'Prime Plans' : 'Support'}
                          </h2>
                        </div>
                      )}
                    </div>

                    {/* Customer Screen Switcher */}
                    <div className="flex-1 flex flex-col overflow-y-auto sm:overflow-visible">
                      
                      {/* HOME TAB */}
                      {customerActiveTab === 'home' && (
                        <div className="flex flex-col gap-4">
                          
                          {/* The flash strip advertised 35% off a Prime subscription that
                              has been switched off for as long as anyone can remember. An
                              offer nobody can accept is worse than no offer: the customer
                              goes looking for it, fails, and trusts the next price less. */}

                          {/* Asks for a backup email while phone sign-in still works. The
                              fallback matches on an email already on file, so anyone without
                              one is locked out precisely when it would be needed — which
                              means this has to be asked before there's a problem, not after.
                              Captured inline rather than linking to Profile; a second screen
                              is where these prompts get abandoned. */}
                          {currentCustomer && !currentCustomer.email && !backupEmailDismissed && (
                            <div className="bg-white border border-blue-200 rounded-2xl p-3.5 flex flex-col gap-2 shadow-sm">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-xs font-bold text-gray-900">Add a backup sign-in email</p>
                                  <p className="text-[11px] text-gray-500 leading-snug mt-0.5">
                                    So you can still get in if an SMS doesn't arrive. Takes a second.
                                  </p>
                                </div>
                                <button
                                  onClick={() => { setBackupEmailDismissed(true); localStorage.setItem('pressgo_backup_email_dismissed', '1'); }}
                                  className="text-[11px] text-gray-400 hover:text-gray-600 shrink-0"
                                  aria-label="Dismiss"
                                >
                                  Not now
                                </button>
                              </div>
                              <div className="flex gap-2">
                                <input
                                  type="email"
                                  value={profileEmail}
                                  onChange={e => setProfileEmail(e.target.value)}
                                  placeholder="you@example.com"
                                  className="flex-1 bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                                />
                                <button
                                  onClick={saveProfileEmail}
                                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 rounded-xl text-xs font-semibold shadow-sm"
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Welcome User Greeting */}
                          <div className="text-left mt-1 animate-slide-up">
                            <h3 className="font-display italic text-2xl font-semibold text-gray-900 leading-tight">Hello, {currentCustomer?.name || 'Friend'} 👋</h3>
                            <p className="flex items-center gap-1.5 text-[12px] font-bold mt-1">
                              <Sparkles className="size-3 text-cyan-500 animate-spark shrink-0" />
                              <span className="text-shimmer text-blue-600">Experience premium fabric care tailored just for you.</span>
                            </p>
                          </div>

                          {/* Deliberately a single column, not a grid. A two-column layout
                              was tried here and read as scattered: these cards have wildly
                              different natural heights (a wallet strip next to a tall
                              category picker), so side-by-side leaves ragged gaps with no
                              visual rhythm. One column at a comfortable reading width is
                              the standard treatment for a mobile-first app on desktop. */}
                          <div className="flex flex-col gap-4">

                          {/* Promotional Slide Banner */}
                          <div className="bg-gradient-to-r from-blue-700 to-teal-500 rounded-2xl p-0 text-left shadow-lg shadow-blue-600/15 relative overflow-hidden h-48 lg:h-56 flex items-center justify-center group animate-slide-up stagger-1">
                            <div className="absolute inset-0 flex transition-transform duration-1000 ease-in-out" style={{ transform: `translateX(-${currentSlide * 100}%)` }}>
                              {slideImages.map((src, index) => (
                                <div key={index} className="relative w-full h-full shrink-0">
                                  <img
                                    src={src}
                                    alt={`Hero Banner ${index + 1}`}
                                    className="w-full h-full object-cover"
                                    style={{ filter: 'saturate(1.15) contrast(1.05)' }}
                                  />
                                  {/* Lighter than before — the photo itself should read as the
                                      hero, not just a tint behind a solid color block. */}
                                  <div className="absolute inset-0 bg-gradient-to-t from-blue-950/85 via-blue-900/25 to-transparent"></div>
                                </div>
                              ))}
                            </div>
                            <div className="relative z-10 px-5 w-full">
                              {/* This said "Get 0% off your first order" once the welcome
                                  discount was turned off, which reads as a joke at the
                                  customer's expense. The discount line now appears only
                                  while there is a discount. It also promised steam care —
                                  the shop irons by hand, and claiming otherwise is a
                                  complaint waiting at the door. */}
                              <h4 className="font-display italic font-bold text-xl text-white drop-shadow-md">Hand-ironed, collected and returned</h4>
                              <p className="text-[13px] text-white/95 mt-1.5 max-w-[230px] leading-relaxed drop-shadow-md">
                                {pricingRules.welcomePercent > 0
                                  ? `Get ${Math.round(pricingRules.welcomePercent * 100)}% off your first order of ₹${pricingRules.welcomeMinOrder} or more.`
                                  : 'Pickup and delivery to your door, at the shop’s own prices.'}
                              </p>
                              {pricingRules.welcomePercent > 0 && (
                                <span className="inline-block bg-white text-blue-600 text-[11px] font-bold px-2.5 py-1 rounded-full mt-3 shadow-sm">Applied automatically at checkout</span>
                              )}
                            </div>
                          </div>

                          {/* Wallet Section */}
                          <div className="bg-white border border-gray-200 rounded-xl p-4 flex flex-col gap-3 shadow-sm animate-slide-up stagger-2 transition-all hover:shadow-md">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2 transform transition-transform hover:scale-105">
                                <span className="text-lg">💳</span>
                                <span className="text-sm font-bold text-gray-900">PressGo Wallet</span>
                              </div>
                              <span className="font-display text-xl font-semibold text-blue-700">₹{currentCustomer?.walletBalance || 0}</span>
                            </div>

                            {showAddMoney ? (
                              <div className="flex gap-2">
                                <input
                                  type="number"
                                  value={addMoneyAmount}
                                  onChange={e => setAddMoneyAmount(e.target.value)}
                                  placeholder="Amount (₹)"
                                  className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs text-gray-900 outline-none"
                                />
                                <button onClick={handleAddFunds} className="bg-blue-700 hover:bg-blue-800 text-white px-3 py-2 rounded-lg text-xs font-bold transition-colors">Add</button>
                                <button onClick={() => setShowAddMoney(false)} className="bg-gray-200 hover:bg-gray-300 text-gray-900 px-3 py-2 rounded-lg text-xs font-bold transition-colors">Cancel</button>
                              </div>
                            ) : (
                              <button onClick={() => setShowAddMoney(true)} className="w-full bg-gray-50 hover:bg-gray-200 border border-gray-200 text-blue-700 text-xs font-bold py-2 rounded-lg transition-colors">
                                + Add Money to Wallet
                              </button>
                            )}

                            <button
                              onClick={() => {
                                const next = !showWalletHistory;
                                setShowWalletHistory(next);
                                if (next && walletTransactions.length === 0) fetchWalletTransactions();
                              }}
                              className="text-left text-[12px] font-bold text-gray-500 hover:text-gray-600 flex items-center gap-1"
                            >
                              {showWalletHistory ? 'Hide' : 'View'} transaction history
                              <ChevronRight className={`size-3 transition-transform ${showWalletHistory ? 'rotate-90' : ''}`} />
                            </button>

                            {showWalletHistory && (
                              <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto border-t border-gray-100 pt-2">
                                {walletTransactions.length === 0 ? (
                                  <p className="text-[12px] text-gray-500 text-center py-3">No transactions yet.</p>
                                ) : (
                                  walletTransactions.map(t => (
                                    <div key={t.id} className="flex items-center justify-between text-[12px] py-1">
                                      <div className="min-w-0 pr-2">
                                        <p className="text-gray-700 font-semibold truncate">{t.description}</p>
                                        <p className="text-gray-500">{new Date(t.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
                                      </div>
                                      <span className={`font-bold shrink-0 ${t.type === 'credit' ? 'text-emerald-700' : 'text-blue-700'}`}>
                                        {t.type === 'credit' ? '+' : '−'}₹{t.amount}
                                      </span>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </div>




                          {/* Services Grid */}
                          <div className="grid grid-cols-3 gap-3">
                            <button 
                              onClick={() => setCustomerActiveTab('order')}
                              className="flex flex-col items-center justify-center gap-2 p-3 bg-white border border-gray-200 rounded-xl hover:border-blue-500 hover:shadow-lg transform hover:-translate-y-1 transition-all duration-300 text-center relative overflow-hidden group"
                            >
                              <div className="size-8 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-700 group-hover:scale-110 transition-transform">
                                <Plus className="size-4" />
                              </div>
                              <span className="text-[12px] font-semibold text-gray-900">Ironing</span>
                            </button>
                            <button 
                              onClick={() => setCustomerActiveTab('order')}
                              className="flex flex-col items-center justify-center gap-2 p-3 bg-white border border-gray-200 rounded-xl hover:border-blue-500 hover:shadow-lg transform hover:-translate-y-1 group transition-all text-center relative"
                            >
                              
                              <div className="size-8 rounded-full bg-gray-200 flex items-center justify-center text-gray-500">
                                <Star className="size-4" />
                              </div>
                              <span className="text-[12px] font-semibold text-gray-700">Dry Clean</span>
                            </button>
                            <button 
                              onClick={() => setCustomerActiveTab('order')}
                              className="flex flex-col items-center justify-center gap-2 p-3 bg-white border border-gray-200 rounded-xl hover:border-blue-500 hover:shadow-lg transform hover:-translate-y-1 group transition-all text-center relative"
                            >
                              
                              <div className="size-8 rounded-full bg-gray-200 flex items-center justify-center text-gray-500">
                                <RefreshCw className="size-4" />
                              </div>
                              <span className="text-[12px] font-semibold text-gray-700">Laundry</span>
                            </button>
                          </div>

                          {/* Quick Actions Grid */}
                          <div className="grid grid-cols-3 gap-3">
                            <button 
                              onClick={() => setCustomerActiveTab('history')}
                              className="flex flex-col items-center justify-center gap-2 p-3 bg-white border border-gray-200 rounded-xl hover:border-amber-500 hover:shadow-lg transform hover:-translate-y-1 transition-all duration-300 text-center group"
                            >
                              <div className="size-8 rounded-full bg-amber-500/10 flex items-center justify-center text-amber-700 group-hover:scale-110 transition-transform">
                                <ShoppingBag className="size-4" />
                              </div>
                              <span className="text-[12px] font-semibold text-gray-900">My Orders</span>
                            </button>
                            <button 
                              onClick={() => setCustomerActiveTab('prices')}
                              className="flex flex-col items-center justify-center gap-2 p-3 bg-white border border-gray-200 rounded-xl hover:border-blue-500 transition-all text-center"
                            >
                              <div className="size-8 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-500">
                                <FileText className="size-4" />
                              </div>
                              <span className="text-[12px] font-semibold text-gray-900">Price List</span>
                            </button>
                            <button 
                              onClick={() => setCustomerActiveTab('support')}
                              className="flex flex-col items-center justify-center gap-2 p-3 bg-white border border-gray-200 rounded-xl hover:border-emerald-500 transition-all text-center"
                            >
                              <div className="size-8 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-700">
                                <HelpCircle className="size-4" />
                              </div>
                              <span className="text-[12px] font-semibold text-gray-900">Support</span>
                            </button>
                          </div>

                          {/* Refer & Earn Banner */}
                          <div
                            onClick={() => setCustomerActiveTab('rewards')}
                            className="rounded-xl cursor-pointer text-left relative overflow-hidden shadow-lg shadow-blue-500/15 mt-1 animate-slide-up stagger-3 h-32"
                          >
                            <img
                              src="/img-promo-banner.jpg"
                              alt=""
                              className="absolute inset-0 w-full h-full object-cover"
                              style={{ filter: 'saturate(1.15) contrast(1.05)' }}
                            />
                            <div className="absolute inset-0 bg-gradient-to-r from-blue-600/90 via-blue-500/70 to-teal-500/40"></div>
                            <div className="relative z-10 h-full flex flex-col justify-center p-4">
                              <h3 className="font-display text-white font-semibold text-lg tracking-wide leading-tight break-words whitespace-normal drop-shadow-md">Refer &amp; Earn ₹25</h3>
                              <p className="text-[11px] text-white/90 mt-0.5">Invite a friend, get ₹25 in your wallet</p>
                            </div>
                            <div className="absolute right-3 bottom-3 opacity-90">
                              <Gift className="size-6 text-white drop-shadow-md" />
                            </div>
                          </div>

                          {/* Festive Offer Banner */}
                          {festiveOffer.enabled && (
                            <div 
                              onClick={() => setCustomerActiveTab('order')}
                              className="relative rounded-2xl overflow-hidden shadow-lg mt-1 cursor-pointer group border border-gray-200"
                            >
                              <img src={festiveOffer.img} className="w-full h-36 object-cover" alt={festiveOffer.title} />
                              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent flex flex-col justify-end p-4">
                                <h3 className="text-white font-black text-lg tracking-wide group-active:scale-95 transition-transform">{festiveOffer.title}</h3>
                                <p className="text-gray-200 text-xs mt-0.5 font-medium">{festiveOffer.subtitle}</p>
                              </div>
                            </div>
                          )}

                          {/* Steam Press Feature Banner */}
                          <div
                            onClick={() => setCustomerActiveTab('order')}
                            className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-md flex items-center gap-3 cursor-pointer p-3 hover:border-blue-350 transition-all mt-1 animate-slide-up stagger-4"
                          >
                            <img
                              src="/img-service-dry-cleaning.jpg"
                              alt="Hand ironing"
                              className="size-20 rounded-xl object-cover shrink-0 border border-gray-100 shadow-sm"
                              style={{ filter: 'saturate(1.15) contrast(1.05)' }}
                            />
                            <div className="text-left flex-1 min-w-0">
                              {/* Claimed high-temperature steam vacuum tables, which the
                                  shop does not have. It irons by hand, which is worth
                                  saying plainly rather than dressing up as equipment. */}
                              <h4 className="font-display text-sm font-semibold text-gray-950 tracking-wide">Ironed by hand</h4>
                              <p className="text-[11px] text-gray-500 leading-normal mt-0.5">Every piece pressed individually, fabric by fabric.</p>
                            </div>
                          </div>

                          {/* Shortcuts into the catalogue's own categories, and shown only
                              where there is more than one to choose between. They used to
                              be four fixed tiles — Everyday, Party Wear, Premium, Home —
                              pointing at category names the catalogue no longer has, so
                              every one of them opened an empty list. Reading the real
                              categories means they cannot go stale again, and a shop with a
                              single list is not asked to pick from it. */}
                          {(() => {
                            const cats = Array.from(new Set(priceList.filter(p => p.serviceType === selectedService).map(p => p.category)));
                            if (cats.length < 2) return null;
                            return (
                              <div className="mt-2 mb-4 animate-slide-up stagger-5">
                                <h4 className="text-xs font-bold text-gray-900 mb-2 pl-1">Quick Book by Category</h4>
                                <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide -mx-2 px-2">
                                  {cats.map(cat => (
                                    <button
                                      key={cat}
                                      onClick={() => { setActiveCategory(cat); setCustomerActiveTab('order'); }}
                                      className="relative shrink-0 size-24 rounded-2xl overflow-hidden shadow-md active:scale-95 transition-all"
                                    >
                                      <img src={CATEGORY_IMAGES[cat] || FALLBACK_CATEGORY_IMAGE} className="w-full h-full object-cover" />
                                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center px-1">
                                        <span className="text-[12px] font-bold text-white tracking-wide text-center leading-tight">{cat}</span>
                                      </div>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })()}

                          {/* Quick Tracker shortcut */}
                          {orders.filter(o => o.customerPhone === currentCustomer.phone).length > 0 && (
                            <div className="bg-white border border-gray-200 rounded-2xl p-4 text-left">
                              <div className="flex justify-between items-center pb-2 border-b border-gray-200 mb-3">
                                <span className="text-xs font-bold text-gray-900">Active Order</span>
                                <span className="text-[12px] text-gray-500">
                                  {orders.filter(o => o.customerPhone === currentCustomer.phone)[0].id}
                                </span>
                              </div>
                              <div className="flex items-center justify-between">
                                <div>
                                  <div className="text-xs font-bold text-blue-700">
                                    Status: {orders.filter(o => o.customerPhone === currentCustomer.phone)[0].status}
                                  </div>
                                  <div className="text-[12px] text-gray-500 mt-1">
                                    Pickup: {orders.filter(o => o.customerPhone === currentCustomer.phone)[0].pickupDate}
                                  </div>
                                </div>
                                <button 
                                  onClick={() => {
                                    setSelectedOrderForTracking(orders.filter(o => o.customerPhone === currentCustomer.phone)[0]);
                                    setCustomerActiveTab('history');
                                  }}
                                  className="text-xs bg-gray-200 hover:bg-gray-300 text-gray-900 px-2.5 py-1.5 rounded-lg flex items-center gap-1 font-semibold"
                                >
                                  Track <ChevronRight className="size-3" />
                                </button>
                              </div>
                            </div>
                          )}

                          </div>
                        </div>
                      )}



                      {/* REWARDS TAB */}
                      {customerActiveTab === 'rewards' && (
                        <div className="flex flex-col gap-4 text-left max-h-[500px] overflow-y-auto pb-6 pr-1">
                          
                          <div className="flex items-center gap-2 mb-1">
                            <button onClick={() => setCustomerActiveTab('home')} className="flex items-center gap-1 pl-1 pr-2 py-1 hover:bg-gray-200 rounded-lg text-gray-600">
                              <ArrowLeft className="size-4" />
                              <span className="text-[12px] font-bold">Back</span>
                            </button>
                            <h3 className="text-sm font-bold text-gray-900">Refer & Earn</h3>
                          </div>
                          
                          {/* Header Graphic */}
                          <div className="bg-gradient-to-tr from-slate-900 to-slate-800 rounded-[24px] p-6 border border-gray-300/50 shadow-xl flex flex-col items-center justify-center text-center mt-1 relative overflow-hidden">
                            <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/10 rounded-full blur-3xl"></div>
                            <div className="absolute bottom-0 left-0 w-32 h-32 bg-teal-500/10 rounded-full blur-3xl"></div>

                            <div className="size-16 bg-gradient-to-tr from-blue-500 to-teal-500 rounded-full flex items-center justify-center shadow-lg shadow-blue-500/20 mb-3 relative z-10 shrink-0">
                              <Gift className="size-8 text-white" />
                            </div>
                            <h2 className="text-base font-black text-white relative z-10 tracking-tight leading-tight break-words whitespace-normal">Earn ₹25 Per Friend</h2>
                            <p className="text-xs text-gray-300 mt-2 relative z-10 max-w-[250px] leading-relaxed">
                              Invite your friends to PressGo. When they complete their first order, <strong className="text-white">you get ₹25</strong> in your wallet.
                            </p>
                          </div>

                          {/* Code Display */}
                          <div className="bg-white border border-gray-200 rounded-2xl p-5 mt-2 flex flex-col items-center shadow-sm">
                            <span className="text-[12px] font-bold text-gray-500 uppercase tracking-wider mb-2">Your Unique Code</span>
                            <div className="bg-gray-50 border-2 border-dashed border-blue-500/30 text-blue-700 font-mono text-2xl font-black px-6 py-3 rounded-xl tracking-[0.2em] w-full text-center select-all">
                              {currentCustomer.referralCode || 'PRESSGO-NEW'}
                            </div>
                            
                            <button
                              onClick={() => {
                                // No longer promises the friend a discount: the reward goes
                                // to the person sharing the code, so the invitation says
                                // what the app is rather than offering money that no longer
                                // arrives.
                                const text = `Hey! I use PressGo for ironing and laundry — pickup and delivery to your door. Use my code ${currentCustomer.referralCode || 'PRESSGO-NEW'} when you sign up. 🧺✨\n${window.location.origin}`;
                                const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;
                                window.open(whatsappUrl, '_blank');
                              }}
                              className="w-full bg-[#25D366] hover:bg-[#1ebd5a] text-white py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 mt-4 shadow-md transition-all"
                            >
                              Share via WhatsApp
                            </button>

                            <div className="flex flex-col items-center mt-4 pt-4 border-t border-gray-100 w-full">
                              <img
                                src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(currentCustomer.referralCode || 'PRESSGO-NEW')}`}
                                alt="Referral code QR"
                                className="size-[110px] rounded-lg border border-gray-200"
                              />
                              {/* "Grab your code" read as though the friend were collecting
                                  something for themselves. They are not: the reward is
                                  yours, and only once their first order is delivered. */}
                              <span className="text-[11px] text-gray-500 mt-2 text-center leading-snug">
                                Your friend scans this to sign up with your code.<br />
                                You get ₹25 once their first order is delivered.
                              </span>
                            </div>
                          </div>
                          
                          {/* How it works */}
                          <div className="mt-2">
                            <h3 className="text-xs font-bold text-gray-700 mb-3 ml-1">How it works</h3>
                            <div className="flex flex-col gap-3">
                              <div className="flex items-center gap-3 bg-gray-50/50 p-3 rounded-xl border border-gray-200/80">
                                <div className="size-8 rounded-full bg-gray-200 flex items-center justify-center font-black text-xs text-gray-500">1</div>
                                <p className="text-[11px] text-gray-500 leading-snug flex-1">Share your unique code with friends.</p>
                              </div>
                              <div className="flex items-center gap-3 bg-gray-50/50 p-3 rounded-xl border border-gray-200/80">
                                <div className="size-8 rounded-full bg-gray-200 flex items-center justify-center font-black text-xs text-gray-500">2</div>
                                <p className="text-[11px] text-gray-500 leading-snug flex-1">They sign up and enter your code during registration.</p>
                              </div>
                              <div className="flex items-center gap-3 bg-gray-50/50 p-3 rounded-xl border border-gray-200/80">
                                <div className="size-8 rounded-full bg-emerald-500/10 flex items-center justify-center font-black text-xs text-emerald-700">3</div>
                                <p className="text-[11px] text-gray-700 leading-snug flex-1"><strong className="text-emerald-700">You get ₹25</strong> in your wallet when their first order is delivered. The reward is yours, for bringing them in.</p>
                              </div>
                            </div>
                          </div>

                        </div>
                      )}

                      {customerActiveTab === 'notifications' && (
                        <div className="flex flex-col gap-4 text-left">
                          <h3 className="text-sm font-bold text-gray-700">Order Updates & Notifications</h3>
                          {orders.filter(o => o.customerPhone === currentCustomer?.phone).length === 0 ? (
                            <div className="text-center py-10 bg-gray-50/50 rounded-2xl border border-gray-200">
                              <Bell className="size-8 text-slate-600 mx-auto mb-3" />
                              <p className="text-xs text-gray-500">No notifications yet.</p>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-3">
                              {orders.filter(o => o.customerPhone === currentCustomer?.phone).map(order => (
                                <div key={order.id} className="bg-gray-50 border border-gray-200 p-3 rounded-xl flex gap-3 items-start">
                                  <div className="size-8 rounded-full bg-blue-500/10 flex items-center justify-center shrink-0">
                                    <Bell className="size-4 text-blue-700" />
                                  </div>
                                  <div className="flex-1">
                                    <div className="flex justify-between items-center mb-1">
                                      <span className="text-xs font-bold text-gray-900">Order {order.id}</span>
                                      <span className="text-[11px] text-gray-500">{order.createdAt}</span>
                                    </div>
                                    <p className="text-[11px] text-gray-500">
                                      Status updated to <strong className="text-blue-700">{order.status}</strong>. 
                                      {order.status === 'Delivered' ? ' Thank you for choosing PressGo!' : ' We are working on it.'}
                                    </p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* PLACE ORDER TAB */}
                      {customerActiveTab === 'order' && (
                        <div className="flex flex-col gap-4 text-left">
                          {/* No Back here: the page header above this already carries one,
                               and two stacked Back buttons on the one screen a customer
                               has to get through is a reason to hesitate, not a kindness. */}
                          <div className="flex items-center gap-2 mb-1">
                            <h3 className="text-sm font-bold text-gray-900">Schedule a Pickup</h3>
                          </div>

                          {/* Address Details Card */}
                          <div className="bg-white p-3 rounded-xl border border-gray-200 text-xs flex flex-col gap-2">
                            <div className="font-bold text-gray-900 flex items-center justify-between">
                              <span className="flex items-center gap-1.5"><MapPin className="size-3.5 text-blue-700" /> Pickup Details</span>
                              <span className="text-[11px] text-gray-500 font-normal">Editable</span>
                            </div>
                            
                            <div className="flex flex-col gap-2 mt-1">
                              <div className="flex flex-col gap-1">
                                <label className="text-[11px] font-bold text-gray-500 uppercase">Customer Name</label>
                                <input 
                                  type="text" 
                                  value={orderName} 
                                  onChange={e => setOrderName(e.target.value)}
                                  className="bg-gray-50 border border-gray-200 rounded-lg px-2 py-1.5 text-xs text-gray-900 outline-none focus:border-blue-500"
                                />
                              </div>
                              <div className="flex flex-col gap-1">
                                <label className="text-[11px] font-bold text-gray-500 uppercase">Phone Number</label>
                                <input 
                                  type="text" 
                                  value={orderPhone} 
                                  onChange={e => setOrderPhone(e.target.value)}
                                  className="bg-gray-50 border border-gray-200 rounded-lg px-2 py-1.5 text-xs text-gray-900 outline-none focus:border-blue-500"
                                />
                              </div>
                              <div className="flex flex-col gap-2">
                                <label className="text-[11px] font-bold text-gray-500 uppercase">Select Address</label>
                                
                                {currentCustomer?.addresses?.map(addr => (
                                  <div 
                                    key={addr.id}
                                    onClick={() => setOrderAddress(addr.fullAddress)}
                                    className={`p-2 border rounded-lg cursor-pointer flex justify-between items-center ${orderAddress === addr.fullAddress ? 'border-blue-500 bg-blue-500/10' : 'border-gray-200 bg-gray-50'}`}
                                  >
                                    <div>
                                      <div className="text-xs font-bold text-gray-900">{addr.label}</div>
                                      <div className="text-[12px] text-gray-500 truncate w-48">{addr.fullAddress}</div>
                                    </div>
                                    {orderAddress === addr.fullAddress && <div className="size-2 rounded-full bg-blue-600" />}
                                  </div>
                                ))}

                                {showAddAddress ? (
                                  <div className="bg-gray-50 border border-gray-200 rounded-lg p-2 mt-2">
                                    <input 
                                      type="text"
                                      value={newAddressLabel}
                                      onChange={e => setNewAddressLabel(e.target.value)}
                                      placeholder="e.g. Home, Office"
                                      className="w-full bg-white border border-gray-200 rounded px-2 py-1.5 mb-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                                    />
                                    <textarea 
                                      value={newAddressText}
                                      onChange={e => setNewAddressText(e.target.value)}
                                      placeholder="Full Address Details..."
                                      className="w-full bg-white border border-gray-200 rounded px-2 py-1.5 mb-2 text-xs text-gray-900 outline-none focus:border-blue-500 resize-none h-16"
                                    />
                                    <div className="flex gap-2">
                                      <button onClick={handleAddAddress} className="flex-1 bg-emerald-700 hover:bg-emerald-800 text-white text-[12px] font-bold py-1.5 rounded transition-colors">Save Address</button>
                                      <button onClick={() => setShowAddAddress(false)} className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-900 text-[12px] font-bold py-1.5 rounded transition-colors">Cancel</button>
                                    </div>
                                  </div>
                                ) : (
                                  <button 
                                    onClick={() => setShowAddAddress(true)}
                                    className="border border-dashed border-gray-300 bg-gray-50/50 hover:bg-gray-200 text-gray-500 text-xs py-2 rounded-lg transition-colors mt-1"
                                  >
                                    + Add New Address
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Iztri-Style Service Selection Carousel */}
                          <div className="flex flex-col gap-2 mt-2">
                            {/* A first-time customer taps straight into the item list and
                                assumes ironing is all there is — which on this shop's
                                board hides eleven dry-cleaning rates, a ₹1000 carpet
                                among them. Naming what they are looking at, and saying
                                plainly that the other two are a tap away, is the whole
                                difference between a ₹10 order and a ₹1000 one. */}
                            <div className="flex justify-between items-end">
                              <label className="text-[11px] font-bold text-gray-900 tracking-wide">
                                Step 1 — Choose a service
                              </label>
                              <span className="text-[11px] font-bold text-blue-700">{selectedService}</span>
                            </div>
                            {servicesOffered.size > 1 && (
                              <p className="text-[11px] text-gray-500 leading-snug -mt-1">
                                Showing <strong className="text-gray-900">{selectedService}</strong> prices.
                                Tap {[...servicesOffered].filter(s => s !== selectedService).join(' or ')} below for those.
                              </p>
                            )}
                            <div className="flex gap-4 overflow-x-auto pb-4 pt-1 scrollbar-hide -mx-2 px-2 snap-x">
                              {[
                                {name: 'Ironing', desc: 'Crisp pressing', img: '/hero_banner.png'},
                                {name: 'Dry Cleaning', desc: 'Delicate care', img: '/img-steam-ironing.jpg'},
                                {name: 'Laundry', desc: 'Wash & fold', img: '/img-service-laundry.jpg'}
                              ].map(s => ({ ...s, comingSoon: !servicesOffered.has(s.name) })).map(svc => (
                                <button
                                  key={svc.name}
                                  onClick={() => svc.comingSoon ? customAlert(`${svc.name} is launching soon — Ironing is available to book right now!`) : setSelectedService(svc.name as any)}
                                  className={`snap-center shrink-0 w-[105px] rounded-xl border transition-all text-left flex flex-col overflow-hidden relative ${svc.comingSoon ? 'bg-white border-gray-200 cursor-not-allowed' : selectedService === svc.name ? 'bg-gray-50 border-blue-500 ring-2 ring-blue-500 shadow-[0_2px_8px_rgba(225,29,72,0.3)]' : 'bg-white border-gray-200 hover:border-gray-300'}`}
                                >
                                  <div className="h-[65px] w-full bg-gray-50 relative">
                                    <img src={svc.img} alt={svc.name} className={`w-full h-full object-cover transition-all duration-500 ${svc.comingSoon ? 'opacity-40 grayscale' : selectedService === svc.name ? 'opacity-100 scale-105' : 'opacity-60 grayscale-[30%]'}`} />
                                    <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/20 to-transparent"></div>
                                  </div>
                                  <div className="p-1.5 absolute bottom-0 left-0 right-0">
                                    <h4 className="text-[12px] font-black text-white">{svc.name}</h4>
                                    <p className="text-[11px] text-gray-300 line-clamp-1">{svc.comingSoon ? 'Coming soon' : svc.desc}</p>
                                  </div>
                                  {svc.comingSoon ? (
                                    <div className="absolute top-1.5 right-1.5 bg-amber-700 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full shadow-md">SOON</div>
                                  ) : selectedService === svc.name && (
                                    <div className="absolute top-1.5 right-1.5 bg-blue-600 rounded-full p-0.5 shadow-md flex items-center justify-center">
                                      <Check className="size-2 text-white" />
                                    </div>
                                  )}
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Delivery speed */}
                          <div className="flex flex-col gap-3 mt-4">
                            <label className="text-[11px] font-bold text-gray-900 tracking-wide">Select Delivery Speed</label>
                            <div className="grid grid-cols-3 gap-2">
                              {/* What they are buying, then what it costs. A button that
                                  says only "+50%" asks the customer to pay more for
                                  something nobody has named, and a promise nobody made
                                  is a complaint waiting to be had at the door. */}
                              {([
                                { value: 'Normal' as const, label: 'Standard', when: '2–3 days', sub: 'No extra cost' },
                                { value: 'Express' as const, label: 'Express', when: 'Next day', sub: `+${Math.round(pricingRules.expressMarkup * 100)}%` },
                                { value: 'Urgent' as const, label: 'Urgent', when: 'Same day', sub: `+${Math.round(pricingRules.urgentMarkup * 100)}%` }
                              ]).map(opt => (
                                <button
                                  key={opt.value}
                                  onClick={() => setOrderSpeed(opt.value)}
                                  className={`flex flex-col items-center justify-center py-2.5 rounded-xl border text-xs font-semibold transition-all ${
                                    orderSpeed === opt.value
                                    ? 'bg-blue-500/20 border-blue-500 text-blue-700'
                                    : 'bg-gray-50 border-gray-200 text-gray-500 hover:border-gray-300'
                                  }`}
                                >
                                  {opt.label}
                                  <span className="text-[10px] font-bold mt-0.5 opacity-90">{opt.when}</span>
                                  <span className="text-[10px] font-medium opacity-70">{opt.sub}</span>
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Iztri-Style Pickup schedule */}
                          <div className="flex flex-col gap-3 mt-4">
                            <label className="text-[11px] font-bold text-gray-900 tracking-wide">Select Pickup Date</label>
                            <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide -mx-1 px-1">
                              {availableDates.map(d => (
                                <button
                                  key={d.value}
                                  onClick={() => setPickupDate(d.value)}
                                  className={`flex flex-col items-center justify-center min-w-[65px] py-2 rounded-2xl border transition-all ${
                                    pickupDate === d.value 
                                    ? 'bg-gradient-to-br from-blue-500 to-blue-600 border-blue-500 shadow-[0_4px_12px_rgba(225,29,72,0.3)]' 
                                    : 'bg-gray-50 border-gray-200 text-gray-500 hover:bg-gray-200 hover:text-gray-900'
                                  }`}
                                >
                                  <span className={`text-[12px] font-medium ${pickupDate === d.value ? 'text-blue-100' : ''}`}>{d.label}</span>
                                  <span className={`text-lg font-bold mt-0.5 ${pickupDate === d.value ? 'text-gray-900' : ''}`}>{d.dateNum}</span>
                                </button>
                              ))}
                            </div>
                            
                            <label className="text-[11px] font-bold text-gray-900 tracking-wide mt-2">Select Pickup Slot</label>
                            <div className="grid grid-cols-2 gap-2">
                              {['09:00 - 12:00', '12:00 - 15:00', '15:00 - 18:00', '18:00 - 21:00'].map(slot => (
                                <button
                                  key={slot}
                                  onClick={() => setPickupTime(slot)}
                                  className={`flex items-center justify-center py-2.5 rounded-xl border text-xs font-medium transition-all ${
                                    pickupTime === slot
                                    ? 'bg-blue-500/20 border-blue-500 text-blue-700'
                                    : 'bg-gray-50 border-gray-200 text-gray-500 hover:border-gray-300'
                                  }`}
                                >
                                  <Clock className={`size-3.5 mr-2 ${pickupTime === slot ? 'text-blue-700' : 'text-gray-500'}`} />
                                  {slot === '09:00 - 12:00' ? '09 AM - 12 PM' :
                                   slot === '12:00 - 15:00' ? '12 PM - 03 PM' :
                                   slot === '15:00 - 18:00' ? '03 PM - 06 PM' : '06 PM - 09 PM'}
                                </button>
                              ))}
                            </div>
                            
                            
                          </div>

                          {/* Garment Categorized Selection */}
                          <div className="flex flex-col gap-2 mt-2">

                            <label className="text-[11px] font-bold text-gray-900 tracking-wide">
                              Step 2 — Add your clothes
                            </label>

                            <div className="flex overflow-x-auto scrollbar-hide pb-3 -mx-2 px-2 gap-3 border-b border-gray-200">
                              {Array.from(new Set(priceList.filter(p => p.serviceType === selectedService).map(p => p.category)))
                                .map(catName => ({ name: catName, img: CATEGORY_IMAGES[catName] || FALLBACK_CATEGORY_IMAGE }))
                                .map(cat => (
                                <button
                                  key={cat.name}
                                  onClick={() => setActiveCategory(cat.name)}
                                  className={`relative shrink-0 w-[120px] h-[80px] rounded-2xl overflow-hidden transition-all shadow-sm ${
                                    activeCategory === cat.name
                                    ? 'ring-2 ring-blue-500 ring-offset-2 scale-105 shadow-[0_4px_12px_rgba(225,29,72,0.3)]'
                                    : 'hover:border-blue-500 hover:shadow-lg transform hover:-translate-y-1 group grayscale-[40%] hover:grayscale-0'
                                  }`}
                                >
                                  <img src={cat.img} alt={cat.name} className="w-full h-full object-cover" />
                                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"></div>
                                  <div className="absolute bottom-2 left-0 right-0 text-center">
                                    <span className="text-[12px] font-bold text-white tracking-wide uppercase drop-shadow-md">{cat.name}</span>
                                  </div>
                                  {activeCategory === cat.name && (
                                    <div className="absolute top-1 right-1 bg-blue-600 rounded-full p-0.5 shadow-md">
                                      <Check className="size-2.5 text-white" />
                                    </div>
                                  )}
                                </button>
                              ))}
                            </div>

                            
                            <div className="max-h-[200px] overflow-y-auto flex flex-col gap-2 pr-1 mt-1">
                              {priceList
                                .filter(item => item.serviceType === selectedService && item.category === activeCategory)
                                .map(item => {
                                  const key = `${item.serviceType}-${item.name}`;
                                  const qty = selectedItems[key] || 0;
                                  return (
                                    <div key={key} className={`flex justify-between items-center bg-white p-3 rounded-xl border transition-all ${qty > 0 ? 'border-blue-500/50 shadow-[0_2px_8px_rgba(225,29,72,0.15)]' : 'border-gray-200'}`}>
                                      <div>
                                        <div className="text-xs font-bold text-gray-900">{item.name}</div>
                                        <div className="text-[12px] text-blue-700 mt-0.5 font-semibold">₹{item.price} / pc</div>
                                      </div>
                                      <div className="flex items-center gap-3 bg-gray-50 rounded-full p-1 border border-gray-200 shadow-inner">
                                        <button 
                                          onClick={() => setSelectedItems(prev => ({ ...prev, [key]: Math.max(0, qty - 1) }))}
                                          className={`size-6 rounded-full flex items-center justify-center transition-all ${qty > 0 ? 'bg-gray-200 text-gray-900 hover:bg-gray-300' : 'text-slate-600 pointer-events-none'}`}
                                        >
                                          <Minus className="size-3" />
                                        </button>
                                        <span className="text-xs font-extrabold text-gray-900 min-w-[12px] text-center">{qty}</span>
                                        <button 
                                          onClick={() => setSelectedItems(prev => ({ ...prev, [key]: qty + 1 }))}
                                          className="size-6 bg-blue-600 rounded-full flex items-center justify-center text-white shadow-sm hover:scale-105 transition-all"
                                        >
                                          <Plus className="size-3" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          </div>

                          {/* Special Instructions */}
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-bold text-gray-500 uppercase">Special Instructions</label>
                            <input 
                              type="text"
                              value={specialInstructions}
                              onChange={e => setSpecialInstructions(e.target.value)}
                              placeholder="starch saree, crease shirt sleeves"
                              className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none"
                            />
                          </div>

                          {/* No promo-code box: there are no active codes, and every
                              discount the customer qualifies for is applied for them.
                              A box that can only ever reject what's typed into it is
                              worse than no box at all. */}

                          {/* Price calculation summary */}
                          <div className="bg-white border border-gray-200 p-3 rounded-xl flex flex-col gap-1 text-[12px] text-gray-500">
                            <div className="flex justify-between">
                              <span>Subtotal ({calculateTotals().totalItems} {calculateTotals().totalItems === 1 ? 'item' : 'items'})</span>
                              <span className="font-bold text-gray-900">₹{calculateTotals().subtotal}</span>
                            </div>
                            {/* The first-order minimum is tested against the item subtotal, not the
                                bill — a speed markup cannot buy your way to it. Without saying so,
                                a customer whose total passes ₹150 on Express is told they missed a
                                ₹150 minimum, which reads as broken. Stating the gap in item terms
                                turns the rule into a target instead of a surprise. */}
                            {orders.length === 0
                              && pricingRules.welcomePercent > 0
                              && calculateTotals().subtotal > 0
                              && calculateTotals().subtotal < pricingRules.welcomeMinOrder && (
                              <p className="text-[11px] text-blue-700">
                                Add ₹{Math.ceil(pricingRules.welcomeMinOrder - calculateTotals().subtotal)} more of items
                                for {Math.round(pricingRules.welcomePercent * 100)}% off your first order.
                              </p>
                            )}
                            {calculateTotals().discount > 0 && (
                              <div className="flex justify-between text-emerald-700">
                                <span>Discount{calculateTotals().discountLabel ? ` (${calculateTotals().discountLabel})` : ''}</span>
                                <span className="font-bold">-₹{calculateTotals().discount}</span>
                              </div>
                            )}
                            <div className="flex justify-between">
                              <span>{orderSpeed} Speed Markup</span>
                              <span className="font-bold text-gray-900">₹{calculateTotals().markup}</span>
                            </div>
                            <div className="flex justify-between">
                              <span>Pickup &amp; Delivery</span>
                              {calculateTotals().deliveryFee > 0
                                ? <span className="font-bold text-gray-900">₹{calculateTotals().deliveryFee}</span>
                                : <span className="font-bold text-emerald-700">FREE</span>}
                            </div>
                            {/* Nudge rather than a silent charge: the customer can see exactly
                                how much more would make the pickup free. */}
                            {calculateTotals().deliveryFee > 0 && (
                              <p className="text-[11px] text-blue-700">
                                Add ₹{Math.ceil(pricingRules.freeDeliveryAbove - calculateTotals().subtotal)} more for free pickup &amp; delivery.
                              </p>
                            )}
                            {/* Only shown once there's a GSTIN to charge against. With no
                                rate set, prices are simply tax-inclusive — which is how
                                both competitors quote, so there's nothing to explain. */}
                            {pricingRules.gstPercent > 0 && (
                              <div className="flex justify-between">
                                <span>GST ({pricingRules.gstPercent}%)</span>
                                <span className="font-bold text-gray-900">₹{calculateTotals().tax}</span>
                              </div>
                            )}
                            <div className="flex justify-between border-t border-gray-200 pt-1.5 text-xs font-bold text-blue-700">
                              <span>Estimated Total</span>
                              <span>₹{calculateTotals().total}</span>
                            </div>
                          </div>

                          <button
                            onClick={handlePlaceOrder}
                            disabled={isCreatingCheckout}
                            className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 disabled:pointer-events-none text-white py-2.5 rounded-xl text-xs font-semibold shadow-md active:translate-y-0.5 text-center"
                          >
                            {isCreatingCheckout ? 'Preparing checkout…' : 'Proceed to Digital Payment'}
                          </button>
                        </div>
                      )}

                      {/* PRICES TAB */}
                      {customerActiveTab === 'prices' && (
                        <div className="flex flex-col gap-3 text-left">
                          <h3 className="text-sm font-bold text-gray-900">Service Price List</h3>

                          <div className="flex gap-2 overflow-x-auto scrollbar-hide">
                            {(['Ironing', 'Dry Cleaning', 'Laundry'] as const).map(svc => {
                              const comingSoon = !servicesOffered.has(svc);
                              return (
                                <button
                                  key={svc}
                                  onClick={() => comingSoon ? customAlert(`${svc} is launching soon — Ironing is available to book right now!`) : setSelectedService(svc)}
                                  className={`shrink-0 px-3 py-1.5 rounded-full text-[11px] font-bold border transition-all flex items-center gap-1.5 ${comingSoon ? 'bg-white border-gray-200 text-gray-600 cursor-not-allowed' : selectedService === svc ? 'bg-blue-600 border-blue-500 text-white' : 'bg-white border-gray-200 text-gray-500 hover:border-gray-300'}`}
                                >
                                  {svc}
                                  {comingSoon && <span className="text-[8px] bg-amber-100 text-amber-800 px-1 rounded-full font-bold">SOON</span>}
                                </button>
                              );
                            })}
                          </div>

                          <div className="flex flex-col gap-4 max-h-[380px] overflow-y-auto pr-1">
                            {Array.from(new Set(priceList.filter(p => p.serviceType === selectedService).map(p => p.category)))
                              .map(cat => ({ cat, items: priceList.filter(item => item.serviceType === selectedService && item.category === cat) }))
                              .filter(group => group.items.length > 0)
                              .map(group => (
                                <div key={group.cat} className="flex flex-col gap-2">
                                  <h4 className="text-[12px] font-bold text-gray-500 uppercase tracking-wider px-1">{group.cat}</h4>
                                  <div className="flex flex-col gap-2">
                                    {group.items.map(item => (
                                      <div key={item.name} className="flex justify-between items-center bg-white p-3 rounded-xl border border-gray-200">
                                        <div className="text-xs font-bold text-gray-900">{item.name}</div>
                                        <div className="text-sm font-extrabold text-blue-700">₹{item.price}</div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

                      {/* MY ORDERS TAB */}
                      {customerActiveTab === 'history' && (
                        <div className="flex flex-col gap-3 text-left">
                          <h3 className="text-sm font-bold text-gray-900">Your Orders</h3>

                          {selectedOrderForTracking ? (
                            <div className="flex flex-col gap-4 bg-white p-4 rounded-2xl border border-gray-200">
                              <div className="flex items-center justify-between pb-2 border-b border-gray-200">
                                <button onClick={() => setSelectedOrderForTracking(null)} className="text-xs text-gray-500 hover:text-gray-900 flex items-center gap-1">
                                  <ArrowLeft className="size-3" /> Back
                                </button>
                                <span className="text-[12px] font-bold text-blue-700">{selectedOrderForTracking.id}</span>
                              </div>

                              {/* Order Tracking Progress bar */}
                              <div className="flex flex-col gap-4">
                                {[
                                  { label: 'Order Placed', status: 'Placed' },
                                  { label: 'Laundry Picked Up', status: 'Picked Up' },
                                  { label: 'Ironing in Progress', status: 'Ironing' },
                                  { label: 'Ready for Delivery', status: 'Ready' },
                                  { label: 'Order Delivered', status: 'Delivered' }
                                ].map((step, idx) => {
                                  const statuses = ['Placed', 'Picked Up', 'Ironing', 'Ready', 'Delivered'];
                                  const currentIdx = statuses.indexOf(selectedOrderForTracking.status);
                                  const stepIdx = statuses.indexOf(step.status);
                                  const isActive = stepIdx <= currentIdx;
                                  
                                  return (
                                    <div key={step.status} className="flex items-center gap-3 relative">
                                      {idx < 4 && (
                                        <div className={`absolute left-2.5 top-6 w-0.5 h-6 ${stepIdx < currentIdx ? 'bg-blue-600' : 'bg-gray-200'}`}></div>
                                      )}
                                      <div className={`size-5 rounded-full flex items-center justify-center text-[12px] font-bold border-2 ${isActive ? 'bg-blue-600 border-blue-500 text-gray-900 shadow-sm' : 'border-gray-200 text-gray-500'}`}>
                                        {isActive ? <Check className="size-2.5" /> : idx + 1}
                                      </div>
                                      <span className={`text-xs font-semibold ${isActive ? 'text-gray-900' : 'text-gray-500'}`}>
                                        {step.label}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>

                              {/* GPS Tracking UI (Simulated) */}
                              {(selectedOrderForTracking.status === 'Picked Up' || selectedOrderForTracking.status === 'Delivered' || selectedOrderForTracking.status === 'Ready') && (
                                <div className="bg-gray-50 overflow-hidden rounded-xl border border-gray-200 relative h-32 flex flex-col items-center justify-center">
                                  {/* Simulated Map Background */}
                                  <div className="absolute inset-0 opacity-20 pointer-events-none" style={{ backgroundImage: 'radial-gradient(circle at center, #334155 1px, transparent 1px)', backgroundSize: '20px 20px' }}></div>
                                  
                                  {/* Animated Path & Marker */}
                                  <div className="relative z-10 w-full px-8 flex items-center justify-between">
                                    <div className="size-6 bg-gray-200 rounded-full border-2 border-gray-300 flex items-center justify-center z-10"><MapPin className="size-3 text-gray-500" /></div>
                                    <div className="flex-1 h-0.5 bg-gray-200 relative overflow-hidden">
                                      <div className={`absolute top-0 left-0 h-full bg-blue-600 transition-all duration-[3000ms] ${selectedOrderForTracking.status === 'Delivered' ? 'w-full' : 'w-1/2 animate-pulse'}`}></div>
                                    </div>
                                    <div className="size-6 bg-emerald-900 rounded-full border-2 border-emerald-500 flex items-center justify-center z-10 shadow-[0_0_10px_rgba(16,185,129,0.5)]"><Check className="size-3 text-emerald-400" /></div>
                                    
                                    {/* Moving Courier Icon */}
                                    <div className={`absolute top-1/2 -translate-y-1/2 bg-white rounded-full p-1 shadow-lg border border-slate-200 z-20 transition-all duration-[3000ms] ${selectedOrderForTracking.status === 'Delivered' ? 'left-[calc(100%-2.5rem)]' : 'left-1/2 -translate-x-1/2'}`}>
                                      <Navigation className="size-3 text-blue-700" />
                                    </div>
                                  </div>
                                  
                                  <div className="relative z-10 mt-4 text-[12px] font-bold text-gray-700">
                                    {selectedOrderForTracking.status === 'Delivered' ? 'Driver reached destination' : 'Driver is on the way...'}
                                  </div>
                                </div>
                              )}

                              <div className="bg-gray-50/60 p-3 rounded-xl text-[12px] text-gray-500 flex flex-col gap-1 border border-gray-200">
                                <div className="flex justify-between">
                                  <span>Apartment No</span>
                                  <span className="font-bold text-gray-900">{selectedOrderForTracking.apartmentNo}</span>
                                </div>
                                <div className="flex justify-between">
                                  <span>Pickup slot</span>
                                  <span className="font-bold text-gray-900">{selectedOrderForTracking.pickupDate} ({selectedOrderForTracking.pickupTime})</span>
                                </div>
                                <div className="flex justify-between">
                                  <span>Total amount</span>
                                  <span className="font-bold text-gray-900">₹{selectedOrderForTracking.total} ({selectedOrderForTracking.paymentStatus})</span>
                                </div>
                                {/* Shown only once it has been counted. Telling the
                                    customer the number is the point: they can check the
                                    same count at the door instead of trusting it. */}
                                {selectedOrderForTracking.bagCount ? (
                                  <div className="flex justify-between">
                                    <span>Bags collected</span>
                                    <span className="font-bold text-gray-900">
                                      {selectedOrderForTracking.bagCount} · tagged {tagStem(selectedOrderForTracking.id)}
                                    </span>
                                  </div>
                                ) : null}
                              </div>

                              {/* Who has the clothes and when they arrive — the two things
                                  order tracking exists to answer. With one rider a name, a
                                  number and an ETA answer them better than a map, and need no
                                  location permission or Play Store review. Shown only once
                                  staff have filled them in. */}
                              {(selectedOrderForTracking.riderPhone || selectedOrderForTracking.eta) &&
                               selectedOrderForTracking.status !== 'Delivered' &&
                               selectedOrderForTracking.status !== 'Cancelled' && (
                                <div className="bg-blue-50 border border-blue-200 rounded-2xl p-3.5 flex flex-col gap-2">
                                  <p className="text-xs font-bold text-blue-900">
                                    {selectedOrderForTracking.riderName
                                      ? `${selectedOrderForTracking.riderName} is handling your order`
                                      : 'Your order is on the way'}
                                  </p>
                                  {selectedOrderForTracking.eta && (
                                    <p className="text-[12px] text-blue-800">
                                      Expected: <strong>{selectedOrderForTracking.eta}</strong>
                                    </p>
                                  )}
                                  {selectedOrderForTracking.riderPhone && (
                                    <a
                                      href={`tel:+91${selectedOrderForTracking.riderPhone}`}
                                      className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-4 py-2.5 rounded-xl text-center shadow-sm"
                                    >
                                      Call +91 {selectedOrderForTracking.riderPhone}
                                    </a>
                                  )}
                                </div>
                              )}

                              {selectedOrderForTracking.status === 'Delivered' && (
                                <button
                                  onClick={() => setSelectedInvoice(selectedOrderForTracking)}
                                  className="w-full bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-900 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 mt-2"
                                >
                                  <FileText className="size-3.5 text-blue-700" /> View Digital Invoice
                                </button>
                              )}

                              {(selectedOrderForTracking.status === 'Cancelled' || selectedOrderForTracking.status === 'Delivered') && (
                                <button 
                                  onClick={() => {
                                    const itemsToLoad: { [key: string]: number } = {};
                                    selectedOrderForTracking.items.forEach((item: any) => {
                                      itemsToLoad[item.name] = item.qty;
                                    });
                                    setSelectedItems(itemsToLoad);
                                    setCustomerActiveTab('order');
                                    setSelectedOrderForTracking(null);
                                    triggerNotification('🛒 Items from previous order loaded! Ready to checkout.');
                                  }}
                                  className="w-full bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 mt-2 shadow-sm transition-all"
                                >
                                  <RefreshCw className="size-3.5" /> Reorder this Basket
                                </button>
                              )}
                              
                              {selectedOrderForTracking.status === 'Placed' && (
                                <div className="grid grid-cols-2 gap-2 mt-2">
                                  <button 
                                    onClick={() => setShowCancelModal(true)}
                                    className="w-full bg-gray-50 hover:bg-blue-950/50 border border-blue-500/30 text-blue-700 hover:text-blue-300 py-2 rounded-xl text-xs font-semibold transition-all"
                                  >
                                    Cancel Order
                                  </button>
                                  <button 
                                    onClick={() => {
                                      setRescheduleDate(selectedOrderForTracking.pickupDate);
                                      setRescheduleTime(selectedOrderForTracking.pickupTime);
                                      setShowRescheduleModal(true);
                                    }}
                                    className="w-full bg-gray-50 hover:bg-gray-200 border border-gray-300 text-gray-900 py-2 rounded-xl text-xs font-semibold transition-all"
                                  >
                                    Reschedule
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="flex flex-col gap-3 overflow-y-auto max-h-[380px]">
                              {orders.filter(o => o.customerPhone === currentCustomer.phone).length === 0 ? (
                                <div className="text-center py-10 text-xs text-gray-500">No active orders placed yet.</div>
                              ) : (
                                orders
                                  .filter(o => o.customerPhone === currentCustomer.phone)
                                  .map(o => (
                                    <div 
                                      key={o.id} 
                                      onClick={() => setSelectedOrderForTracking(o)}
                                      className="bg-white p-3 rounded-xl border border-gray-200 hover:border-blue-500/30 transition-all flex items-center justify-between cursor-pointer"
                                    >
                                      <div>
                                        <div className="text-xs font-bold text-gray-900">{o.id}</div>
                                        <div className="text-[11px] text-gray-500 mt-0.5">{o.createdAt}</div>
                                        <div className="text-[12px] font-semibold text-blue-700 mt-1">{o.status}</div>
                                      </div>
                                      <div className="text-right">
                                        <div className="text-xs font-extrabold text-gray-900">₹{o.total}</div>
                                        <span className={`inline-block text-[11px] font-bold px-1.5 py-0.5 rounded mt-1 ${o.paymentStatus === 'Paid' ? 'bg-emerald-500/10 text-emerald-700' : 'bg-amber-500/10 text-amber-700'}`}>
                                          {o.paymentStatus}
                                        </span>
                                      </div>
                                    </div>
                                  ))
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* SUPPORT & ADMIN GATEWAY TAB */}
                                            {/* SUPPORT & ADMIN GATEWAY TAB */}
                      {customerActiveTab === 'support' && (
                        <div className="flex flex-col gap-4 text-left max-h-[500px] overflow-y-auto pb-6 pr-1">
                          
                          <div className="flex items-center gap-2 mb-1">
                            <button onClick={() => setCustomerActiveTab('home')} className="flex items-center gap-1 pl-1 pr-2 py-1 hover:bg-gray-200 rounded-lg text-gray-600">
                              <ArrowLeft className="size-4" />
                              <span className="text-[12px] font-bold">Back</span>
                            </button>
                            <h3 className="text-sm font-bold text-gray-900">Help & Support</h3>
                          </div>

                          {/* Quick Support Actions */}
                          <div className="grid grid-cols-2 gap-3">
                            <a 
                              href={`tel:+91${supportContact.phone}`}
                              className="flex flex-col items-center justify-center gap-2 p-4 bg-blue-50 border border-blue-200 rounded-2xl text-center shadow-sm hover:bg-blue-100 transition-colors"
                            >
                              <div className="size-8 rounded-full bg-blue-500/20 flex items-center justify-center text-blue-700">
                                <Phone className="size-4" strokeWidth={2.5} />
                              </div>
                              <span className="text-[12px] font-bold text-blue-700">Call Us Directly</span>
                              <span className="text-[11px] text-blue-700/90 -mt-1">+91 {supportContact.phone}</span>
                            </a>
                            <a
                              href={`https://wa.me/91${supportContact.whatsapp}`}
                              target="_blank" 
                              rel="noreferrer" 
                              className="flex flex-col items-center justify-center gap-2 p-4 bg-blue-50 border border-blue-200 rounded-2xl text-center shadow-sm hover:bg-blue-100 transition-colors"
                            >
                              <div className="size-8 rounded-full bg-blue-500/20 flex items-center justify-center text-blue-700">
                                <Truck className="size-4" strokeWidth={2.5} />
                              </div>
                              <span className="text-[12px] font-bold text-blue-700">Chat with Us</span>
                              <span className="text-[11px] text-blue-700/80 -mt-1">Active on WhatsApp</span>
                            </a>
                          </div>

                          <p className="text-[12px] text-gray-500 text-center -mt-1">We're available 8 AM – 8 PM every day — call or WhatsApp us directly above.</p>

                          {/* Detailed Support Categories Accordion */}
                          <div className="bg-white border border-gray-200 p-4 rounded-2xl flex flex-col gap-4 shadow-sm">

                            {/* Garment Quality & Issues */}
                            <div>
                              <h4 className="text-xs font-black text-gray-950 mb-2 flex items-center gap-1.5">👕 Garment & Quality Issues</h4>
                              <div className="flex flex-col gap-2">
                                {[
                                  { q: "What if some of my clothes are missing?", a: "We have strict CCTV tracking at our pressing centers. If an item is verified missing, we immediately resolve it or credit up to 5x the service cost of that garment to your wallet." },
                                  { q: "What if there are quality or crease issues?", a: "We stand by our quality! If you find any poor creases or quality issues, contact us within 24 hours of delivery, and we will collect and re-iron the garments completely free of cost." }
                                ].map((item, idx) => {
                                  const keyIndex = 10 + idx;
                                  return (
                                    <div key={keyIndex} className="border border-gray-155 rounded-xl overflow-hidden">
                                      <button 
                                        onClick={() => setExpandedFaq(expandedFaq === keyIndex ? null : keyIndex)}
                                        className="w-full text-left bg-gray-50 p-2.5 flex justify-between items-center text-[12px] font-bold text-gray-700 hover:bg-gray-100"
                                      >
                                        <span>{item.q}</span>
                                        <ChevronRight className={`size-3 text-gray-500 transition-all ${expandedFaq === keyIndex ? 'rotate-90' : ''}`} />
                                      </button>
                                      {expandedFaq === keyIndex && (
                                        <div className="p-2.5 bg-white text-[11px] text-gray-500 leading-relaxed border-t border-gray-100">
                                          {item.a}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Order Tracking */}
                            <div className="border-t border-gray-100 pt-3">
                              <h4 className="text-xs font-black text-gray-950 mb-2 flex items-center gap-1.5">📦 Order Tracking</h4>
                              <div className="border border-gray-155 rounded-xl overflow-hidden">
                                <button 
                                  onClick={() => setExpandedFaq(expandedFaq === 20 ? null : 20)}
                                  className="w-full text-left bg-gray-50 p-2.5 flex justify-between items-center text-[12px] font-bold text-gray-700 hover:bg-gray-100"
                                >
                                  <span>Where is my active order?</span>
                                  <ChevronRight className={`size-3 text-gray-500 transition-all ${expandedFaq === 20 ? 'rotate-90' : ''}`} />
                                </button>
                                {expandedFaq === 20 && (
                                  <div className="p-2.5 bg-white text-[11px] text-gray-500 leading-relaxed border-t border-gray-100">
                                    You can track the live progress of your order by going to the "My Orders" tab on the bottom navigation bar and tapping on your active booking.
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Payment Problems */}
                            <div className="border-t border-gray-100 pt-3">
                              <h4 className="text-xs font-black text-gray-950 mb-2 flex items-center gap-1.5">💳 Payment Problems</h4>
                              <div className="border border-gray-155 rounded-xl overflow-hidden">
                                <button 
                                  onClick={() => setExpandedFaq(expandedFaq === 30 ? null : 30)}
                                  className="w-full text-left bg-gray-50 p-2.5 flex justify-between items-center text-[12px] font-bold text-gray-700 hover:bg-gray-100"
                                >
                                  <span>Transaction failed but money deducted?</span>
                                  <ChevronRight className={`size-3 text-gray-500 transition-all ${expandedFaq === 30 ? 'rotate-90' : ''}`} />
                                </button>
                                {expandedFaq === 30 && (
                                  <div className="p-2.5 bg-white text-[11px] text-gray-500 leading-relaxed border-t border-gray-100">
                                    Do not worry! In case of gateway failures, deducted funds are automatically refunded to your original payment source within 3-5 working days by Cashfree.
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* General FAQs */}
                            <div className="border-t border-gray-100 pt-3">
                              <h4 className="text-xs font-black text-gray-950 mb-2 flex items-center gap-1.5">❓ General FAQ</h4>
                              <div className="flex flex-col gap-2">
                                {[
                                  { q: "Pricing & Scheduling", a: "Pricing is transparently listed on the 'Price List' page. You can choose any pickup date and time slot from the scheduling panel during booking." },
                                  { q: "Delivery details", a: "Standard delivery is completed within 24-48 hours. Pickup and delivery are completely free for all orders above ₹150." },
                                  { q: "Cancellations & Rescheduling", a: "You can cancel any placed order directly from 'My Orders' before it is picked up by our rider. Rescheduling is also supported." },
                                  { q: "Garment Care guidelines", a: "We read fabric labels. Everything is ironed by hand, delicate fabrics on a low heat, and household items are handled carefully." },
                                  { q: "Wallet & Referral program", a: "Share your code from the 'Refer & Earn' tab. When the friend you invited has their first order delivered, ₹25 is added to your wallet. The reward goes to you, the one who referred them." }
                                ].map((item, idx) => {
                                  const keyIndex = 40 + idx;
                                  return (
                                    <div key={keyIndex} className="border border-gray-155 rounded-xl overflow-hidden">
                                      <button 
                                        onClick={() => setExpandedFaq(expandedFaq === keyIndex ? null : keyIndex)}
                                        className="w-full text-left bg-gray-50 p-2.5 flex justify-between items-center text-[12px] font-bold text-gray-700 hover:bg-gray-100"
                                      >
                                        <span>{item.q}</span>
                                        <ChevronRight className={`size-3 text-gray-500 transition-all ${expandedFaq === keyIndex ? 'rotate-90' : ''}`} />
                                      </button>
                                      {expandedFaq === keyIndex && (
                                        <div className="p-2.5 bg-white text-[11px] text-gray-500 leading-relaxed border-t border-gray-100">
                                          {item.a}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>



                        </div>
                      )}

                      {customerActiveTab === 'subscriptions' && (
                        <div className="flex flex-col gap-4 text-left">
                          <div className="flex items-center gap-2 mb-1">
                            <button onClick={() => setCustomerActiveTab('home')} className="flex items-center gap-1 pl-1 pr-2 py-1 hover:bg-gray-200 rounded-lg text-gray-600">
                              <ArrowLeft className="size-4" />
                              <span className="text-[12px] font-bold">Back</span>
                            </button>
                            <h3 className="text-sm font-bold text-gray-900">PressGo Prime Plans</h3>
                          </div>
                          
                          <div className="w-full h-32 rounded-2xl overflow-hidden relative shadow-lg">
                            <img src="/subscription_banner_1785298423353.png" alt="Prime Subscription" className="w-full h-full object-cover opacity-80 mix-blend-screen" />
                            <div className="absolute inset-0 flex flex-col justify-end p-4 bg-gradient-to-t from-slate-950 to-transparent">
                              <h4 className="font-display font-semibold text-white text-2xl drop-shadow-md">PressGo Prime</h4>
                              <p className="text-amber-300 text-xs font-bold mt-0.5 drop-shadow-md">Subscribe & Save</p>
                            </div>
                          </div>

                          <div className="flex flex-col gap-3 pb-2">
                            {[
                              { name: 'Bronze', discount: 15, price: 299, color: 'text-orange-700', bg: 'bg-orange-300/10', border: 'border-orange-300' },
                              { name: 'Silver', discount: 25, price: 499, color: 'text-gray-700', bg: 'bg-slate-300/10', border: 'border-slate-300' },
                              { name: 'Gold', discount: 35, price: 699, color: 'text-amber-700', bg: 'bg-amber-400/10', border: 'border-amber-400' }
                            ].map(plan => (
                              <div key={plan.name} className={`border ${userSubscription === plan.name ? plan.border : 'border-gray-200'} bg-white rounded-xl p-4 relative overflow-hidden transition-all`}>
                                {userSubscription === plan.name && <div className="absolute top-0 right-0 bg-emerald-700 text-white text-[11px] font-bold px-2 py-1.5 rounded-bl-lg">ACTIVE</div>}
                                <div className="flex justify-between items-center mb-2">
                                  <h4 className={`font-bold ${plan.color} text-sm flex items-center gap-1.5`}>
                                    <Star className="size-4" fill="currentColor" /> {plan.name} Plan
                                  </h4>
                                  <span className="text-gray-900 font-extrabold">₹{plan.price}<span className="text-[11px] text-gray-500 font-normal">/mo</span></span>
                                </div>
                                <p className="text-[12px] text-gray-500">Gets flat {plan.discount}% discount on all orders placed. Plus free delivery on orders near to your location!</p>
                                <button
                                  onClick={() => handleSubscribe(plan.name)}
                                  disabled={userSubscription === plan.name}
                                  className={`w-full mt-3 py-2 rounded-lg text-xs font-bold ${userSubscription === plan.name ? 'bg-gray-200 text-gray-500' : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'}`}
                                >
                                  {userSubscription === plan.name ? `Active Plan (${plan.discount}% Discount)` : 'Subscribe Now'}
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {customerActiveTab === 'profile' && currentCustomer && (
                        <div className="flex flex-col gap-4 text-left pb-6 pr-1 animate-fade-in">
                          <div className="flex items-center gap-2 mb-1">
                            <button onClick={() => setCustomerActiveTab('home')} className="flex items-center gap-1 pl-1 pr-2 py-1 hover:bg-gray-200 rounded-lg text-gray-600">
                              <ArrowLeft className="size-4" />
                              <span className="text-[12px] font-bold">Back</span>
                            </button>
                            <h3 className="text-sm font-bold text-gray-900 font-sans">My Profile</h3>
                          </div>

                          {/* Profile Card Info */}
                          <div className="bg-gradient-to-tr from-slate-900 to-slate-800 rounded-2xl p-5 text-white flex flex-col gap-3 shadow-lg relative overflow-hidden">
                            <div className="absolute top-0 right-0 size-24 bg-white/5 rounded-full blur-xl"></div>
                            <div className="flex items-center gap-3 relative z-10">
                              <div className="size-12 bg-white/20 rounded-full flex items-center justify-center text-white text-lg font-bold shadow-inner">
                                {(currentCustomer.name || 'User').slice(0, 2).toUpperCase()}
                              </div>
                              <div className="flex-1 min-w-0">
                                <h4 className="font-extrabold text-sm truncate">{currentCustomer.name}</h4>
                                <p className="text-[12px] text-gray-300 font-medium truncate mt-0.5">{currentCustomer.phone}</p>
                              </div>
                            </div>
                            <div className="border-t border-white/10 pt-2 text-[12px] text-gray-400 flex justify-between">
                              <span>Membership</span>
                              <span className="font-bold text-amber-300">{currentCustomer.activePlan ? `${currentCustomer.activePlan} Prime` : 'Standard Customer'}</span>
                            </div>
                          </div>

                          {/* Manage Addresses Section */}
                          <div className="bg-white border border-gray-200 rounded-2xl p-4 flex flex-col gap-3 shadow-sm">
                            <h4 className="text-xs font-bold text-gray-950 flex items-center gap-1">
                              <MapPin className="size-4 text-blue-700" /> Saved Addresses
                            </h4>
                            <div className="flex flex-col gap-2 max-h-36 overflow-y-auto">
                              {(!currentCustomer.addresses || currentCustomer.addresses.length === 0) ? (
                                <p className="text-[12px] text-gray-500">No addresses saved yet.</p>
                              ) : (
                                currentCustomer.addresses?.map((addr: any) => (
                                  <div key={addr.id} className="p-2.5 bg-gray-50 rounded-xl border border-gray-250 flex items-start justify-between">
                                    <div className="flex-1 min-w-0 pr-2">
                                      <span className="text-[11px] font-extrabold uppercase bg-gray-200 text-gray-700 px-1 rounded">{addr.label}</span>
                                      <p className="text-[12px] text-gray-500 leading-snug mt-1 truncate">{addr.fullAddress}</p>
                                    </div>
                                    <button 
                                      onClick={() => {
                                        customConfirm('Delete this address?', () => {
                                          const addresses = (currentCustomer.addresses || []).filter((a: any) => a.id !== addr.id);
                                          const updated = { ...currentCustomer, addresses };
                                          setCurrentCustomer(updated);
                                          fetch(`${API_URL}/customers/${currentCustomer.phone}`, {
                                            method: 'PUT',
                                            headers: authHeaders(),
                                            body: JSON.stringify(updated)
                                          });
                                        });
                                      }}
                                      className="text-blue-700 hover:text-blue-700 text-[12px] font-bold shrink-0 self-center"
                                    >
                                      Remove
                                    </button>
                                  </div>
                                ))
                              )}
                            </div>

                            {/* Add Address Inside Profile */}
                            {showAddAddress ? (
                              <div className="flex flex-col gap-2 border-t border-gray-150 pt-2">
                                <div className="flex gap-2">
                                  {['Home', 'Office', 'Other'].map(lbl => (
                                    <button 
                                      key={lbl}
                                      onClick={() => setNewAddressLabel(lbl)}
                                      className={`px-2.5 py-1.5 text-[11px] font-bold rounded-lg ${newAddressLabel === lbl ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500'}`}
                                    >
                                      {lbl}
                                    </button>
                                  ))}
                                </div>
                                <input 
                                  type="text" 
                                  placeholder="Enter complete address details"
                                  value={newAddressText}
                                  onChange={e => setNewAddressText(e.target.value)}
                                  className="bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1.5 text-[12px] text-gray-900 outline-none"
                                />
                                <div className="flex gap-2">
                                  <button onClick={handleAddAddress} className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-1.5 rounded text-[12px] font-bold">Save</button>
                                  <button onClick={() => setShowAddAddress(false)} className="flex-1 bg-gray-200 text-gray-700 py-1.5 rounded text-[12px] font-bold">Cancel</button>
                                </div>
                              </div>
                            ) : (
                              <button onClick={() => setShowAddAddress(true)} className="text-left text-[12px] font-bold text-blue-700 hover:underline">
                                + Add New Address
                              </button>
                            )}
                          </div>

                          {/* Backup sign-in. Without an email on file the fallback login has
                              nothing to match, so this has to exist before it's ever needed. */}
                          <div className="w-full p-3.5 bg-gray-50 border border-gray-200 rounded-2xl flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                              
                              <span className="text-xs font-bold text-gray-900">Backup Sign-In Email</span>
                            </div>
                            <p className="text-[11px] text-gray-500 leading-snug">
                              Add an email and you can still sign in if an SMS ever fails to arrive.
                            </p>
                            <div className="flex gap-2">
                              <input
                                type="email"
                                value={profileEmail}
                                onChange={e => setProfileEmail(e.target.value)}
                                placeholder="you@example.com"
                                className="flex-1 bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                              />
                              <button
                                onClick={saveProfileEmail}
                                className="bg-blue-600 hover:bg-blue-700 text-white px-4 rounded-xl text-xs font-semibold"
                              >
                                Save
                              </button>
                            </div>
                          </div>

                          {/* Help & Support Button inside Profile */}
                          <button
                            onClick={() => setCustomerActiveTab('support')}
                            className="w-full text-left p-3.5 bg-blue-50 hover:bg-blue-100 border border-blue-100 rounded-2xl text-blue-800 flex justify-between items-center shadow-sm"
                          >
                            <div className="flex items-center gap-2">
                              <HelpCircle className="size-4 text-blue-700" />
                              <span className="text-xs font-bold font-sans">Help & Support (FAQ)</span>
                            </div>
                            <ChevronRight className="size-4 text-blue-700" />
                          </button>

                          {/* App Settings / Information & Legal */}
                          <div className="bg-white border border-gray-200 rounded-2xl p-4 flex flex-col gap-2.5 shadow-sm">
                            <h4 className="text-xs font-bold text-gray-950 flex items-center gap-1">
                              <Settings className="size-4 text-gray-500" /> Settings & Policies
                            </h4>
                            <div className="flex flex-col gap-1 text-[12px]">
                              <button onClick={() => window.open('/terms.html', '_blank')} className="w-full text-left p-2 hover:bg-gray-50 rounded-lg text-gray-700 flex justify-between items-center border border-gray-100">
                                <span>Terms & Conditions</span>
                                <ChevronRight className="size-3.5 text-gray-500" />
                              </button>
                              <button onClick={() => window.open('/privacy.html', '_blank')} className="w-full text-left p-2 hover:bg-gray-50 rounded-lg text-gray-700 flex justify-between items-center border border-gray-100">
                                <span>Privacy & Policy</span>
                                <ChevronRight className="size-3.5 text-gray-500" />
                              </button>
                            </div>
                          </div>

                          {/* Danger Zone: Delete Account */}
                          <div className="bg-blue-50/50 border border-blue-200 rounded-2xl p-4 flex flex-col gap-2 shadow-sm">
                            <h4 className="text-xs font-bold text-blue-800">Danger Zone</h4>
                            <p className="text-[12px] text-gray-600 leading-relaxed">Permanently delete your profile and account information. This action is irreversible.</p>
                            <button
                              onClick={() => {
                                customConfirm('⚠️ WARNING: Deleting your account will remove your address list, purchase logs, and remaining wallet balance. Are you sure you want to proceed?', () => {
                                  customConfirm('Are you absolutely certain? This cannot be undone.', () => {
                                    fetch(`${API_URL}/customers/${currentCustomer.phone}`, {
                                      method: 'DELETE',
                                      headers: authHeaders()
                                    })
                                      .then(res => {
                                        if (!res.ok) throw new Error('Failed to delete account');
                                        setSession(null);
                                        setCurrentCustomer(null);
                                        if (Capacitor.isNativePlatform()) {
                                          FirebaseAuthentication.signOut().catch(() => {});
                                          nativeVerificationIdRef.current = null;
                                        } else {
                                          recaptchaVerifierRef.current?.clear();
                                          recaptchaVerifierRef.current = null;
                                        }
                                        localStorage.removeItem('iron_current_user');
                                        setCustomerActiveTab('home');
                                        customAlert('Your profile has been deleted successfully. We hope to see you again! ❤️');
                                      })
                                      .catch(err => customAlert('Could not delete your account: ' + err.message));
                                  });
                                });
                              }}
                              className="w-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold py-2 rounded-xl mt-1 shadow-sm transition-all"
                            >
                              Delete My Account Permanently
                            </button>
                          </div>
                        </div>
                      )}

                    </div>

                    {/* Premium Iztri-Style Bottom Navigation Bar */}
                    <div className="border-t border-gray-200/60 pt-3 pb-1 flex justify-around bg-white/90 backdrop-blur-md text-gray-500 -mx-4 px-2 mt-4 sticky bottom-0 z-10 shadow-[0_-4px_20px_rgba(0,0,0,0.2)]">
                      {[
                        { tab: 'home', label: 'Home', icon: Smartphone },
                        { tab: 'order', label: 'Book', icon: Plus },
                        // Prime is hidden unless switched on in admin. The plan cards
                        // promised a flat 35% while the engine gave 15% on the light
                        // garments people actually send, and at a 27.5% base margin no
                        // percentage-discount plan can be worth its own monthly fee.
                        // Existing plan holders keep their discount either way.
                        ...(pricingRules.primeEnabled ? [{ tab: 'subscriptions', label: 'Prime', icon: Star }] : []),
                        { tab: 'history', label: 'Orders', icon: ShoppingBag },
                        { tab: 'profile', label: 'Profile', icon: User }
                      ].map(item => {
                        const Icon = item.icon
                        const isActive = customerActiveTab === item.tab
                        return (
                          <button 
                            key={item.tab}
                            onClick={() => {
                              setCustomerActiveTab(item.tab as any);
                              setSelectedOrderForTracking(null);
                            }}
                            className="relative flex flex-col items-center gap-1.5 py-1 px-3 rounded-xl transition-all w-14"
                          >
                            <div className={`relative flex items-center justify-center transition-all ${isActive ? 'text-blue-700' : 'text-gray-500 group-hover:text-gray-700'}`}>
                              <Icon className={`size-[18px] ${isActive ? 'fill-blue-500/10' : ''}`} strokeWidth={isActive ? 2.5 : 2} />
                              {isActive && (
                                <div className="absolute -inset-1.5 bg-blue-500/10 rounded-full blur-sm" />
                              )}
                            </div>
                            <span className={`text-[11px] font-bold tracking-wide transition-all ${isActive ? 'text-blue-700' : 'text-gray-500'}`}>
                              {item.label}
                            </span>
                            {isActive && (
                              <div className="absolute top-0 inset-x-0 mx-auto w-1 h-1 rounded-full bg-blue-600" />
                            )}
                          </button>
                        );
                      })}
                    </div>

                  </div>
                )}

              </div>
            </div>

            {/* Our own in-app checkout modal — the customer picks a method here, then Cashfree's own widget opens for UPI/Card/NetBanking */}
            {showCheckoutModal && (
              // fixed, not absolute: this used to be absolutely positioned inside the
              // phone-frame mockup (hence the old rounded-[40px] matching its bezel),
              // which only worked while that frame was a fixed-height box. Once the
              // shell grew to its content height, inset-0 spanned the whole ~1200px
              // page and items-end parked the panel below the fold — invisible, but
              // still covering every tab and swallowing clicks. Every other modal here
              // already uses fixed inset-0; this is now consistent with them.
              <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                <div className="w-full max-w-md max-h-[85vh] overflow-y-auto bg-gray-50 border border-gray-200 rounded-3xl p-5 text-left flex flex-col gap-4 animate-slide-up shadow-2xl">
                  
                  {/* Checkout Header */}
                  <div className="flex items-center justify-between pb-3 border-b border-gray-200">
                    <div>
                      <h4 className="text-xs font-bold text-gray-500">PressGo Checkout</h4>
                      <h3 className="font-display text-lg font-semibold text-gray-900 mt-0.5">Pay ₹{confirmedQuote?.total ?? calculateTotals().total}</h3>
                    </div>
                    <button onClick={() => { setShowCheckoutModal(false); setConfirmedQuote(null); setIsSubmittingOrder(false); }} className="text-xs text-gray-500 hover:text-gray-900">Cancel</button>
                  </div>

                  {/* Payment Options */}
                  <div className="flex flex-col gap-2.5">
                    <label className="text-[11px] font-bold text-gray-500 uppercase">Select Payment Mode</label>
                    
                    <button 
                      onClick={() => setPaymentMethod('UPI')}
                      className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${paymentMethod === 'UPI' ? 'bg-blue-500/10 border-blue-500 text-blue-700' : 'bg-white border-gray-200 text-gray-700'}`}
                    >
                      <CreditCard className="size-4 text-purple-500" />
                      <div className="text-xs font-semibold text-left">
                        <span>UPI Payment (PhonePe, GPay)</span>
                        <div className="text-[11px] opacity-75">Pay digitally using QR/UPI App</div>
                      </div>
                    </button>

                    <button 
                      onClick={() => setPaymentMethod('Wallet')}
                      className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${paymentMethod === 'Wallet' ? 'bg-blue-500/10 border-blue-500 text-blue-700' : 'bg-white border-gray-200 text-gray-700'}`}
                    >
                      <Wallet className="size-4 text-blue-700" />
                      <div className="text-xs font-semibold text-left">
                        <span>PressGo Wallet</span>
                        <div className="text-[11px] opacity-75">Pay using your prepaid balance</div>
                      </div>
                    </button>

                    {/* Card and net banking exist only on the gateway's own screen, so
                        without a live session there is nothing to send the customer to.
                        Offering them anyway placed an order that said "confirmed" and was
                        never paid. Hidden rather than greyed out: a shop that does not
                        take cards should look like a shop that does not take cards, not a
                        broken one. Both return by themselves once the gateway answers. */}
                    {gatewayOrderData?.liveMode && (
                      <>
                        <button
                          onClick={() => setPaymentMethod('Card')}
                          className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${paymentMethod === 'Card' ? 'bg-blue-500/10 border-blue-500 text-blue-700' : 'bg-white border-gray-200 text-gray-700'}`}
                        >
                          <CreditCard className="size-4 text-blue-500" />
                          <div className="text-xs font-semibold text-left">
                            <span>Credit / Debit Cards</span>
                            <div className="text-[11px] opacity-75">Pay securely via Visa, Mastercard, RuPay</div>
                          </div>
                        </button>

                        <button
                          onClick={() => setPaymentMethod('NetBanking')}
                          className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${paymentMethod === 'NetBanking' ? 'bg-blue-500/10 border-blue-500 text-blue-700' : 'bg-white border-gray-200 text-gray-700'}`}
                        >
                          <Landmark className="size-4 text-amber-700" />
                          <div className="text-xs font-semibold text-left">
                            <span>NetBanking</span>
                            <div className="text-[11px] opacity-75">Pay directly through your bank account</div>
                          </div>
                        </button>
                      </>
                    )}

                    <button 
                      onClick={() => setPaymentMethod('COD')}
                      className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${paymentMethod === 'COD' ? 'bg-blue-500/10 border-blue-500 text-blue-700' : 'bg-white border-gray-200 text-gray-700'}`}
                    >
                      <Truck className="size-4 text-blue-700" />
                      <div className="text-xs font-semibold text-left">
                        <span>Pay On Pickup</span>
                        <div className="text-[11px] opacity-75">Pay cash or digital at pickup time</div>
                      </div>
                    </button>
                  </div>

                  {paymentMethod === 'UPI' && (
                    <div className="bg-white border border-gray-200 p-3 rounded-xl flex flex-col gap-2 mt-1 text-left text-xs animate-fade-in">
                      <div className="font-bold text-gray-900 flex items-center justify-between">
                        <span>📱 Direct UPI Transfer</span>
                      </div>
                      
                      {/* One action per platform, and the amount filled in.

                          This screen used to offer four routes at once — copy the ID, open
                          an app, scan a code, type a reference — because each one failed on
                          some phone and every failure was answered by adding another
                          option. Four ways to do a thing reads as no way to do it.

                          The split is because the platforms genuinely differ. On Android
                          the page can name the app it wants, so it asks which one the
                          customer has and goes straight there. On iOS it cannot: a upi://
                          link lands in whatever app claimed the scheme, which on a real
                          iPhone opened an app that then failed outright. Offering that as
                          the main action on iOS is offering a trap, so there the copy
                          route — which works in every app, every time, for two more taps
                          — is the main action and the link is demoted into the
                          disclosure. */}
                      {nativeUpi ? (
                        // The Android app. The payment app reports back, so this is the
                        // only place in PressGo where paying and returning is one
                        // movement: tap, pay, land back here with the order placed and
                        // the bank's reference already attached. No gateway involved and
                        // the money goes straight to the shop.
                        <>
                          <button
                            onClick={payWithNativeUpi}
                            disabled={isSubmittingOrder}
                            className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white py-3.5 rounded-xl font-bold text-sm transition-colors"
                          >
                            {isSubmittingOrder ? 'Waiting for your UPI app…' : `Pay ₹${confirmedQuote?.total ?? calculateTotals().total} with UPI`}
                          </button>
                          <p className="text-[11px] text-gray-500 leading-snug text-center">
                            Pick your UPI app, pay, and you&apos;ll come straight back here.
                            Your order is placed automatically.
                          </p>
                        </>
                      ) : canPickUpiApp() ? (
                        <>
                          <div className="text-[11px] font-bold text-gray-700">
                            Pay ₹{confirmedQuote?.total ?? calculateTotals().total} — tap the app you use
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            {UPI_APPS.map(app => (
                              <a
                                key={app.pkg}
                                href={upiAppUri(app.pkg, upiDetails.id, upiDetails.payeeName, confirmedQuote?.total ?? calculateTotals().total)}
                                className="bg-blue-600 hover:bg-blue-700 text-center text-white py-3 rounded-xl font-bold text-[12px] leading-tight transition-colors"
                              >
                                {app.label}
                              </a>
                            ))}
                          </div>
                          <p className="text-[11px] text-gray-500 leading-snug text-center">
                            Opens with the amount filled in. Nothing happened? You don&apos;t
                            have that app — use another, or copy the ID below.
                          </p>
                        </>
                      ) : (
                        // iPhone, and anything else that cannot name an app. A upi:// link
                        // here lands wherever the phone decides, so the reliable route
                        // leads instead of hiding behind a disclosure.
                        <>
                          <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 flex flex-col gap-2">
                            <div className="text-[11px] font-bold text-blue-900">
                              Pay ₹{confirmedQuote?.total ?? calculateTotals().total} to this UPI ID
                            </div>
                            <div className="flex items-center gap-2">
                              <div className="flex-1 min-w-0 font-bold text-blue-700 select-all truncate bg-white rounded-lg px-2.5 py-2 border border-blue-200">
                                {upiDetails.id}
                              </div>
                              <button
                                onClick={() => {
                                  navigator.clipboard?.writeText(upiDetails.id)
                                    .then(() => triggerNotification('UPI ID copied — now open PhonePe or Google Pay'))
                                    .catch(() => customAlert('Could not copy. Press and hold the ID to select it.'));
                                }}
                                className="shrink-0 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold px-3.5 py-2.5 rounded-lg"
                              >
                                Copy
                              </button>
                            </div>
                            <p className="text-[11px] text-blue-900/80 leading-snug">
                              Copy it, open PhonePe or Google Pay, paste it and pay ₹{confirmedQuote?.total ?? calculateTotals().total}.
                            </p>
                          </div>
                        </>
                      )}

                      {/* The step customers miss. Paying in another app does not place the
                          order — the money goes straight to the shop and PressGo never
                          sees it, so nothing here can know it happened. Somebody who pays
                          and then closes the page has paid for an order that does not
                          exist, which is the one failure on this screen that costs real
                          money, so it stays visible while everything else folds away. */}
                      {/* Not on the native route, where the app gets the outcome back and
                          places the order itself — telling that customer to come back and
                          submit would have them place the order twice. */}
                      {!nativeUpi && (
                        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3">
                          <p className="text-[11px] font-bold text-amber-900 leading-snug">
                            After paying, come back here and tap Confirm &amp; Submit Order.
                            Paying on its own does not reach the shop.
                          </p>
                        </div>
                      )}

                      <details className="bg-gray-50 rounded-xl px-3 py-2">
                        <summary className="text-[11px] font-bold text-gray-700 cursor-pointer">
                          Didn&apos;t work, or paying another way?
                        </summary>
                        <div className="flex flex-col gap-3 pt-3">
                          {/* Only where it is not already the main action, or it appears
                              twice on the same screen. */}
                          {canPickUpiApp() && (
                            <div>
                              <div className="text-[11px] font-bold text-gray-700 mb-1.5">Pay this UPI ID from any app</div>
                              <div className="flex items-center gap-2">
                                <div className="flex-1 min-w-0 font-bold text-blue-700 select-all truncate bg-white rounded-lg px-2.5 py-2 border border-gray-200">
                                  {upiDetails.id}
                                </div>
                                <button
                                  onClick={() => {
                                    navigator.clipboard?.writeText(upiDetails.id)
                                      .then(() => triggerNotification('UPI ID copied — now open PhonePe or Google Pay'))
                                      .catch(() => customAlert('Could not copy. Press and hold the ID to select it.'));
                                  }}
                                  className="shrink-0 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold px-3.5 py-2.5 rounded-lg"
                                >
                                  Copy
                                </button>
                              </div>
                            </div>
                          )}

                          {/* iOS only. Kept because it does work on some iPhones, demoted
                              because on others it opens an app that fails, and a customer
                              who meets that first concludes the app is broken. */}
                          {!canPickUpiApp() && (
                            <a
                              href={upiPayUri(upiDetails.id, upiDetails.payeeName, confirmedQuote?.total ?? calculateTotals().total)}
                              className="w-full bg-white hover:bg-gray-100 text-center text-gray-900 py-2.5 rounded-lg font-semibold border border-gray-200 text-xs transition-colors"
                            >
                              Try opening a UPI app directly
                            </a>
                          )}

                          {/* A customer ordering on their phone cannot scan a code shown on
                              that same phone. This is for a second device, or the shop. */}
                          {upiDetails.id && (
                            <div className="flex flex-col items-center gap-1.5">
                              <img
                                src={upiQrSrc(upiDetails.id, 220, upiDetails.payeeName, confirmedQuote?.total ?? calculateTotals().total)}
                                alt="UPI QR code"
                                className="w-32 h-32 object-contain bg-white p-1.5 rounded-lg"
                              />
                              <p className="text-[11px] text-gray-500 text-center leading-snug">
                                Scan from another phone.
                              </p>
                            </div>
                          )}

                          <div>
                            <input
                              value={upiReference}
                              onChange={e => setUpiReference(e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 24))}
                              placeholder="UPI reference number (optional)"
                              className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                            />
                            <p className="text-[11px] text-gray-500 leading-snug mt-1">
                              Your UPI app shows this after paying. Adding it helps the shop
                              find your payment.
                            </p>
                          </div>
                        </div>
                      </details>
                    </div>
                  )}

                  {paymentMethod === 'Card' && (
                    <div className="bg-white border border-gray-200 p-3 rounded-xl flex flex-col gap-1 mt-1 text-left text-xs animate-fade-in">
                      <div className="font-bold text-gray-900">💳 Credit / Debit Card</div>
                      <p className="text-gray-500 text-[11px] leading-relaxed">Tap "Confirm & Submit Order" — you'll enter your card number, expiry, and CVV once, on Cashfree's secure payment screen. We never see or store those details.</p>
                    </div>
                  )}

                  {paymentMethod === 'NetBanking' && (
                    <div className="bg-white border border-gray-200 p-3 rounded-xl flex flex-col gap-1 mt-1 text-left text-xs animate-fade-in">
                      <div className="font-bold text-gray-900">🏦 NetBanking</div>
                      <p className="text-gray-500 text-[11px] leading-relaxed">Tap "Confirm & Submit Order" — you'll pick your bank and log in securely on Cashfree's payment screen.</p>
                    </div>
                  )}

                  {paymentMethod === 'Wallet' && (
                    <div className="bg-white border border-gray-200 p-3 rounded-xl flex flex-col gap-2 mt-1 text-left text-xs animate-fade-in">
                      <div className="font-bold text-gray-900 flex items-center justify-between">
                        <span>💳 PressGo Wallet Balance</span>
                        <span className="text-blue-700">₹{currentCustomer?.walletBalance || 0}</span>
                      </div>
                      
                      {(currentCustomer?.walletBalance || 0) < (confirmedQuote?.total ?? calculateTotals().total) ? (
                        <div className="flex flex-col gap-1.5 mt-1 border-t border-gray-100 pt-2">
                          <p className="text-blue-700 text-[12px] font-bold">⚠️ Insufficient Wallet Balance (Need ₹{(confirmedQuote?.total ?? calculateTotals().total) - (currentCustomer?.walletBalance || 0)} more)</p>
                          <div className="flex gap-2 mt-1">
                            <input 
                              type="number"
                              placeholder="Amount to Add"
                              value={checkoutAddAmount}
                              onChange={e => setCheckoutAddAmount(e.target.value)}
                              className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs text-gray-900 outline-none"
                            />
                            <button 
                              onClick={handleCheckoutAddFunds}
                              className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[12px] px-3.5 py-1.5 rounded-lg transition-colors"
                            >
                              Add & Pay
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-blue-700 text-[12px] mt-1">Balance is sufficient for this order.</p>
                      )}
                    </div>
                  )}

                  <button
                    onClick={handleCheckoutSubmit}
                    disabled={isSubmittingOrder}
                    className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 disabled:pointer-events-none text-white font-bold py-3 rounded-xl text-xs tracking-wider uppercase text-center mt-2 shadow-md active:translate-y-0.5"
                  >
                    {isSubmittingOrder ? 'Processing…' : paymentMethod === 'UPI' ? 'I have paid — place my order' : 'Confirm & Submit Order'}
                  </button>
                </div>
              </div>
            )}

          </div>
        )}

        {/* --- 2. ADMIN PORTAL / WEB DASHBOARD --- */}
        {(viewMode === 'admin' || viewMode === 'dual') && (
          <div className="flex-1 w-full flex flex-col min-w-0">
            <div className="flex-1 bg-white border border-gray-200 rounded-3xl p-3 sm:p-6 shadow-2xl flex flex-col gap-4 sm:gap-6 min-w-0">

              {/* Admin Tabs — scrolls horizontally on narrow screens instead of
                  cramming all six tabs (plus Sync) into a row that can't fit them */}
              <div className="flex items-center gap-2 border-b border-gray-200 pb-3 min-w-0">
                <div className="flex gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1">
                  {[
                    { tab: 'overview', label: 'Overview', icon: TrendingUp },
                    { tab: 'orders', label: 'Manage Orders', icon: ShoppingBag },
                    { tab: 'offers', label: 'Flash Offers', icon: Gift },
                    { tab: 'prices', label: 'Pricing Rates', icon: Settings },
                    { tab: 'customers', label: 'Customers', icon: Users },
                    { tab: 'settings', label: 'UPI Settings', icon: Key }
                  ].map(item => {
                    const Icon = item.icon
                    const isActive = adminActiveTab === item.tab
                    return (
                      <button
                        key={item.tab}
                        onClick={() => setAdminActiveTab(item.tab as any)}
                        className={`flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${isActive ? 'bg-gray-50 border border-gray-200 text-gray-900' : 'text-gray-500 hover:text-gray-800'}`}
                      >
                        <Icon className="size-3.5 text-blue-700" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                {/* Simulated Refresh */}
                <button
                  onClick={() => triggerNotification('🔄 Real-time data synchronized!')}
                  className="text-xs text-gray-500 hover:text-gray-900 flex items-center gap-1 shrink-0 ml-auto"
                >
                  <RefreshCw className="size-3.5" /> <span className="hidden sm:inline">Sync</span>
                </button>
              </div>

              {/* Admin content views */}
              <div className="flex-1 overflow-y-auto">
                
                {/* OVERVIEW PANEL */}
                {adminActiveTab === 'overview' && (
                  <div className="flex flex-col gap-6 text-left">
                    
                    {/* Metrics Cards Grid */}
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                      
                      <div className="bg-gray-50 border border-gray-200 p-4 rounded-2xl flex flex-col gap-1.5">
                        <span className="text-[12px] font-bold text-gray-500 uppercase">Total Revenue</span>
                        <div className="text-2xl font-extrabold text-gray-900">₹{stat(orderStats?.totalRevenue, totalRevenue).toFixed(2)}</div>
                        <span className="text-[11px] text-emerald-700 font-semibold">100% digital payouts</span>
                      </div>

                      <div className="bg-gray-50 border border-gray-200 p-4 rounded-2xl flex flex-col gap-1.5">
                        <span className="text-[12px] font-bold text-gray-500 uppercase">Pending Pickups</span>
                        <div className="text-2xl font-extrabold text-blue-700">
                          {stat(orderStats?.placed, orders.filter(o => o.status === 'Placed').length)}
                        </div>
                        <span className="text-[11px] text-gray-500">Needs immediate assignment</span>
                      </div>

                      <div className="bg-gray-50 border border-gray-200 p-4 rounded-2xl flex flex-col gap-1.5">
                        <span className="text-[12px] font-bold text-gray-500 uppercase">Active In-process</span>
                        <div className="text-2xl font-extrabold text-amber-700">
                          {stat(orderStats?.inProgress, orders.filter(o => o.status === 'Picked Up' || o.status === 'Ironing').length)}
                        </div>
                        <span className="text-[11px] text-gray-500">Undergoing ironing flow</span>
                      </div>

                      <div className="bg-gray-50 border border-gray-200 p-4 rounded-2xl flex flex-col gap-1.5">
                        <span className="text-[12px] font-bold text-gray-500 uppercase">Completed orders</span>
                        <div className="text-2xl font-extrabold text-emerald-700">
                          {stat(orderStats?.delivered, completedOrders.length)}
                        </div>
                        <span className="text-[11px] text-emerald-700 font-semibold">Delivered & Closed</span>
                      </div>

                    </div>

                    {/* Recent Orders Overview */}
                    <div className="flex flex-col gap-3">
                      <h3 className="text-sm font-bold text-gray-900">Today&apos;s Active Inbound Pickups</h3>
                      <div className="bg-gray-50 border border-gray-200 rounded-2xl overflow-hidden">
                        {orders.length === 0 ? (
                          <div className="p-8 text-center text-xs text-gray-500">No active orders right now.</div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-white text-gray-500 uppercase font-bold text-[11px] border-b border-gray-200">
                                <tr>
                                  <th className="p-3">Order ID</th>
                                  <th className="p-3">Customer</th>
                                  <th className="p-3">Address</th>
                                  <th className="p-3">Schedule</th>
                                  <th className="p-3">Total</th>
                                  <th className="p-3">Status</th>
                                  <th className="p-3 text-right">Action</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-850">
                                {orders.slice(0, 4).map(o => (
                                  <tr key={o.id} className="hover:bg-gray-100/50">
                                    <td className="p-3 font-mono font-bold text-blue-700">{o.id}</td>
                                    <td className="p-3">
                                      <div className="font-semibold text-gray-900">{o.customerName}</div>
                                      <div className="text-[11px] text-gray-500">{o.customerPhone}</div>
                                    </td>
                                    <td className="p-3">
                                      <div className="font-semibold text-gray-900 truncate max-w-[120px]">{o.apartmentNo}</div>
                                      <div className="text-[11px] text-gray-500 truncate max-w-[120px]">{o.address}</div>
                                    </td>
                                    <td className="p-3">
                                      <div className="font-semibold text-gray-900">{o.pickupDate}</div>
                                      <div className="text-[11px] text-gray-500">{o.pickupTime}</div>
                                    </td>
                                    <td className="p-3 font-semibold text-gray-900">₹{o.total}</td>
                                    <td className="p-3">
                                      <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${o.status === 'Delivered' ? 'bg-emerald-500/10 text-emerald-700' : 'bg-blue-500/10 text-blue-700'}`}>
                                        {o.status}
                                      </span>
                                    </td>
                                    <td className="p-3 text-right">
                                      <button 
                                        onClick={() => setAdminActiveTab('orders')}
                                        className="bg-gray-200 hover:bg-gray-300 text-gray-900 px-2 py-1.5 rounded font-bold text-[11px]"
                                      >
                                        Manage
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>

                  </div>
                )}

                {/* MANAGE ORDERS PANEL */}
                {adminActiveTab === 'orders' && (() => {
                  const matching = orders.filter(o => orderMatchesTag(o, tagSearch));
                  return (
                  <div className="flex flex-col gap-4 text-left">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                      <h3 className="text-sm font-bold text-gray-900 shrink-0">All Orders Management Queue</h3>
                      {/* A bag turns up on the bench with a number biroed on it and the
                          shop needs to know whose it is. This reads the tag exactly as
                          written — with or without the bag suffix — and takes a name or
                          a phone number too, so it answers that and "where is Priya's
                          order" from the same box. */}
                      <div className="relative flex-1 min-w-0">
                        <input
                          value={tagSearch}
                          onChange={e => setTagSearch(e.target.value)}
                          placeholder="Find by bag tag, name or phone — e.g. 481920-2"
                          className="w-full bg-white border border-gray-300 rounded-xl pl-3 pr-14 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                        />
                        {tagSearch && (
                          <button
                            onClick={() => setTagSearch('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-bold text-gray-500 hover:text-gray-900"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col gap-3">
                      {orders.length === 0 ? (
                        <div className="bg-gray-50 border border-gray-200 p-8 rounded-2xl text-center text-xs text-gray-500">
                          No order records. Try booking an order in the Customer App on the left!
                        </div>
                      ) : matching.length === 0 ? (
                        <div className="bg-gray-50 border border-gray-200 p-8 rounded-2xl text-center text-xs text-gray-500">
                          Nothing matches &ldquo;{tagSearch}&rdquo;. Check the tag number, or search the customer&apos;s name instead.
                        </div>
                      ) : (
                        matching.map(o => (
                          <div key={o.id} className="bg-gray-50 border border-gray-200 p-5 rounded-2xl flex flex-col lg:flex-row justify-between gap-4">
                            
                            {/* Order Details Left Column */}
                            <div className="flex-1 flex flex-col gap-2">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-mono font-bold text-blue-700">{o.id}</span>
                                <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${o.speed === 'Urgent' ? 'bg-red-500/20 text-red-700' : o.speed === 'Express' ? 'bg-amber-500/20 text-amber-700' : 'bg-gray-200 text-gray-700'}`}>
                                  {o.speed === 'Urgent' ? 'URGENT · same day'
                                    : o.speed === 'Express' ? 'EXPRESS · next day'
                                    : 'Standard · 2–3 days'}
                                </span>
                                {/* Called out in amber when nobody recorded a count,
                                    because an uncounted order is the one that quietly
                                    goes back a bag short. The number itself sits on the
                                    stepper below rather than being repeated here. */}
                                {!o.bagCount && !['Delivered', 'Cancelled'].includes(o.status) && (
                                  <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-800">
                                    Bags not counted
                                  </span>
                                )}
                              </div>
                              {/* Countable from here as well as the rider view: one person
                                  does both jobs, and a count that could only be set on the
                                  rider screen would mean switching PIN mid-shift just to
                                  correct a miscount. Finished orders keep the record but
                                  lose the controls. */}
                              {(!['Delivered', 'Cancelled'].includes(o.status) || o.bagCount) ? (() => {
                                const bags = bagDraft[o.id] ?? (o.bagCount || 0);
                                const saved = o.bagCount || 0;
                                const step = (by: number) => setBagDraft(d => ({ ...d, [o.id]: Math.max(0, Math.min(50, bags + by)) }));
                                const locked = ['Delivered', 'Cancelled'].includes(o.status);
                                return (
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                                    <span className="text-[11px] font-bold text-gray-500 uppercase">Bags</span>
                                    {locked ? (
                                      <span className="text-sm font-extrabold text-gray-900 tabular-nums">{saved}</span>
                                    ) : (
                                      <>
                                        <button
                                          onClick={() => step(-1)}
                                          disabled={bags === 0}
                                          aria-label="One bag fewer"
                                          className="size-6 rounded bg-white border border-gray-300 text-gray-900 font-bold leading-none disabled:opacity-30"
                                        >−</button>
                                        <span className="w-5 text-center text-sm font-extrabold text-gray-900 tabular-nums">{bags}</span>
                                        <button
                                          onClick={() => step(1)}
                                          aria-label="One bag more"
                                          className="size-6 rounded bg-white border border-gray-300 text-gray-900 font-bold leading-none"
                                        >+</button>
                                        <button
                                          onClick={() => setBagCount(o.id, bags)}
                                          disabled={bags === saved}
                                          className="bg-gray-900 hover:bg-gray-700 disabled:opacity-25 disabled:pointer-events-none text-white px-2 h-6 rounded text-[11px] font-bold"
                                        >
                                          {saved === 0 ? 'Save' : 'Update'}
                                        </button>
                                      </>
                                    )}
                                    {bags > 0 && bagTags(o.id, bags).map(tag => (
                                      <span key={tag} className="bg-white border border-gray-300 text-gray-900 font-mono font-bold text-[11px] px-1.5 py-0.5 rounded">
                                        {tag}
                                      </span>
                                    ))}
                                  </div>
                                );
                              })() : null}
                              <div className="text-xs text-gray-900">
                                <strong>Customer:</strong> {o.customerName} ({o.customerPhone})
                              </div>
                              <div className="text-xs text-gray-500 leading-relaxed">
                                <strong>Apartment:</strong> {o.apartmentNo}
                              </div>
                              <div className="text-xs text-gray-500 leading-relaxed">
                                <strong>Address:</strong> {o.address}
                              </div>
                              
                              {/* Items list */}
                              <div className="text-[12px] text-gray-500 bg-white p-2.5 rounded-xl border border-gray-200 mt-1 max-w-sm">
                                <div className="font-bold text-gray-900 border-b border-gray-200 pb-1 mb-1">Basket Details:</div>
                                {o.items.map(item => (
                                  <div key={item.name} className="flex justify-between">
                                    <span>{item.name} (x{item.qty})</span>
                                    <span>₹{item.price * item.qty}</span>
                                  </div>
                                ))}
                                {o.specialInstructions && (
                                  <div className="text-[11px] text-amber-700 italic mt-2">
                                    *Instructions: {o.specialInstructions}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Status Control Right Column */}
                            <div className="flex flex-col gap-3 lg:items-end justify-between">
                              <div className="lg:text-right">
                                <div className="text-sm font-extrabold text-gray-900">Total Value: ₹{o.total}</div>
                                <div className="flex items-center gap-1.5 lg:justify-end mt-1 text-[12px]">
                                  <span>Payment:</span>
                                  <span className={`font-bold ${o.paymentStatus === 'Paid' ? 'text-emerald-700' : 'text-amber-700'}`}>
                                    {o.paymentStatus} ({o.paymentMethod})
                                  </span>
                                  {o.paymentStatus === 'Pending' && (
                                    <button 
                                      onClick={() => markOrderPaid(o.id)}
                                      className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-1.5 py-0.5 rounded text-[11px]"
                                    >
                                      Mark Paid
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Status Advancement Buttons */}
                              <div className="flex flex-wrap gap-1.5">
                                {o.status === 'Placed' && (
                                  <button 
                                    onClick={() => updateOrderStatus(o.id, 'Picked Up')}
                                    className="bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1.5 rounded-lg text-[12px] font-bold"
                                  >
                                    Accept & Pick Up
                                  </button>
                                )}
                                {o.status === 'Picked Up' && (
                                  <button 
                                    onClick={() => updateOrderStatus(o.id, 'Ironing')}
                                    className="bg-amber-600 hover:bg-amber-700 text-white px-2.5 py-1.5 rounded-lg text-[12px] font-bold"
                                  >
                                    Start Ironing
                                  </button>
                                )}
                                {o.status === 'Ironing' && (
                                  <button 
                                    onClick={() => updateOrderStatus(o.id, 'Ready')}
                                    className="bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1.5 rounded-lg text-[12px] font-bold"
                                  >
                                    Mark as Ready
                                  </button>
                                )}
                                {o.status === 'Ready' && (
                                  <button 
                                    onClick={() => updateOrderStatus(o.id, 'Delivered')}
                                    className="bg-emerald-700 hover:bg-emerald-800 text-white px-2.5 py-1.5 rounded-lg text-[12px] font-bold"
                                  >
                                    Mark as Delivered
                                  </button>
                                )}
                                
                                {whatsappLink(o) && (
                                  <a
                                    href={whatsappLink(o)!}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="bg-[#25D366] hover:brightness-95 text-white px-2 py-1.5 rounded-lg text-[12px] font-bold flex items-center gap-1"
                                  >
                                    <MessageCircle className="size-3" /> WhatsApp
                                  </a>
                                )}

                                <button
                                  onClick={() => setSelectedInvoice(o)}
                                  className="bg-gray-200 hover:bg-gray-300 text-gray-900 px-2 py-1.5 rounded-lg text-[12px] font-bold flex items-center gap-1"
                                >
                                  <Eye className="size-3" /> Invoice
                                </button>
                                
                                <button 
                                  onClick={() => deleteOrder(o.id)}
                                  className="bg-red-500/10 hover:bg-red-500/20 text-red-700 px-2 py-1.5 rounded-lg text-[12px] font-bold"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>

                          </div>
                        ))
                      )}

                      {/* Only when the shop has more history than is loaded. The count comes
                          from the server, so it is the real remainder, not a guess. */}
                      {orderStats && orders.length < orderStats.total && (
                        <button
                          onClick={loadOlderOrders}
                          disabled={loadingOlderOrders}
                          className="bg-gray-50 hover:bg-gray-100 disabled:opacity-50 border border-gray-200 text-gray-900 py-2.5 rounded-xl text-xs font-bold"
                        >
                          {loadingOlderOrders
                            ? 'Loading…'
                            : `Show older orders (${orderStats.total - orders.length} more)`}
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })()}

                {/* OFFERS TAB */}
                {adminActiveTab === 'offers' && (
                  <div className="flex flex-col gap-4 text-left animate-fade-in">
                    <h3 className="text-sm font-bold text-gray-900">Offers</h3>

                    {/* Promo codes. The engine to apply one has always been in the pricing
                        code; there was simply no way to make one, so the shop had a
                        discount system and no discounts. Creating, changing, switching off
                        and deleting all save the same list, so there is one path to get
                        right rather than four. */}
                    <div className="border border-gray-200 rounded-xl overflow-hidden">
                      <div className="bg-gray-50 px-4 py-3 border-b border-gray-200 flex items-center justify-between gap-3">
                        <div>
                          <h4 className="font-bold text-sm text-gray-900">Promo codes</h4>
                          <p className="text-[11px] text-gray-500 mt-0.5">Customers type these at checkout. The biggest discount they qualify for is the one applied.</p>
                        </div>
                        <button
                          onClick={() => setEditingCoupons([...editingCoupons, { code: '', type: 'percent', value: 10, minOrder: 0, enabled: true, note: '' }])}
                          className="shrink-0 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold px-3 py-2 rounded-lg"
                        >
                          + New offer
                        </button>
                      </div>

                      <div className="p-4 flex flex-col gap-3">
                        {editingCoupons.length === 0 ? (
                          <p className="text-xs text-gray-500 py-2">No offers yet. Tap <strong>New offer</strong> to make one.</p>
                        ) : editingCoupons.map((c, idx) => {
                          const set = (patch: Partial<typeof c>) => {
                            const next = [...editingCoupons];
                            next[idx] = { ...next[idx], ...patch };
                            setEditingCoupons(next);
                          };
                          return (
                            <div key={idx} className={`border rounded-xl p-3 flex flex-col gap-2.5 ${c.enabled ? 'bg-white border-gray-200' : 'bg-gray-50 border-gray-200 opacity-70'}`}>
                              <div className="flex items-center gap-2 flex-wrap">
                                <input
                                  value={c.code}
                                  onChange={e => set({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                                  placeholder="CODE"
                                  className="w-32 font-mono font-bold tracking-wider px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500"
                                />
                                <select
                                  value={c.type}
                                  onChange={e => set({ type: e.target.value as 'percent' | 'flat' })}
                                  className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500"
                                >
                                  <option value="percent">% off</option>
                                  <option value="flat">₹ off</option>
                                </select>
                                <input
                                  type="number"
                                  value={c.value}
                                  onChange={e => set({ value: Number(e.target.value) || 0 })}
                                  className="w-20 px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500"
                                />
                                <label className="flex items-center gap-1.5 text-[11px] font-bold text-gray-700 cursor-pointer">
                                  <input type="checkbox" checked={c.enabled} onChange={e => set({ enabled: e.target.checked })} className="size-3.5 accent-blue-600" />
                                  {c.enabled ? 'On' : 'Off'}
                                </label>
                                <button
                                  onClick={() => customConfirm(`Delete ${c.code || 'this offer'}? Anyone typing it at checkout gets nothing.`, () => setEditingCoupons(editingCoupons.filter((_, i) => i !== idx)))}
                                  className="ml-auto text-[11px] font-bold text-red-700 bg-red-50 hover:bg-red-100 px-2.5 py-1.5 rounded-lg"
                                >
                                  Delete
                                </button>
                              </div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <label className="text-[11px] text-gray-500">Only on orders over ₹</label>
                                <input
                                  type="number"
                                  value={c.minOrder}
                                  onChange={e => set({ minOrder: Number(e.target.value) || 0 })}
                                  className="w-20 px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500"
                                />
                                <input
                                  value={c.note}
                                  onChange={e => set({ note: e.target.value })}
                                  placeholder="Note to yourself — what this is for"
                                  className="flex-1 min-w-[140px] px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500"
                                />
                              </div>
                              <p className="text-[11px] text-gray-500">
                                A ₹100 order with this code pays{' '}
                                <strong className="text-gray-900">
                                  ₹{Math.max(0, 100 - (100 >= (c.minOrder || 0) ? (c.type === 'flat' ? Number(c.value) || 0 : 100 * ((Number(c.value) || 0) / 100)) : 0)).toFixed(0)}
                                </strong>
                                {100 < (c.minOrder || 0) && ' — below the minimum, so nothing comes off'}
                              </p>
                            </div>
                          );
                        })}

                        <button onClick={saveCoupons} className="self-start bg-blue-600 hover:bg-blue-700 text-white py-2.5 px-6 rounded-xl text-xs font-bold shadow-md mt-1">
                          Save offers
                        </button>
                      </div>
                    </div>

                    <h3 className="text-sm font-bold text-gray-900 mt-2">Home screen banners</h3>
                    <div className="bg-amber-50 border border-amber-100 p-4 rounded-xl text-xs text-amber-800 font-medium">
                      Manage the main Festive Banner (e.g. Diwali) and the 4 Quick Book image banners below it.
                    </div>

                    <h4 className="font-bold text-sm text-gray-900 border-b border-gray-200 pb-2 mt-2">1. Main Festive Banner</h4>
                    <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl flex flex-col gap-3">
                      <div className="flex items-center gap-2">
                        <input type="checkbox" checked={editingFestive.enabled} onChange={e => setEditingFestive({...editingFestive, enabled: e.target.checked})} id="enableFestive" className="size-4 accent-blue-500" />
                        <label htmlFor="enableFestive" className="text-xs font-bold text-gray-900 cursor-pointer">Enable Main Banner</label>
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-bold text-gray-500 uppercase">Banner Title</label>
                        <input type="text" value={editingFestive.title} onChange={e => setEditingFestive({...editingFestive, title: e.target.value})} className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-bold text-gray-500 uppercase">Subtitle</label>
                        <input type="text" value={editingFestive.subtitle} onChange={e => setEditingFestive({...editingFestive, subtitle: e.target.value})} className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-bold text-gray-500 uppercase">Image URL (Wide Format)</label>
                        <input type="text" value={editingFestive.img} onChange={e => setEditingFestive({...editingFestive, img: e.target.value})} className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500" />
                      </div>
                    </div>

                    <h4 className="font-bold text-sm text-gray-900 border-b border-gray-200 pb-2 mt-4">2. Quick Book Category Images</h4>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {editingOffers.map((offer, idx) => (
                        <div key={idx} className="bg-gray-50 border border-gray-200 p-4 rounded-xl flex flex-col gap-3">
                          <h4 className="font-bold text-xs text-gray-900">Banner #{idx + 1}</h4>
                          
                          <div className="flex flex-col gap-1">
                            <label className="text-[12px] font-bold text-gray-500 uppercase">Banner Name</label>
                            <input type="text" value={offer.name} onChange={e => { const newO = [...editingOffers]; newO[idx].name = e.target.value; setEditingOffers(newO); }} className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500" />
                          </div>
                          
                          <div className="flex flex-col gap-1">
                            <label className="text-[12px] font-bold text-gray-500 uppercase">Image URL (Unsplash or direct link)</label>
                            <input type="text" value={offer.img} onChange={e => { const newO = [...editingOffers]; newO[idx].img = e.target.value; setEditingOffers(newO); }} className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500" />
                          </div>
                          
                          <div className="flex flex-col gap-1">
                            <label className="text-[12px] font-bold text-gray-500 uppercase">Target Category Filter</label>
                            <input type="text" value={offer.cat} onChange={e => { const newO = [...editingOffers]; newO[idx].cat = e.target.value; setEditingOffers(newO); }} className="px-2 py-1.5 border border-gray-300 rounded text-xs outline-none focus:border-blue-500" />
                          </div>
                        </div>
                      ))}
                    </div>
                    
                    <div className="flex justify-end mt-2">
                      <button
                        onClick={async () => {
                          try {
                            const [offersRes, festiveRes] = await Promise.all([
                              fetch(`${API_URL}/settings/flash-offers`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(editingOffers) }),
                              fetch(`${API_URL}/settings/festive-offer`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(editingFestive) })
                            ]);
                            if (!offersRes.ok || !festiveRes.ok) throw new Error('Server rejected the update');
                            setFlashOffers(editingOffers);
                            setFestiveOffer(editingFestive);
                            triggerNotification('✅ Offers updated and saved to DB!');
                          } catch (err: any) {
                            customAlert('Failed to save: ' + err.message);
                          }
                        }}
                        className="bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 rounded-xl text-xs font-bold transition-colors shadow-md"
                      >
                        Save Banners to Database
                      </button>
                    </div>
                  </div>
                )}
                
                {/* PRICING RATES PANEL */}
                {adminActiveTab === 'prices' && (
                  <div className="flex flex-col gap-4 text-left">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold text-gray-900">Garment Price Rates Manager</h3>
                        <p className="text-xs text-gray-500 mt-1">Configure pricing categories. Edits immediately apply to the customer booking forms.</p>
                      </div>
                      <button
                        onClick={reseedPriceCatalog}
                        className="shrink-0 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 px-3 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1"
                        title="Replace the whole catalog with the current default item list"
                      >
                        <RefreshCw className="size-3" /> Resync Catalog
                      </button>
                    </div>

                    <div className="bg-gray-50 border border-gray-200 p-5 rounded-2xl flex flex-col gap-4">
                      <div className="flex flex-col gap-5 max-h-[400px] overflow-y-auto pr-2">
                        {['Ironing', 'Laundry', 'Dry Cleaning'].map(service => {
                          const items = priceList.filter(item => item.serviceType === service || (service === 'Dry Cleaning' && item.serviceType === 'Dry Cleaning'));
                          if (items.length === 0) return null;
                          return (
                            <div key={service} className="flex flex-col gap-2">
                              <h4 className="text-xs font-extrabold text-blue-700 uppercase tracking-wide border-b border-gray-200 pb-1">{service}</h4>
                              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                                {items.map(item => {
                                  const key = `${item.serviceType}-${item.name}`;
                                  return (
                                    <div key={key} className="flex flex-col gap-1 bg-white p-2.5 rounded-xl border border-gray-200">
                                      <label className="text-[11px] font-bold text-gray-500 flex items-center justify-between">
                                        <span>{item.name}</span>
                                        <span className="text-[11px] bg-gray-100 text-gray-600 px-1 rounded-sm">{item.category}</span>
                                      </label>
                                      <input 
                                        type="number"
                                        value={editingPrices[key] !== undefined ? editingPrices[key] : item.price}
                                        onChange={e => setEditingPrices(prev => ({ ...prev, [key]: parseFloat(e.target.value) || 0 }))}
                                        className="bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs text-gray-900 outline-none focus:border-blue-500"
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <button 
                        onClick={saveAdminPrices}
                        className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md mt-2"
                      >
                        Save Updated Rates
                      </button>
                    </div>
                  </div>
                )}

                {/* CUSTOMERS LIST PANEL */}
                {adminActiveTab === 'customers' && (
                  <div className="flex flex-col gap-4 text-left">
                    <h3 className="text-sm font-bold text-gray-900">Registered Customer Profiles</h3>
                    
                    <div className="grid gap-3">
                      {customers.map(c => (
                        <div key={c.phone} className="bg-gray-50 border border-gray-200 p-4 rounded-2xl flex flex-col gap-1">
                          <div className="flex justify-between items-center">
                            <h4 className="text-xs font-bold text-gray-900">{c.name}</h4>
                            <span className="text-[11px] bg-white text-gray-500 px-2 py-0.5 rounded font-bold">Active Customer</span>
                          </div>
                          <div className="text-[12px] text-gray-500 mt-1 flex flex-col gap-0.5 border-t border-gray-200/80 pt-2">
                            <span>📞 Phone: +91 {c.phone}</span>
                            {c.email && <span>📧 Email: {c.email}</span>}
                            <span>🏢 Apartment: {c.apartmentNo}</span>
                            <span>📍 Address: {c.address}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* SETTINGS PANEL */}
                {adminActiveTab === 'settings' && (
                  <div className="flex flex-col gap-4 text-left">
                    <h3 className="text-sm font-bold text-gray-900">Payment & UPI Settings</h3>
                    
                    <div className="bg-gray-50 border border-gray-200 p-5 rounded-2xl flex flex-col gap-4">
                      <p className="text-xs text-gray-500 leading-relaxed">
                        Update your direct UPI details (GPay/PhonePe). These details and a QR code will be dynamically generated for your customers during checkout.
                      </p>
                      
                      <div className="flex flex-col gap-3 max-w-sm">
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Merchant Phone Number</label>
                          <input 
                            type="text"
                            value={upiDetails.phone}
                            onChange={e => setUpiDetails({ ...upiDetails, phone: e.target.value })}
                            placeholder="e.g. 9791019505"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Merchant UPI ID</label>
                          <input 
                            type="text"
                            value={upiDetails.id}
                            onChange={e => setUpiDetails({ ...upiDetails, id: e.target.value })}
                            placeholder="e.g. 9791019505@ybl"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Account holder name</label>
                          <input
                            type="text"
                            value={upiDetails.payeeName || ''}
                            onChange={e => setUpiDetails({ ...upiDetails, payeeName: e.target.value })}
                            placeholder="Exactly as the bank has it"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                          <p className="text-[11px] text-gray-500 leading-snug">
                            Copy this from a payment that worked — the name shown beside &ldquo;To:&rdquo;.
                            Some banks refuse a payment whose payee name disagrees with the one
                            behind the address, and it fails only at the moment of sending.
                          </p>
                          {/* This address is where every customer's money goes. The form
                              cannot know whose account an address belongs to — only a real
                              payment can — so it says so rather than letting a correct-
                              looking ID pass for a correct one. */}
                          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 leading-snug mt-1">
                            <strong>Send ₹1 to this ID before any customer does.</strong> Check the name
                            that comes back is the right person. A valid-looking ID that belongs to
                            nobody fails later, in the customer&apos;s payment app, as
                            &ldquo;something went wrong&rdquo;.
                          </p>
                        </div>
                      </div>

                      <div className="mt-2 flex gap-4 items-start">
                        <div className="bg-white p-2 rounded-lg">
                          <img 
                            src={upiQrSrc(upiDetails.id, 100, upiDetails.payeeName)} 
                            alt="Live QR Preview" 
                            className="w-[100px] h-[100px]"
                          />
                        </div>
                        <div className="text-[12px] text-gray-500 pt-2 flex-1">
                          <strong>Live QR Preview:</strong>
                          <br />This QR code updates instantly. Customers can scan this directly to pay you on PhonePe, GPay, or Paytm.
                        </div>
                      </div>

                      <button
                        onClick={saveUpiSettings}
                        className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md mt-2"
                      >
                        Save Settings
                      </button>
                    </div>

                    {/* Support contact — drives the customer-facing Call/WhatsApp buttons */}
                    <div className="bg-gray-50 border border-gray-200 p-5 rounded-2xl flex flex-col gap-4 mt-4">
                      <div>
                        <h3 className="text-sm font-bold text-gray-900">Customer Support Contact</h3>
                        <p className="text-xs text-gray-500 mt-1">
                          Powers the “Call Us Directly” and “Chat with Us” buttons customers see in the Support tab.
                          Change these to hand support over to someone else — no app update needed.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Support Phone (calls)</label>
                          <input
                            type="tel"
                            inputMode="numeric"
                            maxLength={10}
                            value={(editingSupport ?? supportContact).phone}
                            onChange={e => setEditingSupport({ ...(editingSupport ?? supportContact), phone: e.target.value.replace(/\D/g, '') })}
                            placeholder="10-digit mobile number"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">WhatsApp Number</label>
                          <input
                            type="tel"
                            inputMode="numeric"
                            maxLength={10}
                            value={(editingSupport ?? supportContact).whatsapp}
                            onChange={e => setEditingSupport({ ...(editingSupport ?? supportContact), whatsapp: e.target.value.replace(/\D/g, '') })}
                            placeholder="10-digit mobile number"
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>

                      <div className="text-[12px] text-gray-600 bg-white border border-gray-200 rounded-xl px-3 py-2">
                        Customers will see: <strong className="text-gray-900">+91 {(editingSupport ?? supportContact).phone || '—'}</strong>
                        {' · '}WhatsApp <strong className="text-gray-900">+91 {(editingSupport ?? supportContact).whatsapp || '—'}</strong>
                      </div>

                      <div className="flex gap-2">
                        <button
                          onClick={saveSupportSettings}
                          disabled={!editingSupport}
                          className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md"
                        >
                          Save Support Contact
                        </button>
                        {editingSupport && (
                          <button
                            onClick={() => setEditingSupport(null)}
                            className="bg-gray-200 hover:bg-gray-300 text-gray-900 py-2.5 rounded-xl text-xs font-semibold self-start px-5"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 flex flex-col gap-3 mt-4">
                      <div>
                        <h3 className="text-sm font-bold text-gray-900">First-Order Offer &amp; Delivery</h3>
                        <p className="text-[12px] text-gray-500">
                          The welcome discount applies automatically on a customer's first order — there's no code to type or share.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Welcome Discount (%)</label>
                          <input
                            type="number" min={0} max={100}
                            value={Math.round(editingPricing.welcomePercent * 100)}
                            onChange={e => setEditingPricing({ ...editingPricing, welcomePercent: (Number(e.target.value) || 0) / 100 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Minimum Order for Offer (₹)</label>
                          <input
                            type="number" min={0}
                            value={editingPricing.welcomeMinOrder}
                            onChange={e => setEditingPricing({ ...editingPricing, welcomeMinOrder: Number(e.target.value) || 0 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Free Delivery Above (₹)</label>
                          <input
                            type="number" min={0}
                            value={editingPricing.freeDeliveryAbove}
                            onChange={e => setEditingPricing({ ...editingPricing, freeDeliveryAbove: Number(e.target.value) || 0 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Delivery Fee Below That (₹)</label>
                          <input
                            type="number" min={0}
                            value={editingPricing.deliveryFee}
                            onChange={e => setEditingPricing({ ...editingPricing, deliveryFee: Number(e.target.value) || 0 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Express Markup (%)</label>
                          <input
                            type="number" min={0}
                            value={Math.round(editingPricing.expressMarkup * 100)}
                            onChange={e => setEditingPricing({ ...editingPricing, expressMarkup: (Number(e.target.value) || 0) / 100 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">GST (%)</label>
                          <input
                            type="number" min={0} max={50}
                            value={editingPricing.gstPercent}
                            onChange={e => setEditingPricing({ ...editingPricing, gstPercent: Number(e.target.value) || 0 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                          <p className="text-[11px] text-gray-500">
                            Leave at 0 until you have a GSTIN. At 0 the tax line is hidden and prices are tax-inclusive.
                          </p>
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-semibold text-gray-500">Urgent Markup (%)</label>
                          <input
                            type="number" min={0}
                            value={Math.round(editingPricing.urgentMarkup * 100)}
                            onChange={e => setEditingPricing({ ...editingPricing, urgentMarkup: (Number(e.target.value) || 0) / 100 })}
                            className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>

                      <label className="flex items-start gap-2.5 text-[12px] text-gray-600 bg-white border border-gray-200 rounded-xl px-3 py-2.5 leading-snug">
                        <input
                          type="checkbox"
                          checked={editingPricing.primeEnabled}
                          onChange={e => setEditingPricing({ ...editingPricing, primeEnabled: e.target.checked })}
                          className="mt-0.5 size-4 shrink-0 accent-blue-600"
                        />
                        <span>
                          <strong className="text-gray-900">Sell Prime plans</strong> — off for launch. Customers on an existing
                          plan keep their discount either way; this only controls whether anyone new can buy one.
                        </span>
                      </label>

                      <div className="text-[12px] text-gray-600 bg-white border border-gray-200 rounded-xl px-3 py-2">
                        A first order of <strong className="text-gray-900">₹{editingPricing.welcomeMinOrder}</strong> gets
                        {' '}<strong className="text-gray-900">₹{Math.round(editingPricing.welcomeMinOrder * editingPricing.welcomePercent)}</strong> off
                        {' · '}orders under <strong className="text-gray-900">₹{editingPricing.freeDeliveryAbove}</strong> pay
                        {' '}<strong className="text-gray-900">₹{editingPricing.deliveryFee}</strong> pickup &amp; delivery
                      </div>

                      <button
                        onClick={savePricingSettings}
                        className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md"
                      >
                        Save Offer &amp; Delivery
                      </button>
                    </div>

                    <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 flex flex-col gap-3 mt-4">
                      <div>
                        <h3 className="text-sm font-bold text-gray-900">Collection Runs</h3>
                        <p className="text-[12px] text-gray-500">
                          Orders grouped by pickup day and address. A trip costs the same whether it collects
                          from one home or six, so this is where the money actually is — not in the prices.
                        </p>
                      </div>

                      {!densityReport ? (
                        <button
                          onClick={loadDensity}
                          className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md"
                        >
                          Show Last 30 Days
                        </button>
                      ) : densityReport.rows.length === 0 ? (
                        <p className="text-[12px] text-gray-600 bg-white border border-gray-200 rounded-xl px-3 py-2">
                          No orders in the last 30 days yet.
                        </p>
                      ) : (
                        <>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {([
                              ['Runs', densityReport.summary.trips],
                              ['Losing money', densityReport.summary.losingTrips],
                              ['Avg orders/run', densityReport.summary.avgOrdersPerTrip],
                              ['Profit', '₹' + densityReport.summary.totalProfit]
                            ] as [string, any][]).map(([label, value]) => (
                              <div key={label} className="bg-white border border-gray-200 rounded-xl px-3 py-2">
                                <p className="text-[10px] uppercase tracking-wide text-gray-500 font-bold">{label}</p>
                                <p className={`text-base font-bold ${label === 'Losing money' && value > 0 ? 'text-red-700' : 'text-gray-900'}`}>{value}</p>
                              </div>
                            ))}
                          </div>

                          <div className="overflow-x-auto">
                            <table className="w-full text-[12px] min-w-[440px]">
                              <thead>
                                <tr className="text-gray-500 text-left">
                                  <th className="font-semibold pb-1.5 pr-2">Day / area</th>
                                  <th className="font-semibold pb-1.5 pr-2 text-right">Pickups</th>
                                  <th className="font-semibold pb-1.5 pr-2 text-right">Garments</th>
                                  <th className="font-semibold pb-1.5 pr-2 text-right">Revenue</th>
                                  <th className="font-semibold pb-1.5 text-right">Profit</th>
                                </tr>
                              </thead>
                              <tbody>
                                {densityReport.rows.slice(0, 12).map((r: any, i: number) => (
                                  <tr key={i} className="border-t border-gray-200">
                                    <td className="py-1.5 pr-2 text-gray-900">
                                      {r.pickupDate}
                                      <span className="block text-[11px] text-gray-500 truncate max-w-[150px]">{r.area}</span>
                                    </td>
                                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-900">{r.orders}</td>
                                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-500">{r.garments}</td>
                                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-500">₹{r.revenue}</td>
                                    <td className={`py-1.5 text-right tabular-nums font-bold ${r.losing ? 'text-red-700' : 'text-emerald-700'}`}>
                                      ₹{r.profit}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <p className="text-[11px] text-gray-500">
                            Worst runs first. Assumes ₹{densityReport.assumptions.deliveryCostPerTrip} a trip and
                            ₹{densityReport.assumptions.processingPerGarment} a garment — change those in Margin Check below.
                            A run in red cost more than it earned; the fix is another pickup on the same journey, not a higher price.
                          </p>
                        </>
                      )}
                    </div>

                    <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 flex flex-col gap-3 mt-4">
                      <div>
                        <h3 className="text-sm font-bold text-gray-900">Margin Check</h3>
                        <p className="text-[12px] text-gray-500">
                          What each garment costs you to service, against what you charge. The trip is usually
                          the biggest cost — a bigger average basket lifts margin more than any price rise.
                        </p>
                      </div>

                      {!marginReport ? (
                        <button
                          onClick={loadMargins}
                          className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md"
                        >
                          Run Margin Check
                        </button>
                      ) : (
                        <>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {([
                              ['Processing cost / garment (₹)', 'processingPerGarment'],
                              ['Delivery cost / trip (₹)', 'deliveryCostPerTrip'],
                              ['Average basket (garments)', 'avgBasketSize'],
                              ['Target margin (%)', 'targetMarginPct']
                            ] as const).map(([label, key]) => (
                              <div key={key} className="flex flex-col gap-1">
                                <label className="text-[12px] font-semibold text-gray-500">{label}</label>
                                <input
                                  type="number" min={0}
                                  value={editingCosts ? (editingCosts as any)[key] : 0}
                                  onChange={e => setEditingCosts(prev => prev && ({ ...prev, [key]: Number(e.target.value) || 0 }))}
                                  className="bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500"
                                />
                              </div>
                            ))}
                          </div>

                          <div className="text-[12px] text-gray-600 bg-white border border-gray-200 rounded-xl px-3 py-2">
                            Delivery adds <strong className="text-gray-900">₹{marginReport.model.deliveryPerGarment}</strong> per garment at this basket size
                            {' · '}
                            {marginReport.summary.belowTarget === 0
                              ? <strong className="text-emerald-700">every item hits your target</strong>
                              : <strong className="text-red-700">{marginReport.summary.belowTarget} of {marginReport.summary.total} items are below target</strong>}
                          </div>

                          <button
                            onClick={saveCostSettings}
                            className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl text-xs font-semibold self-start px-6 shadow-md"
                          >
                            Recalculate
                          </button>

                          <div className="overflow-x-auto">
                            <table className="w-full text-[12px] min-w-[420px]">
                              <thead>
                                <tr className="text-gray-500 text-left">
                                  <th className="font-semibold pb-1.5 pr-2">Item</th>
                                  <th className="font-semibold pb-1.5 pr-2 text-right">Price</th>
                                  <th className="font-semibold pb-1.5 pr-2 text-right">Cost</th>
                                  <th className="font-semibold pb-1.5 pr-2 text-right">Margin</th>
                                  <th className="font-semibold pb-1.5 text-right">For target</th>
                                </tr>
                              </thead>
                              <tbody>
                                {marginReport.items.slice(0, 12).map((it: any) => (
                                  <tr key={it.category + it.name} className="border-t border-gray-200">
                                    <td className="py-1.5 pr-2 text-gray-900">{it.name}</td>
                                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-900">₹{it.price}</td>
                                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-500">₹{it.cost}</td>
                                    <td className={`py-1.5 pr-2 text-right tabular-nums font-bold ${it.belowTarget ? 'text-red-700' : 'text-emerald-700'}`}>
                                      {it.marginPct}%
                                    </td>
                                    <td className="py-1.5 text-right tabular-nums text-blue-700">₹{it.suggested}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <p className="text-[11px] text-gray-500">
                            Lowest margins first. These costs are estimates until you replace them with your real figures.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                )}


              </div>
            </div>
          </div>
        )}

      </main>

      {/* Invoice Viewer Modal */}
      {selectedInvoice && (
        <div className="fixed inset-0 bg-white/80 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white text-slate-900 rounded-3xl p-6 shadow-2xl flex flex-col gap-4 text-left">
            
            {/* Invoice Header */}
            <div className="flex justify-between items-start border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-xl font-semibold tracking-tight text-slate-900">PressGo Invoice</h3>
                <span className="text-[12px] text-gray-500 font-mono">No. {selectedInvoice.invoiceNo || `IK${selectedInvoice.id.split('-')[0].toUpperCase()}`}</span>
              </div>
              <button 
                onClick={() => setSelectedInvoice(null)}
                className="text-xs bg-slate-100 hover:bg-slate-200 text-slate-600 px-3 py-1.5 rounded-lg font-bold"
              >
                Close
              </button>
            </div>

            {/* Customer Details */}
            <div className="text-xs border-b border-slate-100 pb-3">
              <div className="font-bold text-slate-800">Bill To:</div>
              <div className="mt-1 text-slate-600">{selectedInvoice.customerName}</div>
              <div className="text-slate-600">{selectedInvoice.customerPhone}</div>
              <div className="text-[12px] text-gray-500 mt-1 font-semibold">{selectedInvoice.apartmentNo}</div>
              <div className="text-[12px] text-gray-500 truncate">{selectedInvoice.address}</div>
            </div>

            {/* Date Details */}
            <div className="grid grid-cols-2 gap-4 text-[12px] border-b border-slate-100 pb-3">
              <div>
                <span className="text-gray-500 block font-semibold">Date of Service:</span>
                <span className="text-slate-800 font-bold">{selectedInvoice.createdAt}</span>
              </div>
              <div>
                <span className="text-gray-500 block font-semibold">Pickup Slot:</span>
                <span className="text-slate-800 font-bold">{selectedInvoice.pickupDate} ({selectedInvoice.pickupTime})</span>
              </div>
            </div>

            {/* Itemized Table */}
            <div className="flex-1 flex flex-col gap-2 max-h-[160px] overflow-y-auto">
              <div className="grid grid-cols-12 text-[12px] font-bold uppercase text-gray-500 pb-1 border-b border-slate-100">
                <span className="col-span-6">Garment</span>
                <span className="col-span-2 text-center">Qty</span>
                <span className="col-span-2 text-right">Price</span>
                <span className="col-span-2 text-right">Total</span>
              </div>
              {selectedInvoice.items.map(item => (
                <div key={item.name} className="grid grid-cols-12 text-xs text-slate-600 py-0.5">
                  <span className="col-span-6 font-semibold">{item.name}</span>
                  <span className="col-span-2 text-center font-mono">{item.qty}</span>
                  <span className="col-span-2 text-right font-mono">₹{item.price}</span>
                  <span className="col-span-2 text-right font-mono font-bold text-slate-900">₹{item.price * item.qty}</span>
                </div>
              ))}
            </div>

            {/* Grand Totals */}
            <div className="border-t border-slate-200 pt-3 flex flex-col gap-1 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-mono">₹{selectedInvoice.subtotal}</span>
              </div>
              <div className="flex justify-between">
                <span>Delivery speed ({selectedInvoice.speed})</span>
                <span className="font-mono">₹{selectedInvoice.markup}</span>
              </div>
              {/* Historic orders keep whatever tax was charged at the time, so this reads
                  the order's own figure rather than today's rate. Hidden when there was none. */}
              {Number(selectedInvoice.tax) > 0 && (
                <div className="flex justify-between">
                  <span>GST</span>
                  <span className="font-mono">₹{selectedInvoice.tax}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-200 pt-2 font-black text-sm text-slate-900">
                <span>Grand Total</span>
                <span className="font-mono">₹{selectedInvoice.total}</span>
              </div>
              <div className="flex justify-between text-[12px] mt-1">
                <span>Payment Mode:</span>
                <span className="font-bold text-slate-800">{selectedInvoice.paymentMethod} ({selectedInvoice.paymentStatus})</span>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Cancel Order Modal */}
      {showCancelModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-gray-200 p-6 rounded-[24px] max-w-sm w-full shadow-2xl animate-in fade-in zoom-in duration-200">
            <h2 className="text-xl font-bold text-gray-900 mb-2">Cancel Order</h2>
            <p className="text-xs text-gray-500 mb-4">Are you sure you want to cancel this order? This action cannot be undone.</p>
            
            <div className="flex flex-col gap-1.5 mb-5 text-left">
              <label className="text-[12px] font-bold text-gray-500 uppercase">Reason for cancellation</label>
              <textarea 
                value={cancelReasonInput}
                onChange={e => setCancelReasonInput(e.target.value)}
                placeholder="e.g. Changed my mind, not at home..."
                rows={3}
                className="bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 outline-none focus:border-blue-500 resize-none"
              />
            </div>
            
            <div className="grid grid-cols-2 gap-3">
              <button 
                onClick={() => { setShowCancelModal(false); setCancelReasonInput(''); }}
                className="bg-gray-200 hover:bg-gray-300 text-gray-900 py-2.5 rounded-xl font-bold text-xs"
              >
                Keep Order
              </button>
              <button 
                onClick={handleCancelOrder}
                className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl font-bold text-xs"
              >
                Confirm Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule Order Modal */}
      {showRescheduleModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-gray-200 p-6 rounded-[24px] max-w-sm w-full shadow-2xl animate-in fade-in zoom-in duration-200 text-left">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Reschedule Order</h2>
            
            <div className="flex flex-col gap-2 mb-4">
              <label className="text-[11px] font-bold text-gray-900 tracking-wide">Select New Date</label>
              <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide -mx-2 px-2 snap-x">
                {availableDates.map(d => (
                  <button
                    key={d.value}
                    onClick={() => setRescheduleDate(d.value)}
                    className={`min-w-[50px] flex flex-col items-center justify-center py-2 rounded-2xl border snap-center transition-all ${
                      rescheduleDate === d.value
                      ? 'bg-gradient-to-br from-blue-500 to-blue-600 border-blue-500 shadow-[0_4px_12px_rgba(225,29,72,0.3)]' 
                      : 'bg-gray-50 border-gray-200 text-gray-500 hover:bg-gray-200 hover:text-gray-900'
                    }`}
                  >
                    <span className={`text-[12px] font-medium ${rescheduleDate === d.value ? 'text-blue-100' : ''}`}>{d.label}</span>
                    <span className={`text-lg font-bold mt-0.5 ${rescheduleDate === d.value ? 'text-gray-900' : ''}`}>{d.dateNum}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2 mb-6">
              <label className="text-[11px] font-bold text-gray-900 tracking-wide">Select New Time Slot</label>
              <div className="grid grid-cols-2 gap-2">
                {['09:00 - 12:00', '12:00 - 15:00', '15:00 - 18:00', '18:00 - 21:00'].map(slot => (
                  <button
                    key={slot}
                    onClick={() => setRescheduleTime(slot)}
                    className={`flex items-center justify-center py-2.5 rounded-xl border text-[12px] font-medium transition-all ${
                      rescheduleTime === slot
                      ? 'bg-blue-500/20 border-blue-500 text-blue-700'
                      : 'bg-gray-50 border-gray-200 text-gray-500'
                    }`}
                  >
                    {slot}
                  </button>
                ))}
              </div>
            </div>
            
            <div className="grid grid-cols-2 gap-3">
              <button 
                onClick={() => setShowRescheduleModal(false)}
                className="bg-gray-200 hover:bg-gray-300 text-gray-900 py-2.5 rounded-xl font-bold text-xs"
              >
                Cancel
              </button>
              <button 
                onClick={handleRescheduleOrder}
                className="bg-emerald-700 hover:bg-emerald-800 text-white py-2.5 rounded-xl font-bold text-xs"
              >
                Update Slot
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="border-t border-gray-200 bg-white px-6 py-4 text-center text-xs text-gray-500">
        <p>© 2026 PressGo. <a href="/terms.html" target="_blank" rel="noreferrer" className="underline hover:text-blue-700">Terms</a> · <a href="/privacy.html" target="_blank" rel="noreferrer" className="underline hover:text-blue-700">Privacy</a> · <a href="/refunds.html" target="_blank" rel="noreferrer" className="underline hover:text-blue-700">Refunds</a> · <a href="/contact.html" target="_blank" rel="noreferrer" className="underline hover:text-blue-700">Contact</a></p>
      </footer>

    </div>
  );
}
