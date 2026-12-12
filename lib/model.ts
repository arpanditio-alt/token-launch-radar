// Token Launch Radar model (token-radar-01).
//
// One sealed DefiLlama snapshot in, one ranked board out. Nothing here is
// hardcoded to a protocol name and nothing is fetched: every figure below is
// derived from the snapshot's own ten fields per protocol.
//
// Selection
//   * Every watchlist slug is ranked (the floor is coverage, never a ceiling).
//   * The early radar adds the largest pre-token protocols below the floor,
//     applying the same wrapped/staked/bridged exclusions the watchlist rule
//     uses, so WBTC-style products never pose as a launch that has not happened.
//   * Protocols that already record a token are set aside as the live set:
//     their market cap is a fact, and it calibrates the model instead of
//     competing with it.
//
// Implied value (peer-calibrated, not a flat multiple)
//   peer_multiple = the category's median live mcap/TVL, shrunk toward the
//                   global live median by peer count, then clamped. A category
//                   with one loud peer cannot drag its whole board with it.
//   implied = tvl_usd x peer_multiple x growth_mult x maturity_mult x breadth_mult
//   growth_mult   = 1 + clamp(change_7d, -50, 80)/100 x 0.35   (7d is noisy: damped)
//   maturity_mult = 0.65 + min(age_days, 1095)/1095 x 0.35     (survival without a token)
//   breadth_mult  = 1 + min(chains-1, 9) x 0.01                (multi-chain reach, capped)
//
// Each row also carries an uncertainty band (wider when the category has few
// live peers or the listing age is unknown) and a 0-100 radar score for farm
// priority, which is deliberately not the same thing as implied value: a huge
// protocol can be valuable yet crowded, a smaller fast one can be the better
// farm. Rank always follows implied value.

export interface SnapshotProtocol {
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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'peer-radar-2';
export const EARLY_ROWS = 200;
export const LIVE_ROWS = 24;

export const MODEL = {
  growth_weight: 0.35,
  growth_floor: -50,
  growth_cap: 80,
  maturity_floor: 0.65,
  maturity_range: 0.35,
  maturity_days: 1095,
  unknown_age_days: 365,
  breadth_per_chain: 0.01,
  breadth_max_chains: 9,
  peer_ratio_floor: 0.02,
  peer_ratio_cap: 1.5,
  peer_shrinkage: 12,
  multiple_floor: 0.05,
  multiple_cap: 0.65,
} as const;

export interface PeerStat {
  category: string;
  peers: number;
  median_ratio: number | null;
  multiple: number;
}

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  implied_range_usd: { low: number; high: number };
  radar_score: number;
  model: {
    peer_multiple: number;
    peer_count: number;
    peer_median_ratio: number | null;
    global_median_ratio: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  symbol: string | null;
  mcap_to_tvl: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: typeof MODEL;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  protocol_count: number;
  global_median_ratio: number;
  peer_stats: PeerStat[];
  rows: BoardRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Records no token at all in the snapshot: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'Anchor BTC', 'Decentralized BTC', 'CEX',
]);

/**
 * A protocol the early radar may rank: pre-token, and not a wrapped, staked or
 * bridged product of a token that already trades (the watchlist's own rule,
 * applied below the floor too), not an exchange, not a versioned pool.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/**
 * Category multiples calibrated from the snapshot's live-token protocols:
 * each live protocol votes with its mcap/TVL ratio (clipped so one outlier
 * cannot shout), the category median is shrunk toward the global median with
 * weight peers/(peers+12), and the result is clamped to a sane launch band.
 */
export function peerMultiples(snapshot: Snapshot): { globalMedian: number; byCategory: Map<string, PeerStat> } {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX',
  );
  const ratio = (p: SnapshotProtocol): number =>
    clamp(p.mcap_usd! / p.tvl_usd, MODEL.peer_ratio_floor, MODEL.peer_ratio_cap);
  const globalMedian = live.length > 0 ? median(live.map(ratio)) : 0.2;

  const grouped = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? 'Other';
    const list = grouped.get(key) ?? [];
    list.push(ratio(p));
    grouped.set(key, list);
  }
  const byCategory = new Map<string, PeerStat>();
  for (const [category, ratios] of grouped) {
    const med = median(ratios);
    const shrunk = (ratios.length * med + MODEL.peer_shrinkage * globalMedian) / (ratios.length + MODEL.peer_shrinkage);
    byCategory.set(category, {
      category,
      peers: ratios.length,
      median_ratio: round4(med),
      multiple: round4(clamp(shrunk, MODEL.multiple_floor, MODEL.multiple_cap)),
    });
  }
  return { globalMedian: round4(globalMedian), byCategory };
}

