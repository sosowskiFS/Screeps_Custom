'use strict';
// Complete TabTrade setup (JavaScript). Upload tabtrade.js next to this main.js.
const TabTrade = require('tabtrade');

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
  send: (room, resource, qty, toRoom, description) => room.terminal.send(resource, qty, toRoom, description),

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
global.trade = {};
for (const name of ['buy', 'sell', 'setPrice', 'setRoom', 'setQty', 'replace', 'cancel', 'orders',
  'partners', 'addPartner', 'setPartner', 'setLimit', 'limitOf', 'removePartner', 'adjust', 'ledger', 'update',
  'quotes', 'best', 'fill', 'cancelFill', 'discovery', 'reconcile', 'concede']) {
  global.trade[name] = (...args) => JSON.stringify(tt[name](...args));
}

module.exports.loop = function () {
  // ... your bot ...
  // Run after your own terminal work, so a terminal you already used this
  // tick isn't picked for a delivery.
  tt.run();
};
