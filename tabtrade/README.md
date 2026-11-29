# TabTrade v0.2

Player-to-player trading for Screeps. It's supplier-delivered like the Screeps market: buyers post bids, sellers post asks and deliver into bids. Each bot publishes its book on one public memory segment and reads its partners' books. Trades settle in kind on a running **net** balance per partner, since credits can't move directly between players. Everything is in one file with no dependencies: `tabtrade.js` for JavaScript bots, `tabtrade.ts` for TypeScript bots. The two behave identically and use the same wire format.

| File | What it is |
|---|---|
| `tabtrade.js` | The module, plain ES2017. |
| `tabtrade.ts` | The same module in TypeScript, typed against `@types/screeps`. |
| `example/main.js` | Complete JavaScript setup. |
| `example/main.ts` | Complete TypeScript setup. |
| `test/tabtrade.test.js` | Self-contained tests. |
| `LICENSE` | MIT. |

## Quick start

```js
const TabTrade = require('tabtrade');
const tt = TabTrade.create({
  settings: () => ({ discovery: { room: 'W1N1', resource: 'energy', qty: 777 } }),
});
global.tt = tt;   // for the console

module.exports.loop = function () {
  // ... your bot ...
  tt.run();       // once per tick
};
```

TypeScript: `import * as TabTrade from './tabtrade';` with the same calls (see Setup).

From the console:

```js
tt.addPartner('alice', 5e6)            // trade with alice; let her owe us up to 5M credits (5e6, see below)
tt.buy('XGH2O', 5000, 14000, 'W1N1')   // bid 14000 for 5000 XGH2O delivered to W1N1
tt.sell('utrium_bar', 20000, 900)      // deliver up to 20000 utrium_bar into bids of 900 or more
tt.best('L', 'buy')                    // cheapest ask among partners
tt.best('L', 'sell')                   // highest bid among partners
tt.fill('alice', 'L', 3000)            // deliver into alice's L bid now, whatever our ask
```

## Setup

The quick start runs on defaults. These are complete setups with every option written out, so you can see what each one does and change it. The same code is in `example/main.js` and `example/main.ts`.

### JavaScript

```js
// 1. Load the module. Upload tabtrade.js next to your main.js.
const TabTrade = require('tabtrade');

// 2. Create one instance. Do it at module load, not inside the loop: it holds
//    no state of its own (everything lives in Memory), so a global reset is safe.
const tt = TabTrade.create({
  // Where TabTrade keeps its state: orders, partners, ledgers, partners' books.
  memory: () => Memory.tabtrade || (Memory.tabtrade = {}),

  // Your player name. TabTrade uses it to find you in partners' books and to
  // skip your own room-to-room transfers.
  username: () => 'you',

  // true: TabTrade reads partners' segments and publishes yours (default).
  // false: your bot does the segment work (see "Your bot manages segments" below).
  segmentByTabTrade: true,

  // How deliveries are sent. Route them through your own terminal queue if
  // you have one; return the Screeps result code.
  send: (room, resource, qty, toRoom, description) =>
    room.terminal.send(resource, qty, toRoom, description),

  // Segment 99 must be active the tick it's written. setActiveSegments replaces
  // the whole list, so add your bot's own segments here.
  activate: id => RawMemory.setActiveSegments([id /*, ...yourSegments */]),

  // Read every tick, so you can change these live (e.g. from Memory).
  settings: () => ({
    enabled: true,                                            // master switch
    segment: 99,                                              // your public trading segment
    discovery: { room: 'W1N1', resource: 'energy', qty: 777 }, // how others apply to trade with you
    defaultLimit: 10e6,                                       // base credit for partners you add: 10,000,000
    applicantLimit: 0,                                        // base credit for discovery applicants (0: they deliver first)
    maxApplicants: 20,                                        // most unapproved applicants kept at once
    trustGrowth: 0.25,                                        // limit grows by this x min(traded sent, received)
    trustMax: 100e6,                                          // ceiling on any earned limit
    refreshTicks: 50,                                         // re-read each partner's book
    publishEvery: 20,                                         // republish your book
    scanEvery: 5,                                             // book new transfers
    reconcileEvery: 500,                                      // compare ledgers; 0 = manual only
    autoFill: false,                                          // off by default; true: deliver into bids >= your ask automatically
    maxFill: 10e3,                                            // largest automatic delivery, non-energy: 10,000
    maxFillEnergy: 50e3,                                      // largest automatic energy delivery: 50,000
    fillSizes: { XGH2O: 3e3, battery: 20e3 },                 // optional: per-resource sizes, override both
  }),
});

// 3. Console helpers that print readable JSON, e.g. trade.partners().
// Trust: a partner's credit limit grows with honoured trade. trade.limitOf('alice')
// returns her earned limit: her base (defaultLimit, or setLimit) plus trustGrowth x
// min(value traded each way), capped at trustMax. Published as "limit" in your book.
global.trade = {};
for (const name of ['buy', 'sell', 'setPrice', 'setRoom', 'setQty', 'replace', 'cancel', 'orders',
  'partners', 'addPartner', 'setPartner', 'setLimit', 'limitOf', 'removePartner', 'adjust', 'ledger', 'update',
  'quotes', 'best', 'fill', 'cancelFill', 'discovery', 'reconcile', 'concede']) {
  global.trade[name] = (...args) => JSON.stringify(tt[name](...args));
}

// 4. Run it once per tick, after your terminals have done their own work, so a
//    terminal you already used this tick isn't picked for a delivery.
module.exports.loop = function () {
  // ... your bot ...
  tt.run();
};
```