function peerFor(p: SnapshotProtocol, globalMedian: number, byCategory: Map<string, PeerStat>): PeerStat {
  const found = byCategory.get(p.category ?? 'Other');
  if (found) return found;
  // No live peer in this category: fall back to the global median, honestly labelled with 0 peers.
  return {
    category: p.category ?? 'Other',
    peers: 0,
    median_ratio: null,
    multiple: round4(clamp(globalMedian, MODEL.multiple_floor, MODEL.multiple_cap)),
  };
}

export interface Scored {
  implied: number;
  low: number;
  high: number;
  score: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  breadthMult: number;
  age: number | null;
  peer: PeerStat;
}

export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  globalMedian: number,
  byCategory: Map<string, PeerStat>,
): Scored {
  const peer = peerFor(p, globalMedian, byCategory);
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(p.change_7d ?? 0, MODEL.growth_floor, MODEL.growth_cap);
  const growthMult = 1 + (growthPct / 100) * MODEL.growth_weight;
  const ageForModel = age ?? MODEL.unknown_age_days;
  const maturityMult =
    MODEL.maturity_floor + (Math.min(ageForModel, MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_range;
  const breadthMult = 1 + Math.min(Math.max(p.chains.length - 1, 0), MODEL.breadth_max_chains) * MODEL.breadth_per_chain;
  const implied = Math.max(1, Math.round(p.tvl_usd * peer.multiple * growthMult * maturityMult * breadthMult));

  // Uncertainty: thin peer evidence and an unknown age widen the band.
  const peerDoubt = peer.peers >= 8 ? 0.35 : peer.peers >= 3 ? 0.5 : peer.peers >= 1 ? 0.65 : 0.8;
  const ageDoubt = age === null ? 0.15 : 0;
  const spread = peerDoubt + ageDoubt;
  const low = Math.max(1, Math.round(implied * (1 - spread * 0.55)));
  const high = Math.round(implied * (1 + spread));

  // Radar score: farm priority, 0-100. Scale is log so size alone cannot max it;
  // momentum, survival, breadth and peer evidence carry the rest.
  const scale = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) / 2.8, 0, 1) * 34;
  const momentum = clamp(0.5 + growthPct / 80, 0, 1) * 22;
  const survival = clamp(ageForModel / 730, 0, 1) * 18;
  const breadth = clamp(p.chains.length / 8, 0, 1) * 12;
  const evidence = clamp(peer.peers / 8, 0, 1) * 14;
  const score = Math.round(clamp(scale + momentum + survival + breadth + evidence, 1, 100));

  return { implied, low, high, score, growthPct, growthMult, maturityMult, breadthMult, age, peer };
}

// ---------------------------------------------------------------- farm plans

const CHEAP_CHAINS = ['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Solana', 'BNB Chain', 'Avalanche'];

/** The chain to farm on: a cheap one the protocol actually runs on, else its first. */
function farmChain(p: SnapshotProtocol): string {
  for (const chain of CHEAP_CHAINS) if (p.chains.includes(chain)) return chain;
  return p.chains[0] ?? 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core action, in words a farmer can follow without a glossary. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('curator') || c.includes('allocator'))
    return `Deposit $${capital} of USDC into a ${name} vault on ${chain}, pick the vault with the most depositors, and keep the vault shares in the same wallet.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it and repay it a week later, keeping health factor comfortably high.`;
  if (c.includes('dex') || c.includes('liquidity'))
    return `Add $${capital} of liquidity to ${name}'s deepest stable pool on ${chain} and leave the LP position open; do not wash-trade for volume.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('basis'))
    return `Deposit $${capital} into ${name}'s flagship vault or strategy on ${chain} and let it compound instead of hopping between pools.`;
  if (c.includes('bridge'))
    return `Bridge $${capital} of USDC through ${name} to ${chain}, use the funds in one app there, and bridge a smaller amount back a week later.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Stake $${capital} of the chain asset through ${name} on ${chain} and keep the receipt token; check the unbonding period before you commit.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('synthetic'))
    return `Deposit $${capital} of USDC as margin on ${name}, open one small delta-neutral hedge, and close it after a week; never chase liquidation volume.`;
  if (c.includes('prediction'))
    return `Fund $${capital} on ${name} and take one real position in a market you have a view on, sized so losing it is boring.`;
  if (c.includes('rwa'))
    return `Mint or buy $${capital} of ${name}'s yield asset on ${chain} and hold it; confirm who the issuer is and how redemption works first.`;
  if (c.includes('stable'))
    return `Mint or deposit $${capital} of ${name}'s stable asset on ${chain} and use it in one partner pool rather than leaving it idle.`;
  if (c.includes('insurance'))
    return `Buy $${capital} of cover from ${name} on ${chain} for a position you actually hold, and keep the policy until it expires.`;
  if (c.includes('launchpad'))
    return `Join one ${name} launch on ${chain} with at most $${capital}, only for a project you would hold anyway.`;
  if (c.includes('payment'))
    return `Route one real payment of about $${capital} through ${name} on ${chain} and keep the receipt and transaction hash.`;
  if (c.includes('privacy'))
    return `Move $${capital} through ${name} on ${chain} using its normal flow, and read its compliance notes before you start.`;
  if (c.includes('index'))
    return `Buy $${capital} of a ${name} index token on ${chain} and hold it through at least one rebalance.`;
  return `Use ${name}'s core product on ${chain} with $${capital}: make the deposit or trade it is built for and keep the position open.`;
}

function weeklyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('dex')) return 'one small swap or an LP top-up';
  if (c.includes('lend') || c.includes('cdp')) return 'a small supply, borrow or repay';
  if (c.includes('derivative') || c.includes('prediction')) return 'one small real position, opened and closed cleanly';
  if (c.includes('bridge')) return 'one small bridge transfer on a route it promotes';
  return 'one deposit, withdrawal-and-redeposit, or vote';
}

/**
 * Seven concrete steps derived from the protocol's own record (category,
 * chains, TVL, age): setup, the core action, a weekly cadence, the hold, a
 * safety check, the claim, and the log. Each carries its cost and its time.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = farmChain(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const steps = [
    `Start a fresh wallet for ${p.name} only, fund it with $${capital + 15} on ${chain}, and keep its seed phrase offline; never farm from the wallet that holds your savings. Cost: about $3 of gas to fund. Time: 10 minutes.`,
    `${actionFor(p, capital, chain)} Cost: $${capital} of capital plus about $${gas} of gas. Time: 15 minutes to set up.`,
    `Come back once a week for ${weeklyFor(p)} from the same wallet, so the activity spans several snapshots instead of one busy afternoon. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days${age !== null && age < 180 ? ' (this protocol is young, so give it a longer qualifying window)' : ''} and do not withdraw everything the moment a points page appears. Cost: the $${capital} stays deployed. Time: ${hold} days.`,
    `Before adding more, verify ${p.name} from its official site and docs only: contract addresses, audits, and who controls upgrades. Ignore any DM or search ad promising a claim. Cost: nothing. Time: 15 minutes.`,
    `If a token or points claim opens, claim only from the link the protocol itself publishes, check the transaction before signing, and never pay a fee to claim. Cost: gas only. Time: 10 minutes.`,
    `Log the wallet, dates, amounts and transaction hashes for ${p.name} in a farm sheet, so you can repeat the position, prove activity, or unwind it without guessing. Cost: nothing but the log. Time: 5 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------------------------------------------------------------- the board

export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const { globalMedian, byCategory } = peerMultiples(snapshot);
  const scored = [...chosen.values()].map((p) => ({
    p,
    s: scoreProtocol(p, snapshot.as_of, globalMedian, byCategory),
  }));
  scored.sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : 1));

  return scored.map(({ p, s }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token',
    watchlist: watchlist.has(p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_range_usd: { low: s.low, high: s.high },
    radar_score: s.score,
    model: {
      peer_multiple: s.peer.multiple,
      peer_count: s.peer.peers,
      peer_median_ratio: s.peer.median_ratio,
      global_median_ratio: globalMedian,
      growth_pct: round4(s.growthPct),
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      breadth_multiplier: round4(s.breadthMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(p, s.age),
  }));
}

/** Live-token protocols by market cap: shown as facts, never ranked against the board. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      symbol: p.symbol,
      mcap_to_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const live = liveRows(snapshot);
  const { globalMedian, byCategory } = peerMultiples(snapshot);
  const peerStats = [...byCategory.values()].sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: MODEL,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    protocol_count: snapshot.protocols.length,
    global_median_ratio: globalMedian,
    peer_stats: peerStats,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of))
    throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0)
    throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string'))
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v))
      throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd))
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. Mirrors the seven gate rows we can check. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set<string>();
  for (const r of board) {
    if (slugs.has(r.slug)) return `slug ${r.slug} appears twice`;
    slugs.add(r.slug);
    if (!r.name.trim()) return `${r.slug} has an empty name`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0)
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps)
      if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) if (byRank[i]!.rank !== i + 1) return `rank ${i + 1} is ${byRank[i]!.rank}`;
  for (let i = 1; i < byRank.length; i++)
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd)
      return `row ${i + 1} outranks row ${i} on implied value`;
  if (byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd)
    return 'every row shares the same implied value: a board that ranks nothing by value is not a ranking';
  return null;
}

/** The dashboard's whole dataset as one script beside the page: no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
