/*
 * TabTrade v0.2.1 (protocol 0.2): player-to-player trading for Screeps over a public memory segment.
 * TypeScript edition of tabtrade.js (same behaviour, same wire format). Needs @types/screeps.
 *
 * Supplier-delivered, like the Screeps market: buyers post bids (a price and a
 * quantity per delivery room), sellers post asks (a price floor, optionally a
 * total quantity) and deliver into bids. Each player publishes their book, their
 * trading partners (reputation, net, sent, received, limit) and a discovery
 * endpoint on one public segment (default 99, also the default public segment).
 * Credits cannot move between players, so trades settle in kind on a running net
 * balance: every delivery carries its price in the description, both sides book
 * it against the same transactionId, and net shrinks as the other side fills
 * your bids. Spec: README.md.
 *
 *   import * as TabTrade from './tabtrade';
 *   const tt = TabTrade.create({ username: () => 'me' });
 *   export const loop = () => { ...; tt.run(); };
 */

/** Wire protocol version (books and descriptions); RELEASE is this build. */
export const VERSION = '0.2';
export const RELEASE = '0.2.1';
export const PROTO = 'tabtrade';
export const TAG = PROTO + ' ' + VERSION;
/** A host send() may return QUEUED and call done(code) later in the same tick. */
export const QUEUED = 1;
// A price is a number as JavaScript prints it (what every v0.2 sender writes:
// 14000, 2.3, 0.30000000000000004, 1e-7); '1.2.3', 'NaN' or 'Infinity' never parse,
// and booking still rejects anything non-finite.
const PARSE = /^tabtrade 0\.2 fill ([A-Za-z0-9_]{1,30})@((?=[0-9.e+-]{1,32}$)[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?)$/;

// ---------- types ----------
export type Rooms = { [room: string]: number };
export interface BuyOrder { bid: number; rooms: Rooms }
export interface SellOrder { ask: number; qty?: number }
export interface Discovery { room: string; resource: string; qty: number }
/** What a partner publishes about each of its own partners. */
export interface PublishedPartner { rep: number; net: number; sent: number; received: number; limit: number }
/** A partner's book as read from their segment. */
export interface Book {
  v?: string; tick?: number; seen: number; error?: string;
  buy?: { [resource: string]: BuyOrder }; sell?: { [resource: string]: SellOrder };
  partners?: { [player: string]: PublishedPartner }; discovery?: Discovery;
}
export type PartnerStatus = 'new' | 'active' | 'blocked';
export interface LedgerEntry { id?: string; tick: number; dir: 'sent' | 'recv' | 'adjust' | 'concede' | 'repair'; r?: string; qty?: number; value: number; note?: string }
export interface Partner {
  since: number; status: PartnerStatus; limit: number; applied?: number; last?: number;
  sentV: number; recvV: number; sentU: number; recvU: number; net: number; rep: number;
  /** Booked delivery value sent / received (trust grows from these; adjustments excluded). */
  tradeS?: number; tradeR?: number;
  txs: string[]; log?: LedgerEntry[];
}
export interface Action { partner: string; to: string; resource: string; qty: number; price: number; desc: string; tick: number; from?: string; auto?: boolean; queued?: number; settled?: boolean }
export interface DeliveryInfo { partner: string; resource: string; qty: number; price: number; room: string; to: string }
export interface ReceiptInfo { partner: string; resource: string; qty: number; price: number; value: number; room: string; transactionId: string }
export interface Fill { p: string; r: string; room: string; qty: number; price: number; tick: number }
export interface Reconciliation {
  tick: number; status: 'agrees' | 'differs' | 'not listed' | 'no book'; reason?: string; bookAge?: number;
  ours: { sent: number; received: number; net: number };
  theirs?: { sent: number; received: number; net: number; limit: number; rep: number };
  diff?: { sent: number; received: number };
}
/** The latest bid and its rooms (kept after a cancel); peak: a higher price a lowered bid still honours until `until`. */
export interface LastBid { bid: number; tick: number; rooms?: Rooms; peak?: { bid: number; until: number } }
export interface State {
  buy: { [resource: string]: BuyOrder }; sell: { [resource: string]: SellOrder };
  partners: { [player: string]: Partner }; book: { [player: string]: Book };
  lastBid: { [resource: string]: LastBid };
  cursor: { [key: string]: { tick: number; ids: string[] } };
  reconcile: { [player: string]: Reconciliation };
  actions: Action[]; fills: Fill[]; seen: string[];
  discovery?: Discovery | null; asked?: { name: string; tick: number };
  scanned?: number; reconciled?: number; publishedAt?: number;
}
export interface Settings {
  /** On/off. When off, run() does nothing. */
  enabled: boolean;
  /** Public segment for our book; also made our default public segment. */
  segment: number;
  /** Send exactly this to apply as a trader. discovery() overrides it at runtime. */
  discovery: Discovery | null;
  /** Base credit for a partner you add, in credits. */
  defaultLimit: number;
  /** Base credit for a discovery applicant (0: they deliver into our bids first). */
  applicantLimit: number;
  /** Most unapproved applicants kept at once; more are ignored. */
  maxApplicants: number;
  /** Credit earned per credit of honoured trade: limit = base + trustGrowth x min(traded sent, received). */
  trustGrowth: number;
  /** Ceiling on any partner's limit. */
  trustMax: number;
  /** Re-read each partner's book this often (ticks). */
  refreshTicks: number;
  /** Republish our book this often (ticks), when segmentByTabTrade is on. */
  publishEvery: number;
  /** Book new transfers this often (ticks). */
  scanEvery: number;
  /** Compare ledgers this often (ticks); 0 = manual reconcile() only. */
  reconcileEvery: number;
  /** true: deliver into bids at or above our ask automatically. false (default): deliveries only with fill(). */
  autoFill: boolean;
  /** Largest single automatic delivery of a non-energy resource. */
  maxFill: number;
  /** Largest single automatic energy delivery. */
  maxFillEnergy: number;
  /** Optional per-resource delivery sizes, overriding maxFill / maxFillEnergy. */
  fillSizes: { [resource: string]: number } | null;
}
export interface Options {
  /** Object holding TabTrade state (default Memory.tabtrade). */
  memory?: () => Partial<State>;
  /** Our player name (default: owner of the first spawn). */
  username?: () => string | undefined;
  /** true (default): TabTrade reads partners' segments and publishes ours. false: your bot does. */
  segmentByTabTrade?: boolean;
  /** Older spelling: 'host' is the same as segmentByTabTrade: false. */
  io?: 'self' | 'host';
  /** How deliveries go out; return the Screeps result code. */
  send?: (room: Room, resource: ResourceConstant, qty: number, toRoom: string, description: string, done: (code: number) => void) => number;
  /** Names of the rooms allowed to deliver (default: every owned room with a terminal, most stock first). */
  sourceRooms?: () => string[];
  /** Called after one of our deliveries succeeds. */
  onDelivery?: (info: DeliveryInfo) => void;
  /** Called when a partner delivery into our bid is booked. */
  onReceipt?: (info: ReceiptInfo) => void;
  /** With segmentByTabTrade: make segment id active next tick. */
  activate?: (id: number) => void;
  /** Read every tick, so changes apply live. */
  settings?: () => Partial<Settings>;
}
export type Err = { error: string };
export interface Quote { partner: string; age: number }
export interface Ask extends Quote { ask: number; qty: number | null }
export interface Bid extends Quote { bid: number; qty: number; rooms: Rooms }
export interface Summary { rep: number; net: number; sent: number; received: number; limit: number }

declare global { interface Memory { tabtrade?: Partial<State> } }

export const DEFAULTS: Settings = { enabled: true, segment: 99, discovery: null, defaultLimit: 10e6, applicantLimit: 0, maxApplicants: 20, trustGrowth: 0.25, trustMax: 100e6, refreshTicks: 50, publishEvery: 20,
  scanEvery: 5, reconcileEvery: 500, autoFill: false, maxFill: 10e3, maxFillEnergy: 50e3, fillSizes: null };
const ACTION_TTL = 300, FILL_TTL = 1000, TABTX = 20, REFLECT = 10, LATE_BID = 300;

const num = (v: unknown): number => { const n = Number(v); return isFinite(n) ? n : NaN; };
const obj = <T = any>(v: unknown): { [k: string]: T } => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as { [k: string]: T };
const sum = (rooms: unknown): number => { let n = 0; const r = obj<number>(rooms); for (const k in r) n += r[k]; return n; };
const cleanRooms = (rooms: unknown): Rooms => { const out: Rooms = {}, r = obj(rooms); for (const k in r) if (num(r[k]) > 0) out[k] = Math.floor(num(r[k])); return out; };
const one = <T>(key: string, value: T): { [k: string]: T } => ({ [key]: value });

// A partner's book as read from their segment, or null. Every field is
// validated and bounded (names, finite numbers, counts at each level), so a
// partner cannot store arbitrary data in our Memory.
const NAME = /^[A-Za-z0-9_-]{1,40}$/, RES = /^[A-Za-z0-9_]{1,30}$/, ROOM = /^[EW][0-9]{1,3}[NS][0-9]{1,3}$/, MAX_RAW = 100000;
const pos = (v: unknown): number => { const n = num(v); return n > 0 && n < 1e15 ? n : NaN; };
const fin = (v: unknown): number => { const n = num(v); return Math.abs(n) < 1e15 ? n : NaN; };
function take<T>(o: unknown, re: RegExp, n: number, map: (v: any) => T | null): { [k: string]: T } {
  const out: { [k: string]: T } = {}, src = obj(o); let c = 0;
  Object.keys(src).forEach(k => { if (c >= n || !re.test(k)) return; const v = map(src[k]); if (v) { out[k] = v; c++; } });
  return out;
}
/** A partner's book as read from their segment (validated and bounded), or null. */
export function parse(d: any): Omit<Book, 'seen'> | null {
  if (!d || d.proto !== PROTO || d.v !== VERSION) return null;
  const buy = take<BuyOrder>(d.buy, RES, 60, o => { o = obj(o); const bid = pos(o.bid); if (!(bid > 0)) return null;
    const rooms = take<number>(o.rooms, ROOM, 20, q => { const n = pos(q); return n > 0 ? Math.floor(n) : null; }); return { bid, rooms }; });
  const sell = take<SellOrder>(d.sell, RES, 60, o => { o = obj(o); const ask = pos(o.ask); if (!(ask > 0)) return null;
    const out: SellOrder = { ask }, q = pos(o.qty); if (q > 0) out.qty = Math.floor(q); return out; });
  const partners = take<PublishedPartner>(d.partners, NAME, 100, o => { o = obj(o); const out: any = {};
    for (const k of ['rep', 'net', 'sent', 'received', 'limit']) { const n = fin(o[k]); if (isFinite(n)) out[k] = n; } return out; });
  const book: Omit<Book, 'seen'> = { v: d.v, tick: Math.floor(fin(d.tick)) || 0, buy, sell, partners }, disc = obj(d.discovery);
  if (typeof disc.room === 'string' && ROOM.test(disc.room) && typeof disc.resource === 'string' && RES.test(disc.resource) && pos(disc.qty) > 0)
    book.discovery = { room: disc.room, resource: disc.resource, qty: Math.floor(pos(disc.qty)) };
  return book;
}

export type TabTrade = ReturnType<typeof create>;

export function create(opts: Options = {}) {
  let published = false, defaultSet = false;
  const settings = (): Settings => Object.assign({}, DEFAULTS, opts.settings ? opts.settings() : {});
  const state = (): State => {
    const m = (opts.memory ? opts.memory() : (Memory.tabtrade = Memory.tabtrade || {})) as any;
    for (const k of ['buy', 'sell', 'partners', 'book', 'lastBid', 'cursor', 'reconcile']) if (!m[k] || typeof m[k] !== 'object') m[k] = {};
    for (const k of ['actions', 'fills', 'seen']) if (!Array.isArray(m[k])) m[k] = [];
    // Ledgers poisoned by a non-finite booking (older versions) restart that
    // field at 0 once, logged; reconcile()/concede() can restore the true value.
    if (m.healed !== Game.time) { m.healed = Game.time; for (const n of Object.keys(m.partners)) { const p = m.partners[n] as Partner, bad: string[] = [];
      for (const k of ['sentV', 'recvV', 'sentU', 'recvU'] as const) if (!isFinite(p[k])) { p[k] = 0; bad.push(k); }
      if (bad.length) { log(p, { tick: Game.time, dir: 'repair', value: 0, note: 'reset non-finite ' + bad.join(',') }); rate(p); } } }
    return m as State;
  };
  // Discovery endpoint: set with discovery(room, resource, qty), cleared with
  // discovery(null); falls back to settings().discovery.
  const discovery = (): Discovery | null => { const d = state().discovery; return d === undefined ? settings().discovery || null : d; };
  const me = (): string | undefined => {
    if (opts.username) return opts.username();
    for (const k in Game.spawns) return Game.spawns[k].owner.username;
    return undefined;
  };
  const send = opts.send || ((room: Room, resource: ResourceConstant, qty: number, to: string, description: string, _done?: (code: number) => void): number => {
    const t = room.terminal; if (!t || t.cooldown) return ERR_TIRED;
    return t.send(resource, qty, to, description);
  });
  const active = (p: Partner | undefined): p is Partner => !!p && p.status !== 'blocked';
  const summary = (p: Partner): Summary => ({ rep: p.rep, net: Math.round(p.sentV - p.recvV), sent: Math.round(p.sentV), received: Math.round(p.recvV), limit: limitOf(p) });
  // Effective credit: base limit plus trust earned from honoured trade
  // (trustGrowth x the smaller of booked delivery value sent and received), capped at trustMax.
  function limitOf(p: Partner): number {
    const cfg = settings(), base = num(p.limit) >= 0 ? num(p.limit) : 0, g = num(cfg.trustGrowth) >= 0 ? num(cfg.trustGrowth) : DEFAULTS.trustGrowth;
    const max = num(cfg.trustMax) >= 0 ? num(cfg.trustMax) : DEFAULTS.trustMax, earned = g * Math.max(0, Math.min(num(p.tradeS) || 0, num(p.tradeR) || 0));
    return Math.round(Math.max(base, Math.min(max, base + earned)));
  }
  // lastBid: the latest bid and rooms; a lowered bid keeps its higher price for LATE_BID ticks.
  function noteBid(resource: string, bid: number, rooms: Rooms): void {
    const s = state(), prev = s.lastBid[resource]; let high = 0;
    if (prev) { high = num(prev.bid) || 0; if (prev.peak && Game.time <= prev.peak.until) high = Math.max(high, num(prev.peak.bid) || 0); }
    const entry: LastBid = { bid: num(bid), tick: Game.time, rooms: Object.assign({}, obj<number>(rooms)) };
    if (high > entry.bid) entry.peak = { bid: high, until: Game.time + LATE_BID };
    s.lastBid[resource] = entry;
  }

  // ---------- partners (internal) ----------
  function rate(p: Partner): void {
    // net: value we delivered minus value received; positive means they owe us.
    p.net = Math.round(p.sentV - p.recvV); delete (p as any).tab;
    const big = Math.max(p.sentV, p.recvV); p.rep = big > 0 ? Math.round(50 + 50 * (p.recvV - p.sentV) / big) : 50;
  }
  function partner(name: string, status: PartnerStatus = 'new'): Partner {
    const s = state(), cfg = settings();
    let limit = status === 'new' ? num(cfg.applicantLimit) : num(cfg.defaultLimit);
    if (!(limit >= 0)) limit = status === 'new' ? DEFAULTS.applicantLimit : DEFAULTS.defaultLimit;
    if (!s.partners[name]) s.partners[name] = { since: Game.time, status, limit,
      sentV: 0, recvV: 0, sentU: 0, recvU: 0, net: 0, rep: 50, txs: [] };
    return s.partners[name];
  }
  function log(p: Partner, entry: LedgerEntry): void { if (!Array.isArray(p.log)) p.log = []; p.log.push(entry); if (p.log.length > TABTX) p.log.shift(); }
  function book(p: Partner, dir: 'sent' | 'recv', tx: Transaction, value: number): void {
    if (!(isFinite(value) && value >= 0)) value = 0;
    if (dir === 'sent') { p.sentU += tx.amount; p.sentV += value; p.tradeS = (num(p.tradeS) || 0) + value; }
    else { p.recvU += tx.amount; p.recvV += value; p.tradeR = (num(p.tradeR) || 0) + value; }
    p.txs.push(tx.transactionId); if (p.txs.length > TABTX) p.txs.shift(); p.last = tx.time;
    log(p, { id: tx.transactionId, tick: tx.time, dir, r: tx.resourceType, qty: tx.amount, value: Math.round(value) });
    rate(p);
  }

  // ---------- delivering (internal) ----------
  // Quantity of a partner's bid room still open, net of our deliveries they have not republished yet.
  function open(name: string, resource: string, room: string): number {
    const s = state(), b = s.book[name], o = b && b.buy && b.buy[resource], seenTick = (b && b.tick) || 0;
    let q = o ? num(o.rooms && o.rooms[room]) || 0 : 0;
    s.actions.forEach(a => { if (a.partner === name && a.resource === resource && a.to === room) q -= a.qty; });
    s.fills.forEach(f => { if (f.p === name && f.r === resource && f.room === room && !(seenTick > f.tick + REFLECT)) q -= f.qty; });
    return Math.max(0, q);
  }
  function largestOpen(name: string, resource: string, rooms: unknown): { room: string | null; q: number } {
    let room: string | null = null, q = 0;
    Object.keys(obj(rooms)).forEach(r => { const x = open(name, resource, r); if (x > q) { q = x; room = r; } });
    return { room, q };
  }
  function stockMax(resource: string): number {
    let best = 0;
    for (const k in Game.rooms) { const r = Game.rooms[k]; if (r.controller && r.controller.my && r.terminal) best = Math.max(best, r.terminal.store[resource as ResourceConstant] || 0); }
    return best;
  }
  function exposure(name: string, p: Partner): number {
    const s = state(); let v = Math.round(p.sentV - p.recvV);
    s.actions.forEach(a => { if (a.partner === name) v += a.qty * a.price; });
    s.fills.forEach(f => { if (f.p === name && f.tick >= (s.scanned || 0)) v += f.qty * f.price; });
    return v;
  }
  function queue(name: string, resource: string, room: string, qty: number, price: number, fromRoom: string | undefined, auto: boolean): { queued: Action } {
    const a: Action = { partner: name, to: room, resource, qty, price, desc: TAG + ' fill ' + resource + '@' + price, tick: Game.time };
    if (fromRoom) a.from = fromRoom; if (auto) a.auto = true;
    state().actions.push(a); return { queued: a };
  }
  // Largest automatic delivery: a per-resource size if set, else maxFillEnergy or maxFill.
  function fillSize(cfg: Settings, resource: string): number {
    const o = obj(cfg.fillSizes)[resource];
    const n = num(o) > 0 ? num(o) : resource === 'energy' ? num(cfg.maxFillEnergy) : num(cfg.maxFill);
    return n > 0 ? Math.floor(n) : Infinity;
  }
  // Auto-fill: deliver into partners' bids at or above our ask, within their limit and our stock.
  function autoFill(): void {
    const s = state(), cfg = settings(); if (cfg.autoFill !== true) return;
    Object.keys(s.partners).forEach(name => {
      const p = s.partners[name], b = s.book[name]; if (!active(p) || !b || b.error) return;
      Object.keys(obj(b.buy)).forEach(resource => {
        const o = s.sell[resource], theirs = b.buy![resource], bid = num(theirs && theirs.bid);
        if (!o || !(bid >= num(o.ask))) return;
        if (s.actions.some(a => a.partner === name && a.resource === resource)) return;
        const { room, q } = largestOpen(name, resource, theirs.rooms);
        const amount = Math.min(q, num(o.qty) > 0 ? num(o.qty) : Infinity, fillSize(cfg, resource), stockMax(resource),
          Math.floor((limitOf(p) - exposure(name, p)) / bid));
        if (amount > 0 && room) queue(name, resource, room, Math.floor(amount), bid, undefined, true);
      });
    });
  }
  // A delivery is recorded once, when it succeeds (now, or when a host queue
  // reports back later in the tick).
  function settle(a: Action, room: Room, code: number): void {
    if (code !== OK || a.settled) return;
    a.settled = true;
    const s = state();
    s.fills.push({ p: a.partner, r: a.resource, room: a.to, qty: a.qty, price: a.price, tick: Game.time });
    const o = a.auto ? s.sell[a.resource] : undefined;
    if (o && num(o.qty) > 0) { o.qty! -= a.qty; if (o.qty! <= 0) delete s.sell[a.resource]; }
    s.actions = s.actions.filter(x => x !== a && !(x.tick === a.tick && x.partner === a.partner && x.resource === a.resource && x.to === a.to && x.qty === a.qty));
    if (opts.onDelivery) opts.onDelivery({ partner: a.partner, resource: a.resource, qty: a.qty, price: a.price, room: room.name, to: a.to });
  }
  function execute(): void {
    const s = state(), used: { [room: string]: boolean } = {};
    const allowed = opts.sourceRooms ? opts.sourceRooms() : null;
    s.actions.slice().forEach(a => {
      if (Game.time - a.tick > ACTION_TTL) { s.actions = s.actions.filter(x => x !== a); return; }
      if (a.queued === Game.time) return;
      const res = a.resource as ResourceConstant;
      const rooms = (a.from ? [Game.rooms[a.from]] : allowed ? allowed.map(n => Game.rooms[n]) : Object.keys(Game.rooms).map(k => Game.rooms[k]))
        .filter(r => r && r.controller && r.controller.my && r.terminal)
        .sort((x, y) => (y.terminal!.store[res] || 0) - (x.terminal!.store[res] || 0));
      const room = rooms.filter(r => r && r.terminal && !used[r.name] && (r.terminal.store[res] || 0) >= a.qty &&
        (r.terminal.store.energy || 0) >= Game.market.calcTransactionCost(a.qty, r.name, a.to) + (a.resource === 'energy' ? a.qty : 0))[0];
      if (!room) return;
      used[room.name] = true;
      const code = send(room, res, a.qty, a.to, a.desc, c => settle(a, room, c));
      if (code === QUEUED) a.queued = Game.time; else settle(a, room, code);
    });
  }

  // ---------- ledger (internal) ----------
  // New transfers since the last scan. Game.market lists are newest first, so
  // walk from the front and stop at the cursor (last tick seen, plus the ids
  // already handled on that tick): each scan touches only new transfers.
  function fresh(list: Transaction[] | undefined, key: string): Transaction[] {
    const s = state(), c = s.cursor[key], out: Transaction[] = [];
    if (!list || !list.length) return out;
    const legacy = c ? null : s.seen;   // pre-cursor dedupe list, used once
    for (const tx of list) {
      if (c && tx.time < c.tick) break;
      if (c && tx.time === c.tick && c.ids.indexOf(tx.transactionId) >= 0) continue;
      if (legacy && legacy.indexOf(tx.transactionId) >= 0) continue;
      out.push(tx);
    }
    const top = list[0].time; let ids: string[] = [];
    for (let j = 0; j < list.length && list[j].time === top; j++) ids.push(list[j].transactionId);
    if (c && c.tick === top) ids = ids.concat(c.ids.filter(id => ids.indexOf(id) < 0));
    s.cursor[key] = { tick: top, ids };
    if (legacy) s.seen = [];
    return out;
  }

  // ---------- reconciling (internal) ----------
  // Each partner publishes its view of us (partners[<our name>]: sent, received).
  // Their sent should equal our received and their received our sent.
  function compare(name: string): Reconciliation | Err {
    const s = state(), p = s.partners[name], b = s.book[name], us = me();
    if (!p) return { error: 'unknown partner ' + name };
    const ours = { sent: Math.round(p.sentV), received: Math.round(p.recvV), net: Math.round(p.sentV - p.recvV) };
    const r: Reconciliation = { tick: Game.time, status: 'no book', ours };
    if (!b || b.error) { if (b && b.error) r.reason = b.error; return r; }
    const t = b.partners && us !== undefined ? b.partners[us] : undefined;
    r.bookAge = Game.time - (b.tick || b.seen || 0);
    if (!t) { r.status = 'not listed'; return r; }   // they don't (yet) trade with us
    r.theirs = { sent: Math.round(num(t.sent) || 0), received: Math.round(num(t.received) || 0), net: Math.round(num(t.net) || 0), limit: num(t.limit), rep: num(t.rep) };
    // diff > 0: we count more than they do.
    r.diff = { sent: ours.sent - r.theirs.received, received: ours.received - r.theirs.sent };
    r.status = r.diff.sent || r.diff.received ? 'differs' : 'agrees';
    return r;
  }

  // ---------- segments (segmentByTabTrade) ----------
  // Read one due partner per tick, publish every publishEvery ticks.
  function io(): void {
    const s = state(), cfg = settings(), seg = num(cfg.segment);
    const f = RawMemory.foreignSegment, a = s.asked;
    if (a) {
      if (f && f.id === seg && f.username === a.name) { self.ingest(a.name, f.data); delete s.asked; }
      else if (Game.time - a.tick >= 2) { self.ingest(a.name, null, 'no public segment ' + seg); delete s.asked; }
    }
    if (!s.asked) { const next = self.due()[0]; if (next) { RawMemory.setActiveForeignSegment(next, seg); s.asked = { name: next, tick: Game.time }; } }
    if (!published || Game.time - (s.publishedAt || 0) >= (num(cfg.publishEvery) || 20)) {
      if (RawMemory.segments[seg] === undefined) (opts.activate || ((id: number) => RawMemory.setActiveSegments([id])))(seg);
      else { RawMemory.segments[seg] = JSON.stringify(self.payload()); s.publishedAt = Game.time; published = true; }
    }
    if (!defaultSet) { RawMemory.setPublicSegments([seg]); RawMemory.setDefaultPublicSegment(seg); defaultSet = true; }
  }

  const self = {
    settings,

    // ---------- our orders ----------
    /** buy(resource, amount, bid, room): one bid per resource; sets the bid and that room's quantity (0 removes the room). */
    buy(resource: string, amount: number, bid: number, room: string): { buy: { [res: string]: BuyOrder | null } } | Err {
      if (typeof resource !== 'string' || !(num(bid) > 0) || typeof room !== 'string') return { error: 'buy(resource, amount, bid, room)' };
      const s = state(), o = s.buy[resource] || { bid: num(bid), rooms: {} };
      o.bid = num(bid);
      if (num(amount) > 0) o.rooms[room] = Math.floor(num(amount)); else delete o.rooms[room];
      noteBid(resource, o.bid, o.rooms);
      if (!Object.keys(o.rooms).length) { delete s.buy[resource]; return { buy: one<BuyOrder | null>(resource, null) }; }
      s.buy[resource] = o; return { buy: one<BuyOrder | null>(resource, o) };
    },
    /** sell(resource, amount, ask): deliver into bids at or above ask; amount caps the total (0 = no cap). */
    sell(resource: string, amount: number | null | undefined, ask: number): { sell: { [res: string]: SellOrder } } | Err {
      if (typeof resource !== 'string' || !(num(ask) > 0)) return { error: 'sell(resource, amount, ask)' };
      const o: SellOrder = { ask: num(ask) }; if (num(amount) > 0) o.qty = Math.floor(num(amount));
      state().sell[resource] = o; return { sell: one(resource, o) };
    },
    /** Change a bid or an ask. */
    setPrice(type: 'buy' | 'sell', resource: string, price: number): { [type: string]: { [res: string]: BuyOrder | SellOrder } } | Err {
      const s = state(), o: any = type === 'buy' ? s.buy[resource] : type === 'sell' ? s.sell[resource] : undefined;
      if (!o) return { error: 'no ' + type + ' order for ' + resource };
      if (!(num(price) > 0)) return { error: 'a positive price is required' };
      o[type === 'buy' ? 'bid' : 'ask'] = num(price); if (type === 'buy') noteBid(resource, o.bid, o.rooms);
      return one(type, one(resource, o));
    },
    /** setRoom(resource, room, qty): a bid's delivery room quantity; 0 removes the room. */
    setRoom(resource: string, room: string, qty: number) {
      const o = state().buy[resource]; if (!o) return { error: 'no buy order for ' + resource } as Err;
      return self.buy(resource, qty, o.bid, room);
    },
    /** setQty(resource, qty): an ask's total cap; 0 or null removes the cap. */
    setQty(resource: string, qty: number | null): { sell: { [res: string]: SellOrder } } | Err {
      const o = state().sell[resource]; if (!o) return { error: 'no sell order for ' + resource };
      if (num(qty) > 0) o.qty = Math.floor(num(qty)); else delete o.qty;
      return { sell: one(resource, o) };
    },
    /** replace('buy', res, {bid, rooms}) or replace('sell', res, {ask, qty}). */
    replace(type: 'buy' | 'sell', resource: string, block: Partial<BuyOrder> | Partial<SellOrder>) {
      const b: any = obj(block);
      if (type === 'buy') {
        const rooms = cleanRooms(b.rooms);
        if (!(num(b.bid) > 0) || !Object.keys(rooms).length) return { error: 'a buy block needs a bid and rooms' } as Err;
        const s = state(); s.buy[resource] = { bid: num(b.bid), rooms }; noteBid(resource, num(b.bid), rooms);
        return { buy: one(resource, s.buy[resource]) };
      }
      if (type === 'sell') return self.sell(resource, b.qty, b.ask);
      return { error: "type is 'buy' or 'sell'" } as Err;
    },
    cancel(type: 'buy' | 'sell', resource: string): { cancelled: boolean } | Err {
      if (type !== 'buy' && type !== 'sell') return { error: "type is 'buy' or 'sell'" };
      const s = state(), had = !!s[type][resource];
      if (had && type === 'buy') { const l = s.lastBid[resource]; if (l) { l.tick = Game.time; l.rooms = Object.assign({}, s.buy[resource].rooms); } }
      delete s[type][resource]; return { cancelled: had };
    },
    orders() { const s = state(); return { buy: s.buy, sell: s.sell }; },

    // ---------- partners ----------
    partners() { return state().partners; },
    /** limitOf(name): the partner's effective credit limit (base + earned trust, capped). */
    limitOf(name: string): number | Err { const p = state().partners[name]; return p ? limitOf(p) : { error: 'unknown partner ' + name }; },
    addPartner(name: string, limit?: number) { const p = partner(name, 'active'); if (p.status === 'new') p.status = 'active'; if (num(limit) >= 0) p.limit = num(limit); return one(name, p); },
    setPartner(name: string, fields: { limit?: number; status?: PartnerStatus } = {}): { [name: string]: Partner } | Err {
      const p = state().partners[name]; if (!p) return { error: 'unknown partner ' + name };
      if (fields.limit !== undefined) p.limit = num(fields.limit); if (fields.status !== undefined) p.status = fields.status;
      rate(p); return one(name, p);
    },
    setLimit(name: string, limit: number) { return self.setPartner(name, { limit }); },
    /** adjust(name, credits, note?): manual entry; positive = they owe us more, negative = we owe them more. */
    adjust(name: string, credits: number, note?: string): { [name: string]: Summary } | Err {
      const p = state().partners[name]; if (!p) return { error: 'unknown partner ' + name };
      const v = num(credits); if (!isFinite(v) || !v) return { error: 'credits must be a non-zero number' };
      if (v > 0) p.sentV += v; else p.recvV += -v;
      log(p, { tick: Game.time, dir: 'adjust', value: Math.round(v), note: String(note || '').slice(0, 60) });
      rate(p); return one(name, summary(p));
    },
    /** Recent bookings and adjustments for a partner (newest last). */
    ledger(name: string): LedgerEntry[] | Err { const p = state().partners[name]; return p ? (p.log || []) : { error: 'unknown partner ' + name }; },
    /** Book new transfers now and return every partner's balance. */
    update(): { [name: string]: Summary } {
      self.scan(); const s = state(), out: { [name: string]: Summary } = {};
      Object.keys(s.partners).forEach(n => { out[n] = summary(s.partners[n]); });
      return out;
    },
    removePartner(name: string) { const s = state(), had = !!s.partners[name]; delete s.partners[name]; delete s.book[name]; return { removed: had }; },
    /** discovery() shows it, discovery(room, resource, qty) sets it, discovery(null) clears it. */
    discovery(room?: string | null, resource?: string, qty?: number): { discovery: Discovery | null } | Err {
      if (room === undefined) return { discovery: discovery() };
      if (room === null) { state().discovery = null; return { discovery: null }; }
      if (typeof room !== 'string' || typeof resource !== 'string' || !(num(qty) > 0)) return { error: 'discovery(room, resource, qty)' };
      const d = { room, resource, qty: Math.floor(num(qty)) }; state().discovery = d; return { discovery: d };
    },

    // ---------- partners' books ----------
    /** Store what a partner published (raw segment string), or why nothing arrived. */
    ingest(name: string, data: string | null | undefined, error?: string): Book {
      const s = state(); let d: any = null; if (typeof data === 'string' && data.length <= MAX_RAW) { try { d = JSON.parse(data); } catch (e) { d = null; } }
      const b = parse(d);
      s.book[name] = b ? Object.assign(b, { seen: Game.time }) : { seen: Game.time, error: error || 'segment is not ' + TAG };
      return s.book[name];
    },
    /** Partners whose book is due for a read (oldest first). */
    due(): string[] {
      const s = state(), every = num(settings().refreshTicks) || 50, seen = (n: string) => (s.book[n] && s.book[n].seen) || -Infinity;
      return Object.keys(s.partners).filter(n => active(s.partners[n]) && !(Game.time - seen(n) < every)).sort((a, b) => seen(a) - seen(b));
    },
    /** Partners' asks (cheapest first) and bids (highest first, open qty per room). */
    quotes(resource: string): { asks: Ask[]; bids: Bid[] } {
      const s = state(), asks: Ask[] = [], bids: Bid[] = [];
      Object.keys(s.partners).forEach(name => {
        const b = s.book[name]; if (!b || b.error || !active(s.partners[name])) return;
        const age = Game.time - (b.seen || 0), sl = b.sell && b.sell[resource], by = b.buy && b.buy[resource];
        if (sl && num(sl.ask) > 0 && !(num(sl.qty) <= 0)) asks.push({ partner: name, ask: num(sl.ask), qty: num(sl.qty) > 0 ? num(sl.qty) : null, age });
        if (by && num(by.bid) > 0) {
          const rooms: Rooms = {}; Object.keys(obj(by.rooms)).forEach(r => { const q = open(name, resource, r); if (q > 0) rooms[r] = q; });
          if (Object.keys(rooms).length) bids.push({ partner: name, bid: num(by.bid), qty: sum(rooms), rooms, age });
        }
      });
      return { asks: asks.sort((a, b) => a.ask - b.ask), bids: bids.sort((a, b) => b.bid - a.bid) };
    },
    /** best(res, 'buy'): cheapest ask. best(res, 'sell'): highest bid to deliver into. */
    best(resource: string, type: 'buy' | 'sell'): Ask | Bid | null { const q = self.quotes(resource); return (type === 'sell' ? q.bids : q.asks)[0] || null; },

    // ---------- delivering ----------
    /** Deliver into a partner's bid now (their largest open room), regardless of our ask. */
    fill(name: string, resource: string, qty: number, fromRoom?: string): { queued: Action } | Err {
      const s = state(), p = s.partners[name], b = s.book[name], o = b && b.buy && b.buy[resource];
      if (!active(p)) return { error: name + ' is not an active partner' };
      if (!o || !(num(o.bid) > 0)) return { error: name + ' has no bid for ' + resource };
      const { room, q } = largestOpen(name, resource, o.rooms);
      const amount = Math.min(Math.floor(num(qty)), q); if (!(amount > 0) || !room) return { error: 'nothing open to fill' };
      return queue(name, resource, room, amount, num(o.bid), fromRoom, false);
    },
    /** Drop queued deliveries to a partner (optionally one resource). */
    cancelFill(name: string, resource?: string) {
      const s = state(), n = s.actions.length;
      s.actions = s.actions.filter(a => !(a.partner === name && (!resource || a.resource === resource)));
      return { cancelled: n - s.actions.length };
    },

    // ---------- ledger ----------
    /** Book partner transfers. Market fills and our own internal sends are skipped first. */
    scan(): void {
      const s = state(), us = me(), disc = discovery();
      fresh(Game.market.incomingTransactions, 'in').forEach(tx => {
        if (tx.order) return;
        const from = tx.sender && tx.sender.username; if (!from || from === us) return;
        const p = s.partners[from];
        if (!p) {
          const waiting = Object.keys(s.partners).filter(k => s.partners[k].status === 'new').length, cap = num(settings().maxApplicants);
          if (disc && tx.amount === disc.qty && tx.to === disc.room && tx.resourceType === disc.resource && waiting < (cap >= 0 ? cap : DEFAULTS.maxApplicants)) {
            const n = partner(from, 'new'); n.applied = tx.time; book(n, 'recv', tx, 0); }
          return;
        }
        const m = tx.description ? PARSE.exec(tx.description) : null; let value = 0;
        if (m && m[1] === tx.resourceType) {
          // A delivery into our bid: valued at the stated price, never above our
          // bid. A bid lowered or cancelled within LATE_BID ticks still honours
          // its higher price. Only the quantity still open in that room is
          // credited; anything beyond it, or to a room we did not bid for, books
          // at 0 (a gift, not debt repayment).
          const o = s.buy[tx.resourceType], last = s.lastBid[tx.resourceType], recent = !!last && Game.time - last.tick <= LATE_BID;
          let bid = o ? num(o.bid) : recent ? num(last.bid) : 0;
          if (last && last.peak && Game.time <= last.peak.until) bid = Math.max(bid, num(last.peak.bid) || 0);
          const rooms: Rooms = o ? o.rooms : recent ? (last.rooms = obj<number>(last.rooms)) : {}, openQty = Math.max(0, num(rooms[tx.to]) || 0);
          const credited = Math.min(tx.amount, openQty), price = Math.min(num(m[2]), bid);
          value = credited > 0 && price > 0 && isFinite(price) ? price * credited : 0;
          if (credited > 0) { rooms[tx.to] = openQty - credited; if (!rooms[tx.to]) delete rooms[tx.to]; }
          if (o && !Object.keys(o.rooms).length) { if (last) { last.tick = Game.time; last.rooms = {}; } delete s.buy[tx.resourceType]; }
        }
        book(p, 'recv', tx, value);
        if (value > 0 && opts.onReceipt) opts.onReceipt({ partner: from, resource: tx.resourceType, qty: tx.amount, price: value / tx.amount, value, room: tx.to, transactionId: tx.transactionId });
      });
      fresh(Game.market.outgoingTransactions, 'out').forEach(tx => {
        if (tx.order) return;
        const to = tx.recipient && tx.recipient.username, p = to && to !== us ? s.partners[to] : undefined; if (!p) return;
        const m = tx.description ? PARSE.exec(tx.description) : null;
        book(p, 'sent', tx, m && m[1] === tx.resourceType ? num(m[2]) * tx.amount : 0);
      });
      s.scanned = Game.time;
    },

    // ---------- reconciling ----------
    /** Compare one partner (or all) with their published view of us; reports saved in state.reconcile[name]. */
    reconcile(name?: string): { [name: string]: Reconciliation | Err } {
      const s = state(), names = name ? [name] : Object.keys(s.partners).filter(n => active(s.partners[n])), out: { [name: string]: Reconciliation | Err } = {};
      names.forEach(n => { const r = compare(n); if (!('error' in r)) s.reconcile[n] = r; out[n] = r; });
      s.reconciled = Game.time; return out;
    },
    /** Adopt the partner's view of our trades. Either side may concede to the other. */
    concede(name: string): { [name: string]: Reconciliation } | Err {
      const s = state(), p = s.partners[name], r = compare(name);
      if ('error' in r) return r;
      if (!r.theirs) return { error: 'nothing to concede to: ' + r.status };
      const before = Math.round(p.sentV - p.recvV);
      p.sentV = r.theirs.received; p.recvV = r.theirs.sent; rate(p);
      log(p, { tick: Game.time, dir: 'concede', value: p.net - before, note: 'matched ' + name + "'s ledger" });
      s.reconcile[name] = compare(name) as Reconciliation; return one(name, s.reconcile[name]);
    },

    // ---------- publishing ----------
    /** What we publish on our segment. */
    payload() {
      const s = state(), partners: { [name: string]: Summary } = {};
      Object.keys(s.partners).forEach(n => { const p = s.partners[n]; if (p.status !== 'blocked') partners[n] = summary(p); });
      const out: { proto: string; v: string; tick: number; buy: State['buy']; sell: State['sell']; partners: typeof partners; discovery?: Discovery } =
        { proto: PROTO, v: VERSION, tick: Game.time, buy: s.buy, sell: s.sell, partners };
      const d = discovery(); if (d) out.discovery = d;
      return out;
    },

    /** Call once per tick. */
    run(): void {
      const cfg = settings(); if (!cfg.enabled) return;
      const s = state();
      s.fills = s.fills.filter(f => Game.time - f.tick < FILL_TTL);
      if (opts.segmentByTabTrade !== false && opts.io !== 'host') io();
      const every = Math.max(1, num(cfg.scanEvery) || 5); if (Game.time - (s.scanned || 0) >= every) self.scan();
      const rec = num(cfg.reconcileEvery); if (rec > 0 && Game.time - (s.reconciled || 0) >= rec) self.reconcile();
      autoFill();
      if (s.actions.length) execute();
    },
  };
  return self;
}