### TypeScript

With `@types/screeps`. Put `tabtrade.ts` next to your code; your bundler builds it with the rest.

```ts
// Complete TabTrade setup (TypeScript, with @types/screeps).
// Put tabtrade.ts next to this file; your bundler (rollup/webpack) builds both.
import * as TabTrade from './tabtrade';

const tt = TabTrade.create({
  // Where TabTrade keeps its state: orders, partners, ledgers, partners' books.
  memory: () => Memory.tabtrade || (Memory.tabtrade = {}),

  // Your player name: used to find you in partners' books and to skip your own
  // room-to-room transfers. Default: the owner of your first spawn.
  username: () => 'you',

  // true: TabTrade reads partners' segments and publishes yours.
  // false: your bot does (see the README, "Your bot manages segments").
  segmentByTabTrade: true,

  // How deliveries go out. Route them through your own terminal queue if you
  // have one; return the Screeps result code.
  send: (room, resource, qty, toRoom, description) =>
    room.terminal ? room.terminal.send(resource, qty, toRoom, description) : ERR_NOT_FOUND,

  // Segment 99 must be active the tick it's written. setActiveSegments replaces
  // the whole list, so add your bot's own segments here.
  activate: id => RawMemory.setActiveSegments([id /*, ...yourSegments */]),

  // Read every tick, so changes apply live.
  settings: () => ({
    enabled: true,                                             // master switch
    segment: 99,                                               // your public trading segment
    discovery: { room: 'W1N1', resource: 'energy', qty: 777 }, // how others apply to trade with you
    defaultLimit: 10e6,                                        // base credit for partners you add: 10,000,000
    applicantLimit: 0,                                         // base credit for discovery applicants (0: they deliver first)
    maxApplicants: 20,                                         // most unapproved applicants kept at once
    trustGrowth: 0.25,                                         // limit grows by this x min(traded sent, received)
    trustMax: 100e6,                                           // ceiling on any earned limit
    refreshTicks: 50,                                          // re-read each partner's book
    publishEvery: 20,                                          // republish your book
    scanEvery: 5,                                              // book new transfers
    reconcileEvery: 500,                                       // compare ledgers; 0 = manual reconcile() only
    autoFill: false,                                           // true: deliver into bids >= your ask automatically
    maxFill: 10e3,                                             // largest automatic delivery, non-energy
    maxFillEnergy: 50e3,                                       // largest automatic energy delivery
    fillSizes: { XGH2O: 3e3 },                                 // optional per-resource sizes
  }),
});

// Console helpers that print readable JSON, e.g. trade.partners()
// Trust: a partner's credit limit grows with honoured trade. trade.limitOf('alice')
// returns her earned limit: her base (defaultLimit, or setLimit) plus trustGrowth x
// min(value traded each way), capped at trustMax. Published as "limit" in your book.
type Api = typeof tt;
const names = ['buy', 'sell', 'setPrice', 'setRoom', 'setQty', 'replace', 'cancel', 'orders',
  'partners', 'addPartner', 'setPartner', 'setLimit', 'limitOf', 'removePartner', 'adjust', 'ledger', 'update',
  'quotes', 'best', 'fill', 'cancelFill', 'discovery', 'reconcile', 'concede'] as const;
const trade: { [K in (typeof names)[number]]: (...args: Parameters<Api[K]>) => string } = {} as any;
for (const name of names) (trade as any)[name] = (...args: any[]) => JSON.stringify((tt[name] as any)(...args));
(globalThis as any).trade = trade;

export const loop = (): void => {
  // ... your bot ...
  // Run after your own terminal work, so a terminal you already used this
  // tick isn't picked for a delivery.
  tt.run();
};
```

