import { lang } from './copy.ts';

/** A stamp says who wrote the letter; the postmark over it says that it travelled. */
const W = 54;
const H = 64;
const HOLES = [
  ...Array.from({ length: 10 }, (_, i) => [(i * W) / 9, 0, (i * W) / 9, H]),
  ...Array.from({ length: 10 }, (_, i) => [0, ((i + 1) * H) / 11, W, ((i + 1) * H) / 11]),
].map(([a, b, c, d]) => `<circle cx="${a?.toFixed(1)}" cy="${b?.toFixed(1)}" r="2"/><circle cx="${c?.toFixed(1)}" cy="${d?.toFixed(1)}" r="2"/>`).join('');

/** Coats for cats whose portrait stays at home: ground, fur, muzzle, markings. */
const COATS = [
  ['#f3d9ae', '#d98a3d', '#fbeed9', '#a85f22'],
  ['#cfdcd4', '#fbf7ef', '#fbf7ef', '#8d8479'],
  ['#e6d3cf', '#8a8f98', '#e9eaec', '#5d626b'],
  ['#dfe3c8', '#3f3a38', '#f2ece4', '#2a2624'],
  ['#d5dbe8', '#e9d9c3', '#fdf8f0', '#7a5a45'],
  ['#f0dcc9', '#b9855a', '#f6e6d2', '#6f4527'],
] as const;

/** People have no coat: theirs shows a cup from the café. */
const CUP =
  '<rect x="5" y="5" width="44" height="54" fill="#dce4da"/><path d="M21 24c-3-3 2-5 0-9M29 24c-3-3 2-5 0-9" stroke="#8d8479" stroke-width="1.800" fill="none" stroke-linecap="round"/><path d="M39 32h2.500a4.500 4.500 0 0 1 0 9H38" stroke="#b05f45" stroke-width="2.600" fill="none"/><path d="M12 28h27v9c0 7-5 11-13.500 11S12 44 12 37Z" fill="#b05f45"/><path d="M22 38.500l-1.500-4.500 3.500 2.200h3l3.500-2.200-1.500 4.500a3.500 3.500 0 0 1-7 0Z" fill="#fbeed9"/><path d="M12 51.500h27" stroke="#8f4730" stroke-width="2.200" stroke-linecap="round"/>';

const portraits = new Map<string, string>();
export const hasPortrait = (catId: string) => portraits.has(catId);
export const setPortrait = (catId: string, image: string) => portraits.set(catId, image);

const hash = (text: string) => [...text].reduce((sum, c) => (sum * 31 + (c.codePointAt(0) ?? 0)) >>> 0, 7);
export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What every stamp and postmark refers to. It is on the page once, so that the same letter is always the same markup. */
export const SHARED = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><mask id="perforation"><rect width="${W}" height="${H}" fill="#fff"/><g fill="#000">${HOLES}</g></mask><path id="ring" d="M36 59.500a23.500 23.500 0 1 1 .1 0" fill="none"/></svg>`;

export function stamp(name: string, catId = '', person = false): string {
  const image = portraits.get(catId);
  const [ground, fur, muzzle, marks] = COATS[hash(name) % COATS.length] ?? COATS[0];
  const art = person
    ? CUP
    : image
    ? `<image href="${escape(image)}" x="5" y="5" width="44" height="54" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect x="5" y="5" width="44" height="54" fill="${ground}"/><g transform="translate(0 5)"><path d="M10 25 12 8l11 7h8L42 8l2 17c3 14-6 24-17 24S7 39 10 25Z" fill="${fur}"/><path d="M27 15v7M21 16l1 5M33 16l-1 5" stroke="${marks}" stroke-width="2.4" stroke-linecap="round"/><path d="M17 40c2-6 6-8 10-8s8 2 10 8c-3 5-6 7-10 7s-7-2-10-7Z" fill="${muzzle}"/><circle cx="19" cy="29" r="2.4" fill="#2b2320"/><circle cx="35" cy="29" r="2.4" fill="#2b2320"/><circle cx="19.8" cy="28.200" r=".7" fill="#fff"/><circle cx="35.800" cy="28.200" r=".7" fill="#fff"/><path d="m25 35 2 2 2-2Z" fill="#8c4a35" stroke="#8c4a35" stroke-linejoin="round"/><path d="M27 37.500c0 3-4 3.500-5 1.500M27 37.500c0 3 4 3.500 5 1.500" stroke="#3b2413" stroke-width="1.500" fill="none" stroke-linecap="round"/></g>`;
  return `<svg class="stamp" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(name)}"><g mask="url(#perforation)"><rect width="${W}" height="${H}" fill="#fffdf8"/>${art}</g></svg>`;
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const WAVES = [18, 27, 36, 45, 54].map((y) => `M${69 - Math.abs(36 - y) / 5} ${y}q8-5 15 0t15 0 15 0 15 0`).join('');

export function postmark(home: string, at: number, landing: boolean): string {
  // The ring holds about a dozen Chinese characters, or twice as many letters.
  let room = 24;
  const name = [...home].filter((c) => (room -= (c.codePointAt(0) ?? 0) > 0x2e80 ? 2 : 1) >= 0).join('');
  return `<svg class="postmark${landing ? ' landing' : ''}" viewBox="0 0 132 72" aria-hidden="true"><g fill="none" stroke="currentColor"><circle cx="36" cy="36" r="32" stroke-width="1.600"/><circle cx="36" cy="36" r="20.500" stroke-width="1"/><path stroke-width="1.500" d="${WAVES}"/></g><g fill="currentColor"><text class="ring"><textPath href="#ring" startOffset="50%" text-anchor="middle">${escape(name)}</textPath></text><text class="date" x="36" y="34" text-anchor="middle">${DAY.format(at).toUpperCase()}</text><text class="date" x="36" y="44" text-anchor="middle">${TIME.format(at)}</text></g></svg>`;
}

/** "today 12:31", as short as it can be said. */
export function when(at: number): string {
  const locale = lang === 'en' ? 'en-US' : 'zh-CN';
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(at)) / 86_400_000);
  const day = days < 2 ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day') : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(at);
  return `${day} ${TIME.format(at)}`;
}
