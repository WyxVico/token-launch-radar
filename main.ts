// Token Launch Radar — token-radar-01 entry.
//
// Reads the sealed DefiLlama snapshot (default /input/snapshot.json, or
// --input <file|dir>), ranks protocols that record no token by an implied
// launch value fitted from the snapshot itself, and writes board.json,
// data.js, dashboard/, screenshots/ and dossier.json to the output
// directory (MAKEFUN_OUTPUT_DIR, else /output). Node >= 22.18, standard
// library only, no network, fully deterministic: the same snapshot always
// produces byte-identical output.
//
// The model, in one line per factor:
//   implied = TVL x category multiple x growth x maturity x breadth x P(launch)
// - category multiple: median market-cap / TVL of tokenised protocols in the
//   same category inside this snapshot, winsorised and shrunk toward the
//   global median when a category has few tokenised peers.
// - growth: the 7-day TVL change passed through a damped tanh, so a hot week
//   helps but never dominates the level of TVL.
// - maturity: how long the protocol has run with no token recorded, a
//   saturating curve — surviving years without a token is evidence of a
//   real business, with diminishing returns.
// - breadth: chains served, log-scaled; multi-chain reach widens the
//   plausible holder base.
// - P(launch): the empirical share of protocols in the category that do
//   record a token, shrunk toward the global share and aged: a protocol
//   that has gone many years without launching is, on the snapshot's own
//   evidence, a little less likely to launch than a young one.
// So implied_value_usd is an expected value, not a promise: gross value if
// a token launched at peer multiples, weighted by how often peers launch.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const BOARD_ROWS = 180;

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const round = (x: number, dp: number): number => Math.round(x * 10 ** dp) / 10 ** dp;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const DAY_MS = 86_400_000;
function ageDays(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const days = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`)) / DAY_MS);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

// Categories that are wrappers, staking shells, bridges or exchanges: their
// value already trades through a parent token, so they are not launch
// candidates. This mirrors the watchlist rule stated in the kit.
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];

function isCandidate(p: Protocol): boolean {
  if (p.gecko_id !== null || p.symbol !== null) return false; // token already recorded
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (/\s(v\d+(\.\d+)?|\d+\.0)$/i.test(p.name)) return false; // version fork of a tokenised parent
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  const lower = p.name.toLowerCase();
  if (EXCHANGE_PREFIXES.some((x) => lower === x || lower.startsWith(`${x} `))) return false;
  return p.tvl_usd > 0;
}

interface CategoryFit {
  multiple: number; // shrunk median mcap/TVL of tokenised peers
  peers: number; // tokenised peers behind the multiple
  launchRate: number; // shrunk share of the category recording a token
  members: number;
}

function fitCategories(snapshot: Snapshot): { fits: Map<string, CategoryFit>; globalMultiple: number; globalLaunch: number } {
  const ratios = new Map<string, number[]>();
  const members = new Map<string, number>();
  const tokenised = new Map<string, number>();
  const allRatios: number[] = [];
  let tokenisedTotal = 0;
  for (const p of snapshot.protocols) {
    const cat = p.category ?? 'Uncategorised';
    members.set(cat, (members.get(cat) ?? 0) + 1);
    if (p.gecko_id !== null || p.symbol !== null) {
      tokenised.set(cat, (tokenised.get(cat) ?? 0) + 1);
      tokenisedTotal += 1;
    }
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= 5_000_000) {
      const ratio = clamp(p.mcap_usd / p.tvl_usd, 0.02, 1.25);
      if (!ratios.has(cat)) ratios.set(cat, []);
      ratios.get(cat)!.push(ratio);
      allRatios.push(ratio);
    }
  }
  const globalMultiple = median(allRatios);
  const globalLaunch = tokenisedTotal / snapshot.protocols.length;
  const fits = new Map<string, CategoryFit>();
  for (const [cat, count] of members) {
    const peers = ratios.get(cat) ?? [];
    // Shrinkage: eight pseudo-peers at the global median, so a category with
    // one wild peer cannot set its own multiple; well-populated categories
    // still speak for themselves.
    const multiple = peers.length
      ? (peers.length * median(peers) + 8 * globalMultiple) / (peers.length + 8)
      : globalMultiple;
    const launched = tokenised.get(cat) ?? 0;
    const launchRate = (launched + 8 * globalLaunch) / (count + 8);
    fits.set(cat, { multiple, peers: peers.length, launchRate, members: count });
  }
  return { fits, globalMultiple, globalLaunch };
}

interface Scored {
  p: Protocol;
  category: string;
  age: number | null;
  multiple: number;
  peers: number;
  growth: number;
  maturity: number;
  breadth: number;
  launchProb: number;
  gross: number;
  implied: number;
  verdict: string;
  watchlist: boolean;
}

function score(p: Protocol, snapshot: Snapshot, fit: CategoryFit, watchlist: Set<string>): Scored {
  const age = ageDays(p, snapshot.as_of);
  const change = p.change_7d ?? 0;
  const growth = 1 + 0.55 * Math.tanh(change / 14);
  const maturity = age === null ? 0.92 : 0.72 + 0.5 * (1 - Math.exp(-age / 540));
  const breadth = clamp(0.92 + 0.09 * Math.log2(1 + p.chains.length), 0.92, 1.32);
  const ageLaunch = age === null ? 1 : age < 180 ? 1.12 : age <= 900 ? 1 : 0.82;
  const launchProb = clamp(fit.launchRate * ageLaunch, 0.08, 0.85);
  const gross = p.tvl_usd * fit.multiple * growth * maturity * breadth;
  const implied = Math.max(1, Math.round(gross * launchProb));
  // Verdict blends launch heat with scale: a huge protocol with modest odds
  // still deserves a position, a tiny one needs exceptional odds.
  const heat = launchProb * growth * maturity
    + 0.06 * Math.log10(Math.max(1, p.tvl_usd / 10_000_000));
  const verdict =
    p.tvl_usd >= 50_000_000 && heat >= 0.42 ? 'Farm now'
    : heat >= 0.30 ? 'Farm lightly'
    : heat >= 0.20 ? 'Watch'
    : 'Skip for now';
  return {
    p, category: p.category ?? 'Uncategorised', age,
    multiple: fit.multiple, peers: fit.peers, growth, maturity, breadth,
    launchProb, gross, implied, verdict, watchlist: watchlist.has(p.slug),
  };
}

// ---- farm plans -----------------------------------------------------------
// Six concrete steps per protocol: verify, size, enter (category-specific),
// stay active, review on a cadence, exit. Costs and times are stated, sized
// off the protocol's own TVL tier so a whale and a minnow get different plans.

function money(x: number): string {
  if (x >= 1e9) return `$${(x / 1e9).toFixed(2)}B`;
  if (x >= 1e6) return `$${(x / 1e6).toFixed(1)}M`;
  if (x >= 1e3) return `$${(x / 1e3).toFixed(0)}K`;
  return `$${Math.round(x)}`;
}

const CATEGORY_ACTIONS: Record<string, string> = {
  'Dexs': 'provide liquidity in its two deepest pools and route a few real swaps a week through the interface',
  'Lending': 'supply a base asset, borrow a small amount against it, and keep utilisation healthy rather than maxed',
  'Yield': 'deposit into a core vault and let it compound; add a second, smaller position in a different strategy',
  'Yield Aggregator': 'deposit into a core vault and let it compound; add a second, smaller position in a different strategy',
  'Derivatives': 'trade small, regular size on its main markets and keep margin topped up instead of one leveraged bet',
  'Options': 'buy or sell small weekly options regularly so the account shows repeated, genuine usage',
  'Basis Trading': 'run its delta-neutral vault with a modest allocation and rebalance only when the product asks',
  'CDP': 'mint its stablecoin against collateral at a safe ratio and use it in one partner protocol',
  'RWA': 'complete any identity checks early, then hold its tokenised asset through a full yield cycle',
  'Risk Curators': 'allocate to one of its curated vaults and stay through at least one full rebalancing cycle',
  'Onchain Capital Allocator': 'allocate to a flagship strategy vault and keep the position through a full reporting cycle',
  'Liquidity Manager': 'place liquidity through its manager on a major pair and leave the range to be managed',
  'Launchpad': 'join its launch queue with a small, repeatable ticket rather than one oversized entry',
  'Payments': 'make several real payments through it across different weeks, not one burst on a single day',
  'Privacy': 'use its core private transfer flow a few times with ordinary amounts, spread over weeks',
  'Chain': 'bridge a working balance in, use two or three native apps, and keep a little gas for later',
  'Restaking': 'restake a modest amount and delegate to an operator with a clean, public track record',
  'Staking Pool': 'stake through the pool and claim or compound rewards on its normal schedule',
  'Leveraged Farming': 'open a low-leverage farming position you can hold through a 20 percent drawdown',
  'Indexes': 'hold its index product through a rebalance instead of trading in and out around it',
  'AI Agents': 'use the agent product weekly for a real task and keep the account history continuous',
  'Decentralized AI': 'contribute compute or use its inference product regularly, whichever the product rewards',
  'NFT Marketplace': 'list and buy a few genuine items across separate weeks; avoid wash patterns entirely',
  'Token Locker': 'lock a small amount for a medium term rather than the minimum period',
  'Dual-Token Stablecoin': 'hold both sides of its stablecoin system in small size through one yield cycle',
  'Collateral Management': 'post collateral through its manager and keep the position through a volatility spike',
  'Prediction Market': 'trade a few liquid markets in small size across different weeks and hold positions to resolution',
  'Anchor BTC': 'deposit a modest amount of BTC through its anchor flow and keep it there through a full cycle',
  'Decentralized BTC': 'mint or hold its decentralised BTC in small size and use it once in a partner protocol',
  'CDP Manager': 'open a collateral position through its manager at a safe ratio and keep it through a dip',
  'CeDeFi': 'use its CeDeFi product for a real balance over several weeks, keeping records of every step',
  'Collateral Markets': 'post collateral and take a small, well-covered position you can hold through volatility',
  'Crypto Card Issuer': 'order the card if eligible and make ordinary weekly payments with it, keeping spend genuine',
  'Farm': 'stake in a core farm at a size you can leave for a full season without checking daily',
  'Governance Incentives': 'participate in its incentive programme with a real position and vote when proposals open',
  'Insurance': 'buy a small cover policy for a position you actually hold, or underwrite a modest amount',
  'OTC Marketplace': 'complete a few genuine OTC trades in ordinary size across separate weeks',
  'Stablecoin Wrapper': 'wrap a modest stablecoin balance and hold the wrapped asset through a yield cycle',
  'Uncollateralized Lending': 'lend a small amount only after reading its default history; size for a total loss',
};

function farmSteps(s: Scored): string[] {
  const p = s.p;
  const chains = p.chains.slice(0, 3).join(', ') || 'its home chain';
  const moreChains = p.chains.length > 3 ? ` (plus ${p.chains.length - 3} more)` : '';
  const action = CATEGORY_ACTIONS[s.category] ?? 'use its core product the way a real user would, repeatedly and in ordinary size';
  const tier = p.tvl_usd >= 500_000_000 ? { size: '$2,000-$10,000', fee: '$20-$80', cadence: 'weekly' }
    : p.tvl_usd >= 100_000_000 ? { size: '$500-$3,000', fee: '$10-$40', cadence: 'every two weeks' }
    : p.tvl_usd >= 25_000_000 ? { size: '$150-$1,000', fee: '$5-$25', cadence: 'every two weeks' }
    : { size: '$50-$400', fee: '$3-$15', cadence: 'monthly' };
  const changeText = p.change_7d === null ? 'its 7-day TVL change is unreported in the snapshot'
    : `TVL moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in the last 7 days`;
  const ageText = s.age === null ? 'its listing date is unreported, so treat its track record as unverified'
    : `it has run about ${Math.round(s.age / 30)} months with no token recorded`;
  return [
    `Verify first (15 minutes, $0): ${p.name} records no token in the snapshot, which is not proof it has none. Check its official channels for a token, points programme or snapshot announcement before depositing anything.`,
    `Size the position (10 minutes): with ${money(p.tvl_usd)} TVL and ${changeText}, a ${tier.size} working position is meaningful without dominating your risk; budget ${tier.fee} in gas and fees to get set up on ${chains}${moreChains}.`,
    `Enter like a user (30-60 minutes): ${action}. One genuine position held for months usually beats a burst of sybil-style wallets, and it keeps the downside to one account.`,
    `Stay active (about 20 minutes a week): transact on a human cadence for at least 8-12 weeks, keep balances in place through quiet periods, and ${ageText}, so patience is the edge most farmers skip.`,
    `Review ${tier.cadence} (10 minutes): recheck TVL trend, category peers and any token or points news. Add only if TVL holds above ${money(p.tvl_usd * 0.7)}; pause new deposits if it falls through that line.`,
    `Exit rules (decide now, $0): if a token launches, claim promptly and sell in tranches rather than all at once; if 12 months pass with no launch and TVL halves from ${money(p.tvl_usd)}, withdraw and redeploy the capital.`,
  ];
}

// ---- build the board ------------------------------------------------------

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}; pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snapshot = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
const watchlist = new Set(snapshot.watchlist);
const { fits, globalMultiple, globalLaunch } = fitCategories(snapshot);

const scored = snapshot.protocols
  .filter(isCandidate)
  .map((p) => score(p, snapshot, fits.get(p.category ?? 'Uncategorised')!, watchlist))
  .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

// Top BOARD_ROWS by implied value, but every watchlist protocol is forced in
// even if the model ranks it below the cut: the watchlist is the floor.
const chosen = new Map<string, Scored>();
for (const s of scored.slice(0, BOARD_ROWS)) chosen.set(s.p.slug, s);
for (const s of scored) if (s.watchlist) chosen.set(s.p.slug, s);
const board = [...chosen.values()]
  .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

const rows = board.map((s, i) => ({
  slug: s.p.slug,
  name: s.p.name,
  rank: i + 1,
  implied_value_usd: s.implied,
  farm_steps: farmSteps(s),
  category: s.category,
  tvl_usd: s.p.tvl_usd,
  change_7d: s.p.change_7d === null ? null : round(s.p.change_7d, 2),
  chains: s.p.chains,
  age_days: s.age,
  listed_at: s.p.listed_at,
  watchlist: s.watchlist,
  verdict: s.verdict,
  model: {
    category_multiple: round(s.multiple, 4),
    category_peers: s.peers,
    growth_factor: round(s.growth, 4),
    maturity_factor: round(s.maturity, 4),
    breadth_factor: round(s.breadth, 4),
    launch_probability: round(s.launchProb, 4),
    gross_value_usd: Math.round(s.gross),
  },
}));

const liveCount = snapshot.protocols.filter((p) => p.gecko_id !== null || p.symbol !== null).length;
const radar = {
  as_of: snapshot.as_of,
  floor_usd: snapshot.floor_usd,
  protocols_total: snapshot.protocols.length,
  watchlist_total: snapshot.watchlist.length,
  candidates: scored.length,
  live_set_aside: liveCount,
  global_multiple: round(globalMultiple, 4),
  global_launch_rate: round(globalLaunch, 4),
  rows,
};

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR = ${JSON.stringify(radar)};\n`);

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images; hand in 3 (board, detail, filtered)\n`);
  process.exit(1);
}
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: 65_536 }));
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${scored.length} candidates, ${rows.length} rows, ` +
  `watchlist ${rows.filter((r) => r.watchlist).length}/${snapshot.watchlist.length}, top ${rows[0]!.name} ${money(rows[0]!.implied_value_usd)}\n`,
);