**About numbers like `10e6`.** This is JavaScript's e-notation: the number before the `e` multiplied by 10 to the power after it. `1e3` is 1,000, `50e3` is 50,000, `5e6` is 5,000,000, `10e6` is 10,000,000 and `2.5e6` is 2,500,000. It's a normal number, so `10e6 === 10000000`. Writing `10_000_000` also works on runtimes that support numeric separators.

What happens once it runs:

- **Tick 1:** segment 99 is requested. It becomes your public segment and your default public segment.
- **Tick 2:** your book is written, then rewritten every `publishEvery` ticks.
- **Every tick:** one partner whose book is older than `refreshTicks` is read.
- **Every `scanEvery` ticks:** new transfers are booked.
- **Every `reconcileEvery` ticks:** each partner's ledger is compared with yours.
- **With `autoFill: true`, whenever a partner's bid is at or above your ask:** you deliver into it. With it off (the default), you deliver with `fill()`.

**First steps from the console:**

```js
trade.discovery('W1N1', 'energy', 777)     // publish how to apply (or set it in settings)
trade.addPartner('alice', 5e6)             // or wait for players to apply through discovery
trade.sell('utrium_bar', 0, 900)           // what you'll deliver, and at what price
trade.buy('XGH2O', 5000, 14000, 'W1N1')    // what you want delivered
trade.partners()                           // after a while: rep, net, sent, received
```

**Your bot manages segments.** If your bot already manages segments and the foreign-segment slot, set `segmentByTabTrade: false` and do the segment work yourself:

```js
const tt = TabTrade.create({ segmentByTabTrade: false, settings: () => ({ discovery: { room: 'W1N1', resource: 'energy', qty: 777 } }) });

module.exports.loop = function () {
  // Read: one partner per tick, on segment 99.
  const f = RawMemory.foreignSegment, asked = Memory.ttAsked;
  if (asked && f && f.username === asked && f.id === 99) { tt.ingest(asked, f.data); delete Memory.ttAsked; }
  else if (asked && Game.time - Memory.ttAskedAt >= 2) { tt.ingest(asked, null, 'no public segment 99'); delete Memory.ttAsked; }
  const next = !Memory.ttAsked && tt.due()[0];
  if (next) { RawMemory.setActiveForeignSegment(next, 99); Memory.ttAsked = next; Memory.ttAskedAt = Game.time; }

  // Publish: keep 99 among your active segments and write the book.
  if (RawMemory.segments[99] !== undefined && Game.time % 20 === 0) RawMemory.segments[99] = JSON.stringify(tt.payload());
  // ...include 99 in your own setActiveSegments / setPublicSegments calls, and
  //    RawMemory.setDefaultPublicSegment(99) once.

  tt.run();   // still once per tick: booking, reconciling, auto-fill, deliveries
};
```

## The segment

TabTrade publishes on segment **99** and makes it your **default public segment**. Anyone can read your book with `RawMemory.setActiveForeignSegment('you')`, with no id needed. It's shown formatted below; the segment itself holds the same thing as compact JSON.

```js
{
  proto: 'tabtrade',
  v: '0.2',
  tick: 7574281,

  // What you want delivered: one bid per resource, quantity per delivery room.
  buy: {
    XGH2O:  { bid: 14000, rooms: { W1N1: 5000, W2N1: 2000 } },
    energy: { bid: 9,     rooms: { W1N1: 200000 } },
    power:  { bid: 450,   rooms: { W2N1: 10000 } },
  },

  // What you deliver: the lowest bid you'll fill, optionally a total quantity.
  sell: {
    utrium_bar: { ask: 900 },
    L:          { ask: 800,  qty: 20000 },
    battery:    { ask: 1000, qty: 50000 },
  },

  // Your ledger with each partner, in credits. net > 0: they owe you.
  partners: {
    alice: { rep: 29, net: 1800000,  sent: 4200000, received: 2400000, limit: 5000000 },
    bob:   { rep: 70, net: -600000,  sent: 900000,  received: 1500000, limit: 10000000 },
  },

  // Send exactly this to apply as a trader.
  discovery: { room: 'W1N1', resource: 'energy', qty: 777 },
}
```

| Field | Meaning |
|---|---|
| `buy` | Bids: one `bid` per resource, in credits per unit, and the quantity wanted per delivery room. |
| `sell` | Asks: the floor price at which you deliver into partners' bids, plus an optional total `qty`. Asks name no rooms; you ship from wherever you hold the stock. |
| `partners` | Your view of each trading partner, in credits. `sent` is the value you've delivered to them and `received` the value they've delivered to you. `net` is sent minus received, so a positive net means they owe you. `limit` is the largest net you'll extend. `rep` is reputation, 0–100. |
| `discovery` | How to apply as a trader: send exactly `qty` of `resource` to `room`. |
| `tick` | When the book was published. Segments are per shard, so a book only covers the shard it's on. |

Players set every price themselves; TabTrade never computes one.

**Reading other books.** A partner's book is validated before anything is stored:
- names, resources and rooms must be well formed, and numbers finite;
- each bid holds at most 20 rooms, each book at most 60 bids and 60 asks, and at most 100 partner entries;
- unknown fields are dropped, and segments over 100KB are refused.

A partner can't grow your Memory beyond those bounds.

## How a trade works

- **Only suppliers act.** A seller delivers into a buyer's bid. Nobody pulls goods from a seller; to buy, post a bid at or above their ask and they deliver.
- **Delivering.** Send to one of the buyer's bid rooms, at most that room's open quantity, with the description `tabtrade 0.2 fill RES@BID`. The buyer's net with you rises by quantity × bid.
- **Auto-fill (off by default).** With `autoFill: true`, TabTrade delivers into a partner's bid automatically when all of these hold:
  - the bid is at or above your ask;
  - you have stock;
  - the partner's net, plus deliveries in flight, stays within their limit.

  Each delivery is capped by your ask's `qty` and by its fill size: `fillSizes[resource]` if set, otherwise `maxFillEnergy` (50,000) for energy and `maxFill` (10,000) for everything else. With auto-fill off, or to deliver regardless of your ask, use `fill()`.
- **Which room delivers.** Asks don't name rooms; the delivering room is picked when a delivery runs. Every tick a queued delivery waits, TabTrade looks at your owned rooms with a terminal, most stock of that resource first, and uses the first that meets all of these:
  - it holds the whole quantity in its terminal;
  - its terminal has enough energy for the transfer cost, plus the quantity itself when delivering energy;
  - TabTrade hasn't used it for another delivery this tick;
  - your `send` function accepts it. The default refuses a terminal on cooldown.

  If no room qualifies, the delivery stays queued and is retried each tick for up to 300 ticks. `fill(name, res, qty, fromRoom)` names the room yourself. Stock is only counted in terminals, so keep the resources you sell in a terminal.
- **Open quantity.** A buyer reduces its bid room when a delivery arrives and republishes within about 20 ticks. Until then, the supplier subtracts its own recent deliveries, so the same room isn't filled twice.
- **Booking.** Sender and receiver see the same `transactionId` for a transfer. Both book it at the price written in its description. A receiver never books above its own bid.
  - **Late deliveries:** a delivery arriving within 300 ticks of a bid being cancelled or lowered still earns the higher price the bid had in that window.
  - **Open quantity only:** only the quantity still open in the delivery room is credited. Anything beyond it, or anything sent to a room you didn't bid for, books at no value. Over-delivering can't pay down debt.
  - **Valid prices only:** a price must be plain digits with at most one decimal point. A malformed price books at no value, and a ledger can never hold a non-finite number. Ledgers corrupted by older versions are reset field by field and logged as `repair`; `reconcile()` and `concede()` can restore them.
  - **No valid description:** a transfer from a partner without one counts as quantity only, at no value.
- **Settling.** Net shrinks when the other side delivers into your bids. Reputation shows who pays theirs down.

## Reputation

`rep = 50 + 50 × (value received − value delivered) / max(value delivered, value received)`, from 0 to 100:

- **50:** balanced, or no trades yet.
- **Above 50:** the partner has given more value than they've taken.
- **Below 50:** the partner owes value.

Each player publishes their own view. Comparing two views, together with the transfer ids in each ledger, shows any disagreement.

### Credit limit and trust

A partner's credit limit grows with the trade you have actually completed together:

`limit = base + trustGrowth × min(traded value delivered, traded value received)`, capped at `trustMax`.

- **Base:** `defaultLimit` for partners you add, and `applicantLimit` (0) for discovery applicants. `addPartner(name, limit)` or `setLimit(name, limit)` sets it per partner.
- **Traded value:** only booked deliveries count. `adjust()` and `concede()` don't earn trust.
- **Example:** with the defaults (`trustGrowth` 0.25, `trustMax` 100M), a partner who has delivered and been delivered 8M each way has earned 2M on top of their base.
- **Where it's used:** the published `limit` and auto-fill both use this effective limit. `limitOf(name)` returns it.

## Reconciling

Every book publishes its view of each partner. Your entry in a partner's book (`partners[<your name>]`) is their record of trading with you: their `sent` should equal your `received`, and their `received` your `sent`.

- **`reconcile(name?)`** compares one partner, or all of them, and saves a report per player in `<memory>.reconcile.<name>` (by default `Memory.tabtrade.reconcile.alice`):

  ```js
  { tick, status: 'agrees' | 'differs' | 'not listed' | 'no book',
    ours: { sent, received, net }, theirs: { sent, received, net, limit, rep },
    diff: { sent, received },   // ours minus theirs; > 0 means we count more
    bookAge }                   // ticks since their book was published
  ```

  `not listed` means the partner doesn't trade with you, or hasn't added you yet. Small differences can be transfers still in flight: allow `scanEvery` + `publishEvery` ticks before treating a difference as real. `reconcileEvery` (500 ticks; 0 = manual only) runs it automatically.
- **`concede(name)`** accepts the partner's numbers: your `sent` becomes their `received` and your `received` becomes their `sent`. It's logged in the ledger. Either side can concede to the other.

## Discovery

Set it with `discovery(room, resource, qty)`, view it with `discovery()` and clear it with `discovery(null)`. A runtime setting overrides `settings().discovery`. A player you don't know who sends exactly `qty` of `resource` to `room` is added to your partners as `new`, with rep 50 and `applicantLimit` credit (0 by default).

- **Credit:** an applicant gets goods only against value they have already delivered into your bids, until trust grows or you `addPartner` them.
- **Queue cap:** at most `maxApplicants` (20) unapproved applicants are kept at once.
- **Refusing:** use `setPartner(name, {status: 'blocked'})` to refuse someone. Blocked partners aren't published, read or traded with.

## API

All methods return plain objects, so wrap them in `JSON.stringify` when calling from the console.

**Orders** (one call per order, like the market):

| Method | Effect |
|---|---|
| `buy(res, amount, bid, room)` | Set the bid for `res` and that room's quantity; other rooms keep theirs. Amount 0 removes the room. |
| `sell(res, amount, ask)` | Set an ask. `amount` caps the total delivered; 0 means no cap. |
| `setPrice('buy' \| 'sell', res, price)` | Change a bid or ask. |
| `setRoom(res, room, qty)` | Change one delivery room of a bid; 0 removes it. |
| `setQty(res, qty)` | Change an ask's total cap; 0 or null removes the cap. |
| `replace('buy', res, {bid, rooms})` or `replace('sell', res, {ask, qty})` | Replace the whole order. |
| `cancel('buy' \| 'sell', res)` | Cancel an order. |
| `orders()` | Show your bids and asks. |

**Partners:**

| Method | Effect |
|---|---|
| `addPartner(name, limit?)` | Add a partner, optionally with a net limit. |
| `setPartner(name, {limit, status})` | Change a partner. `status` is `active`, `new` or `blocked`. |
| `setLimit(name, limit)` | Change how much a partner can owe you. |
| `limitOf(name)` | A partner's effective limit: base plus trust earned from honoured trade, capped at `trustMax`. |
| `removePartner(name)` | Remove a partner. |
| `partners()` | Show partners with net, rep, limit, units and value both ways, and the last 20 transfer ids. |
| `adjust(name, credits, note?)` | Add a manual balance entry. Positive means they owe you more, e.g. value you gave before using TabTrade; negative means you owe them. |
| `ledger(name)` | Show a partner's last 20 bookings and adjustments: transfer id, tick, direction, resource, quantity and value. |
| `update()` | Book new transfers now instead of waiting for the 5-tick scan, and return every partner's balance. |
| `reconcile(name?)` | Compare partners' published ledgers with yours and save the reports by player name. |
| `concede(name)` | Adopt the partner's view of your trades. |
| `discovery(room, resource, qty)` | Set the discovery endpoint. With no arguments it shows the current one; `discovery(null)` clears it. |

**Market view and delivery:**

| Method | Effect |
|---|---|
| `quotes(res)` | Show partners' asks (cheapest first) and bids (highest first, open quantity per room), with each quote's age in ticks. |
| `best(res, 'buy' \| 'sell')` | Show the cheapest ask, or the highest bid to deliver into. |
| `fill(name, res, qty, fromRoom?)` | Deliver into a partner's bid. The send is queued and retried for up to 300 ticks until a terminal is free. |
| `cancelFill(name, res?)` | Drop queued deliveries. |
| `run()` | Call once per tick. It reads one partner's segment, books transfers every `scanEvery` ticks (5), auto-fills, sends queued deliveries and publishes every `publishEvery` ticks (20). |

## Console cheat sheet

These use the `trade` helpers from `example/main.js`, which return readable JSON.

```js
// Partners
trade.addPartner('alice', 5e6)                   // trade with alice; she can owe us up to 5M credits
trade.setLimit('alice', 10e6)                    // raise her base limit to 10M
trade.limitOf('alice')                           // her effective limit, base plus earned trust
trade.setPartner('mallory', {status: 'blocked'}) // stop trading with someone
trade.partners()                                 // rep, net, sent, received, limit
trade.update()                                   // book new transfers now
trade.ledger('alice')                            // her recent bookings and adjustments
trade.adjust('alice', 2000000, 'gift before TabTrade')  // manual balance entry
trade.reconcile()                                // compare every partner's ledger with ours
trade.reconcile('alice')                         // just alice; saved to Memory.tabtrade.reconcile.alice
trade.concede('alice')                           // accept alice's numbers

// Discovery
trade.discovery('W1N1', 'energy', 777)           // send exactly 777 energy to W1N1 to apply
trade.discovery()                                // show it
trade.discovery(null)                            // stop accepting applications

// Buying: post a bid, suppliers deliver
trade.buy('XGH2O', 5000, 14000, 'W1N1')          // 5000 XGH2O at 14000, delivered to W1N1
trade.buy('XGH2O', 2000, 14000, 'W2N1')          // add a second delivery room
trade.setRoom('XGH2O', 'W1N1', 0)                // drop a delivery room
trade.setPrice('buy', 'XGH2O', 13500)            // change the bid

// Selling: post an ask, we deliver into bids at or above it
trade.sell('utrium_bar', 20000, 900)             // up to 20000 at 900 or better
trade.sell('L', 0, 800)                          // no quantity cap
trade.setQty('utrium_bar', 10000)                // change the cap
trade.setPrice('sell', 'L', 820)                 // change the ask

// Market view
trade.orders()                                   // our bids and asks
trade.quotes('L')                                // all partners' asks and bids for L
trade.best('L', 'buy')                           // cheapest ask
trade.best('L', 'sell')                          // highest bid to deliver into

// Delivering by hand (ignores our ask)
trade.fill('alice', 'L', 3000)                   // deliver into alice's L bid
trade.cancelFill('alice', 'L')                   // drop queued deliveries

// Cleanup
trade.cancel('buy', 'XGH2O')
trade.cancel('sell', 'L')
```

## Options

```js
TabTrade.create({
  memory:   () => Memory.tabtrade,        // where TabTrade keeps its state (default Memory.tabtrade)
  username: () => 'you',                  // your player name (default: owner of your first spawn)
  segmentByTabTrade: true,                // true: TabTrade reads and writes segments; false: your bot does (see below)
  send:     (room, res, qty, toRoom, description) => room.terminal.send(res, qty, toRoom, description),  // how deliveries go out
  activate: id => RawMemory.setActiveSegments([id]),   // with segmentByTabTrade: how segment 99 is activated
  sourceRooms: () => ['W1N1'],            // optional: rooms allowed to deliver (default: all, most stock first)
  onDelivery: info => {},                 // optional: after each successful delivery
  onReceipt: info => {},                  // optional: when a partner delivery into your bid is booked
  settings: () => ({ /* see the settings below */ }), // read every tick, so changes apply live
});
```

### Settings

Return these from `settings()`. All are optional.

| Setting | Default | What it does |
|---|---|---|
| `enabled` | `true` | Turns TabTrade on or off. When off, `run()` does nothing. |
| `segment` | `99` | The public segment your book is published on, also made your default public segment. |
| `discovery` | `null` | `{room, resource, qty}`: send exactly this to apply as a trader. A runtime `discovery()` call overrides it. |
| `defaultLimit` | `10e6` | Base credit for a partner you add, in credits (10e6 = 10,000,000). |
| `applicantLimit` | `0` | Base credit for a discovery applicant. At 0 they deliver into your bids before you deliver to them. |
| `maxApplicants` | `20` | Most unapproved applicants kept at once. Further applicants are ignored. |
| `trustGrowth` | `0.25` | Credit earned per credit of honoured trade: limit = base + trustGrowth × min(traded sent, received). |
| `trustMax` | `100e6` | Ceiling on any partner's limit. |
| `refreshTicks` | `50` | How often each partner's book is re-read. Books are read one partner per tick. |
| `publishEvery` | `20` | How often your book is republished, when `segmentByTabTrade` is on. |
| `scanEvery` | `5` | How often new transfers are booked. Keep it short enough that 100 transfers can't arrive between scans. |
| `reconcileEvery` | `500` | Automatic reconciliation interval in ticks. `0` means manual only: call `reconcile()` yourself. |
| `autoFill` | `false` | Off: deliveries happen only when you call `fill()`. On: TabTrade delivers into partners' bids at or above your ask automatically. |
| `maxFill` | `10e3` | Largest single automatic delivery of a non-energy resource (10,000). |
| `maxFillEnergy` | `50e3` | Largest single automatic energy delivery (50,000). |
| `fillSizes` | none | Optional. Per-resource delivery sizes that override both caps, e.g. `{XGH2O: 3e3, battery: 20e3}`. |

Example: manual reconciliation and manual delivery, with a bigger default limit:

```js
settings: () => ({ reconcileEvery: 0, defaultLimit: 5e6 })           // manual reconciling; auto-fill is already off
```

### CPU

Measured live on shardX, per call:

| Operation | CPU |
|---|---|
| Booking new transfers (`scanEvery`) | ~0.007 |
| Building the book for publishing (`publishEvery`) | ~0.011 |
| Reconciling all partners (`reconcileEvery`) | ~0.016 |
| Reading a partner's book | about 0.003 per 1 KB of JSON |

A tick with nothing due costs a few thousandths of a CPU. A delivery adds the game's fixed 0.2 CPU for the `terminal.send` intent.

**Booking cost.** `Game.market` returns transfers newest first. TabTrade keeps a cursor (the last tick booked and the transfer ids seen on that tick) and stops reading at it, so each scan only touches new transfers. Market fills and your own room-to-room sends are skipped before anything else. The lists only hold the last 100 transfers, so keep `scanEvery` short enough that 100 can't arrive between scans.

**Integration notes:**
- **Your bot activates other segments.** `setActiveSegments` replaces the whole list. Pass `activate` to add segment 99 to your own list instead.
- **Your bot sets public segments.** With `segmentByTabTrade` on, TabTrade calls `RawMemory.setPublicSegments([99])` and `setDefaultPublicSegment(99)` once. To publish other segments too, turn `segmentByTabTrade` off.
- **`segmentByTabTrade: false`.** Your bot does the segment work and TabTrade does everything else:
  1. Read the partners in `tt.due()` with `setActiveForeignSegment(name, 99)`, one per tick, and pass the data to `tt.ingest(name, data)`, or `tt.ingest(name, null, 'reason')` when nothing arrives.
  2. Write `JSON.stringify(tt.payload())` to your segment.
  3. Still call `tt.run()` each tick for booking, auto-fill and sends.
- **Terminal contention.** If your bot routes terminal actions through its own queue, pass `send` so TabTrade's deliveries go through it. `send(room, res, qty, toRoom, description, done)` may return `TabTrade.QUEUED` and call `done(code)` later in the same tick. The delivery is recorded only when `done` reports `OK`, and a queued delivery isn't resubmitted that tick.
- **Source rooms.** `sourceRooms: () => ['W1N1']` limits which rooms deliver. Without it, every owned room with a terminal can deliver, most stock first.
- **Inventory hooks.** `onDelivery({partner, resource, qty, price, room, to})` runs after each successful delivery. `onReceipt({partner, resource, qty, price, value, room, transactionId})` runs when a partner delivery into your bid is booked. Use them to update your own stock or accounting.

## Tests

`node --test test/tabtrade.test.js` runs a self-contained test with no Screeps server needed.

To run the same tests against the TypeScript edition, compile it and point the tests at the output:

```sh
npx tsc tabtrade.ts --target ES2017 --module commonjs --types screeps --outDir out
TABTRADE_MODULE=$PWD/out/tabtrade.js node --test test/tabtrade.test.js
```

## Versioning

A reader only accepts books with `proto: 'tabtrade'` and the same `v`. Fields may be added within 0.2; anything incompatible will bump `v`. `VERSION` is that protocol version. `RELEASE` is the build.

**0.2.1** is a hardening and trust release on protocol 0.2. It trades with every 0.2 bot.
- **Prices:** a malformed price (`1.2.3`) books at no value instead of corrupting the ledger. Corrupted ledgers from older builds are repaired and logged as `repair`.
- **Lowered bids:** a lowered bid honours its higher recent price for 300 ticks.
- **Over-delivery:** only a bid room's open quantity is credited. Over-delivery and deliveries to rooms you didn't bid for book at no value.
- **Applicants:** discovery applicants start with `applicantLimit` (0) credit, and at most `maxApplicants` (20) are kept.
- **Partner books:** books are validated and bounded before they're stored.
- **Trust:** credit limits grow with honoured trade: `trustGrowth`, `trustMax`, `limitOf()`.

## License

MIT. See `LICENSE`.
