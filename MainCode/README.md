# Screeps framework

This is a flat CommonJS Screeps World project. Upload **all root-level `.js` files together**, including the new `runtime.*`, `system.*`, `config.*`, and role modules. No bundler, package installation, or Memory wipe is needed. `tests/` and `tools/` are local development files, not game modules.

## Where to make changes

| Responsibility | Module |
| --- | --- |
| Tick order and phase registration | `main.js` |
| Role aliases, CPU throttling and fallback selection | `creep.registry.js` |
| Creep and power-creep execution | `system.creeps.js` |
| Mature-room hauling and mineral harvesting | `creep.mule.js`, `creep.distributor.js`, `creep.mineralMiner.js` |
| Shared energy actions, road placement, travel cleanup | `creep.logistics.js`, `creep.movement.js` |
| Room economy and maintenance | `system.rooms.js` |
| Towers, hostile detection, ramparts | `system.defense.js`, `tower.Operate.js` |
| Spawn sequencing, commands and population census | `system.spawning.js` |
| Spawn reservations and shared energy accounting | `spawn.state.js` |
| Spawn bodies and staffing policies | Existing `spawn.Build*` modules |
| Links, labs, power processing, factories and nukers | `system.industry.js` |
| Reaction planning (what each room's labs make) | `system.labs.js` |
| Observers and remote opportunity detection | `system.observers.js` |
| Market policy and room trading | `system.market.js`, `market.FindBuyers.js` |
| Flags and periodic empire state | `system.flags.js`, `system.state.js` |
| Base layout planning and building | `base.planner.js` (pure planner), `base.builder.js` (Memory, sites, visuals), `base.migrate.js` (moving established rooms onto it) |
| Construction scheduling and extension roads | `system.construction.js` |
| Visuals and CPU measurements | `system.visuals.js`, `runtime.metrics.js` |
| Memory initialization and shared tick queries | `runtime.memory.js`, `runtime.cache.js` |

Add a role module with `run(creep)`, register its existing/new priority names in `creep.registry.js`, and add its spawning policy to the appropriate spawn module. Aliases such as `NearDeath` remain explicit. Add empire work as a named phase in `main.js`; phase order matters because defense, room management, spawning and role execution share decisions. Room management remains at its original point in spawn traversal.

## Tick efficiency and cache contracts

- `runtime.cache.find(room, FIND_*, options)` shares a tick snapshot and indexes object-style `structureType` filters. Results are independent arrays, so sorting or splicing one query cannot corrupt another. Function filters are reevaluated on every call, including mutable creep-memory predicates. Construction-site queries stay native to preserve reads after planner mutations.
- `homeCreeps(roomName)` builds one empire index on demand during spawning. It includes remote and spawning creeps. Treat its arrays as read-only. Use it **before role execution**, since roles may change home assignments.
- Market searches request `{ resourceType, type }` from the engine, then apply the original price, distance, energy and filled-order restrictions. Raw orders are shared only within the current tick; filtered results are independent. Screeps documents this indexed API as the fast alternative to callback-only queries: [market API](https://docs.screeps.com/api/#Game.market.getAllOrders).
- Traveler retains structure matrices and primitive topology records across ticks. It checks positions, types, ownership, public-rampart state and construction sites before reuse. Creep matrices remain tick-local; callbacks and obstacle overlays clone base matrices. Unused topology entries expire during periodic cleanup. Do not mutate a matrix returned by `getStructureMatrix` directly; clone it first.
- Live room-creep lists live in the heap, never in persistent Memory. No private `RawMemory._parsed` memory hack is used. Durable configuration and creep state keep their existing names.
- Population census runs only when a spawn can act. Empty structure lists are valid results. Tower road repair selects the first lowest-hit target once per room instead of sorting for each tower. Extension-road generation builds occupancy and adjacency grids once and preserves the original x/y placement order and site-cap exit.
- Production recipes load once per global reset. Shared movement helpers replace duplicate worker/lab-worker implementations.

Room structure lists refresh every 50 ticks, including rooms with no links; missing lists rebuild immediately. Empty observer lists refresh every 50 ticks, while established observers retain the 5,000-tick refresh. These replace every-tick empty-list scans, so newly built structures in previously empty rooms can take up to 49 ticks to be discovered. The `resetLinks` flag still forces rebuilding. Existing creep priorities, body policies, economic thresholds, combat decisions, remote throttles, and other operation schedules are retained.

Initialization now works on a fresh Memory and preserves observer pointers across global resets. Scratch spawn accounting resets at tick start so CPU interruption cannot carry a stale room energy budget into the next tick. A power-creep-only attack no longer dereferences a nonexistent ordinary hostile. These are explicit robustness fixes.

## Creep CPU settings

Every successful creep action, including `creep.say`, is billed (~0.2 CPU). To keep creep CPU low, these cosmetic features are **off by default**:

```js
// Decorative/status speech (upgrader emotes, guard idles, lab-worker debug codes, ✖️ throttle marks):
Memory.settings = Object.assign(Memory.settings || {}, { creepSpeech: true });
// Traveler path lines and stuck/fatigue circles (global.TRAVELER_VISUALIZE still overrides):
Memory.settings.travelerVisuals = true;
```

Movement-coordination speech (`x;y` step-aside requests and the 💦 reply) always stays on because creeps read it.

Role-level CPU behavior worth knowing when debugging:
- Mules, distributors and post-withdraw refills choose the next spawn/extension/lab **by range** from a per-tick typed list (`findEnergySink` in `creep.logistics.js`); Traveler still does the real pathing.
- Far mules parked at a container wait until it holds enough to fill them (or half a container, 25 ticks, or low TTL) instead of withdrawing every tick.
- Pre-RCL5 workers look for energy by range and back off 5 ticks when nothing qualifies.
- Lab workers that find no work sleep 10 ticks (still stepping aside for others).
- `placeRoadOnPath` stops after one lookup on existing roads and checks each tile once per tick.
- Traveler caches `findRoute` results for 300 ticks (except calls with a custom `routeCallback`).
- Rooms with nothing to repair rescan every 50 ticks instead of every tick.
- One creep throwing no longer stops the rest: errors are caught per creep and logged once per role per 100 ticks.

## Remote combat

`combat.intel.js` assesses each creep and room once per tick. It counts only working body parts, applies boosts (boosted TOUGH raises effective HP), adds enemy towers in hostile-owned rooms, and compares how fast each side kills the other. The resulting verdict is `win`, `even` or `lose`; one side must be 1.3× faster to count as decisive. Source Keepers are ignored; the SK roles handle them.

`combat.tactics.js` turns that into behavior:
- **Fighters** (`farGuard`, ranger/`PowerGuard`) share one focus target per room per tick: anything killable this tick first, then the target with the most (damage + 2×healing) per effective HP, so healers behind boosted tanks get focused. Ramparted enemies and `TANK` bait are skipped.
- **Against Harabi, by his speech** (`combat.harabi.js`): one creep of each of his squads speaks in public every tick, and its emojis match what the squad does (🔫🛑 holds at range 3 firing, 🌀 holds by the wall mass attacking, 💨 retreats to heal and then steps straight back in, 👣 moves). Steady damage it heals never moves it, while a single hit of about 1,000+ makes it retreat. So, while his speech keeps matching:
  - **Towers burst or hold:** they fire only when towers plus defenders in range land at least 1,000 on one member this tick (or kill it), at the member taking the most. Below that they keep their energy. Defenders fire as usual.
  - **One squad at a time:** with two of his squads in the room, the whole force (every defender and the towers) commits to the one it beats by the most over its healing. It keeps that squad 40 ticks at least, then switches only for one 30% easier. Defenders post by that squad and fire on it, and towers burst only on it (or on any of his creeps they can kill outright). They used to go back and forth between squads as each retreated in turn.
  - **Waiting for the return:** after the committed squad retreats, defenders take posts by the tile its speaker left.
  - **Full force first:** a burst, or a long hold, only counts against the logic once 60% of the defenders are in range of the target, so it doesn't give up while most are still on their way.
  - **Safeguards:** it is on only while at least 75% of the last 20 predictions held (at least 6 checked): a 🔫🛑 or 🌀 speaker stays put, a 💨 one is back by the tile it left within 3 ticks, a burst is followed by a retreat within 3 ticks, and it keeps speaking. Three bursts in a row with no retreat also mean normal defence for 300 ticks. `Memory.harabiStatus[room]` shows it: on, predictions right, of how many. It goes off at once for any other player armed in the room. If towers hold for 150 ticks without his squad retreating once, normal defence returns for 300 ticks. `Memory.settings.harabiTactics = false` turns it off. On and off are logged (`[harabi]`).
- **Wall breakers first** (`combat.intel.wallThreat`): a hostile next to one of our ramparts or walls with WORK (dismantling, 50 hits a part a tick, boosted x4) or ATTACK parts comes before every other target, for the defenders' shared focus and for the towers, the fastest breaker first, then the quickest kill. In rooms of ours a dismantler counts as a threat even with no weapon. shardX E23N31's second squad was mostly WORK and the real danger to its ramparts, while the focus went after the rangers it could hurt most.
- **Fleeing on its own legs** (`combat.tactics.terrainCosts`): flee and escape searches cost plain and swamp tiles by the ticks a step takes this creep (fatigue 2 or 10 per part that weighs, not MOVE or an empty CARRY, against 2 a tick per MOVE part, boosts counted), not a fixed 2 and 10. Creeps with few MOVE parts or a full load fled into swamp, took several ticks a step there, and died.
- **Modes**: `engage` (winning: close in; kiters stay at range 3 only while a hostile in the room has melee parts, otherwise they run their target down to range 1), `hold` (even: don't advance into melee) and `retreat` (losing, or under 35% HP / about to die). A retreat flees all nearby threats in one pathfinding search, then heads home and regroups for 50 ticks. A losing fight marks the room in `Memory.FarRoomsOutmatched` for 1,500 ticks, and the far-creep spawner sends a second guard while it is set.
- **Actions never cancel each other**: heal before damage lands, attack + ranged attack, or heal + ranged attack. Mass attack when it out-damages a single shot. Melee gives way to healing only when the creep (or an adjacent ally) is below half health after incoming damage.
- **Civilians** (remote miners, haulers, claimers, remote mineral miners, power collectors) step out of reach of armed hostiles. They leave or wait outside a room whose fight isn't clearly `win`, and keep treating it as dangerous for 50 ticks after last seeing it. Danger also adds the room to `Memory.FarRoomsUnderAttack`, which is what triggers guard spawns.
- **Escape** (`combat.tactics.escape`, used by civilians, helpers, workers under fire and the shardX decoys): kiting (`combat.kite.js`), so the creep survives and keeps its chasers busy as long as it can.
  - **When:** an armed hostile could hit its tile within its own next step plus 2 ticks, counting walking speeds, our ramparts (which stop hostiles) and reach. A ranger behind our ramparts no longer sends workers running.
  - **Hit times** (`threatField`): for every tile, the earliest tick any hostile can hit it. Each hostile walks at its own speed on road, plain and swamp, and hits within its reach (ranged 3, melee 1). Attacks land where creeps stood at the start of a tick.
  - **The step** (`plan`): the creep's own arrival on each tile counts its fatigue (a loaded hauler stepping onto swamp is held there 10 ticks), and only tiles it can leave before they're hittable are used. Each first step is scored by the region beyond it: the most time in hand on any of its tiles (capped), plus a little for every tile it can reach safely, plus havens (beside our towers with energy, and our guards) and exits into rooms that aren't dangerous. It takes the best step and looks again next tick, so it slides away just ahead of its chaser. Counting room to run keeps it out of dead ends: at equal speed a pocket the chaser must walk round looks safer for a while, then traps it. With nowhere safe, it takes the step hittable latest.
  - **Why:** the old escape ran to the cheapest tile far enough away. Its path costs couldn't tell a swamp step that strands a creep from one that doesn't, or a corner from open ground, so creeps fled into swamps and corners and died there. The old path to a haven, then the old flee, remain only for when the planner has no step.
  - Hostiles in a visible neighbouring room count too (`threatsAround`): they are placed in this room's coordinates as if the border weren't there. A worker that fled over a border used to stop right behind it, and was shot again as soon as its attacker followed it through.
- **Repairers right after the defenders under attack** (`spawn.BuildCreeps5.wallRepairDue`): while a player attacks (no safe mode, walls below their hard cap, at least 20,000 in storage), a room keeps at least 3 repairers whatever the energy flow allows. Once its defenders are all out, they spawn next, after only the room's essentials (refill, supplier, storage miner, a mule).
- **Repairing under fire** (`combat.tactics.guardRepairs`, for young-room workers and repairers): while armed hostiles are in the room, a creep repairs only from a tile none of them can hit where they stand (3 tiles for ranged, 1 for melee). Elsewhere the repair is refused, and its walk to the structure goes to the nearest safe tile within repair range (3), around their reach. With no such tile it leaves the structure for later and steps out of reach. A worker or repairer that starts its tick within reach (doing anything) steps out first and does nothing else that tick; one W1N9 builder stood beside a site 2 tiles from the quad until all its WORK parts were shot off. Road patching underfoot is unaffected.
  - **Remembered positions:** every place an armed hostile stood in the last 10 ticks counts, and the guard stays on that long after the last one leaves. Border hoppers are in the room one tick and out the next; a danger zone that came and went with them sent W1N9's repairers back and forth.
  - **Keeping clear, with fatigue** (`workerDanger`): a tile is danger for a creep when it's within a hostile's reach plus the ticks the creep would be stuck there after stepping onto it. Attacks land where creeps stood at the start of a tick and a hostile closes a tile a tick, so a still creep 4 tiles from a ranger is shot the next tick, and a fatigued one is caught before it can go. A loaded repairer (a MOVE per two parts) keeps 6 tiles from a ranger on plain, 5 on a road and 14 on swamp; its own tile counts its current fatigue. This holds while it works, stands or walks: its work tile, the walk there, and its walks to the storage or a lab all keep out.
  - **Stepping out:** standing in danger with no hostile close enough to set off a flee, it walks to the nearest clear tile by the path its own body walks fastest. Otherwise it flees as before (`escape`, also body-aware).
  - **No swaps into reach** (`traveler.pushBlocker`): a non-fighter is never swapped onto the pusher's tile when that tile is danger for it. Repairers were pushed out of safe work tiles into a quad's range by creeps coming the other way.
  - **Another target:** when no safe tile is within range of the structure asked for, the creep repairs the weakest of our ramparts or walls (of the 20 weakest) that has one, and walks there. Barriers with no safe tile are skipped for 25 ticks. Its path keeps out of the same 3/1-tile reach; the wider flee range made a tile 4 from a ranger safe to stand on but impossible to reach. A W1N9 builder repaired the ring from 2 tiles inside it while a ranged quad stood just outside.
- **Going around** (`combat.tactics.routeAround`, from `avoidDanger`: far miners, far haulers, reservers): a creep out of flee range in a room with armed hostiles keeps working. Every move that tick routes around their danger zone and is planned afresh as they move. The danger zone for paths is now at least the flee range (5 tiles from a ranger, 3 from melee); it was 4 for rangers. shardX W1N9's far miner and hauler were sent along paths 5 tiles from the attackers, fled, came back, and went back and forth for good.
- **Re-entry** (`unsafeToEnter`): a room is unsafe while armed hostiles are seen in it, or, out of sight, while it is still marked dangerous.
- **Power banks**: rival players at the bank create the `PowerGuard` flag and record `Memory.powerContested[homeRoom]`. The attackers abandon the bank if the verdict is `lose`. They also hold the final hits while rivals are present and none of our collectors are in the room. Rooms contested in the last 20,000 ticks get the escort flag together with the next `PowerAttack` flag.

### Damaged highway units

Damage disables body parts front to back, and creeps never regenerate. A unit whose working parts are all disabled used to stand still until it died, and since it still counted as alive it also blocked its replacement. Helpers in `combat.tactics.js`: `crippled(creep, type)`, `stranded`, `seekRepair`, `repaired`.
- **Deposit miner** (`farMineralMiner`, WORK-first body): with every WORK part disabled it unloads at home, then waits by storage for the towers to heal it and goes back. It suicides instead if the home has no towers or it has under 200 ticks to live. A full terminal falls back to storage. A deposit that decayed, or got too slow, is unloaded once and then the miner suicides; it no longer waits in the room center or flips between states.
- **Power healer:** picks one heal per tick, because a later self-heal used to cancel the attacker's heal. Order: itself below 50%, then its attacker (ranged at 2–3 tiles), then the most damaged friend within 3, then itself. With every HEAL part disabled it suicides (unless a healer is next to it) so a new healer spawns.
- **Power collector:** when damaged, walks to the nearest power healer in the room that can still heal, and waits beside it until fully healed. Healers heal it whenever their attacker has 1,000 hits to spare. Once the bank falls, healers stay to heal damaged collectors in the room, and only suicide when nobody there needs healing.
- **Any of these with every MOVE part disabled** waits if a healer is within 3 tiles (a collector waits for any working power healer in the room), otherwise suicides so a replacement spawns (its cargo stays in the tombstone for collectors). The power attacker waiting below 2,500 hits for its healers is unchanged.

## Seasonal World

`runtime.world.js` tells the code which world it runs in. The Seasonal World is recognised by its shard name (`shardSeason`). `Memory.settings.world = 'season'` forces season behaviour on a private server running a season mod, and `'mmo'` forces the reverse. Besides what the Seasonal World lacks (below), one season mechanic is used: reactors.

- **No market trading:** there are no NPC orders, and deals and sends between different players aren't processed. Market operations (selling compounds, repricing, pixel and CPU-unlock trades), order-book reads and terminal sales to other players are skipped. Terminal sends between our own rooms still work and are priced with the game's formula (`world.transactionCost`).
- **No pixels or account resources:** pixels aren't generated (`Game.cpu.generatePixel` isn't there), and CPU unlocks aren't used (CPU is fixed).
- **One shard:** InterShardMemory reads and writes are no-ops, and shardX scouting, claiming and guard quads are off. Power creeps are created and assigned on this shard: on the MMO only shard2 creates them and shardX comes first.
- Everything else (rooms, expansion, remote mining, labs, defence) runs as on the MMO.

**Reactors** (`system.reactors`, `creep.reactorClaimer`, Seasonal World only; `Memory.settings.reactors = false` switches it off). A sector-centre reactor burns 1 Thorium a tick and pays its owner `1 + floor(log10(ticks running))` score. A claim (`Creep.claimReactor`: a CLAIM part, adjacent) changes only the owner, not the run time (screeps/mod-season5). So a reactor another player keeps fuelled pays us their rate, with their Thorium, until they claim it back: W25N5 and W25N15, running 260,000 and 690,000 ticks, pay 6 a tick, with about 890 Thorium each (about 5,300 points each).
- **Sending:** every 2,000 ticks per reactor, the nearest home within 9 rooms by route that can afford it sends one [CLAIM, MOVE] creep (650 energy), once its own essential creeps are there. None while the reactor is ours and fuelled, or known to hold under 100 Thorium.
- **The claimer:** walks to the reactor, claims it, stays beside it (parked) and claims it back whenever it is taken, while it lives (600 ticks). It flees armed hostiles.
- **Intel:** `Memory.reactors[room]` (position, Thorium, owner, ours, last sent), refreshed every 10 ticks while the room is visible.

**Deploying to the Seasonal World.** The GitHub sync doesn't reach it, so `tools/deploy.js` pushes the code through the commit API (`POST /season/api/user/code`, docs.screeps.com/commit.html):

```
node tools/deploy.js --world season --dry-run
npm run deploy:season
node tools/deploy.js --world season --branch mybranch
```

- The first command shows what would be sent, without sending anything. The second pushes to the season's `default` branch. The third pushes to another branch, which must already exist there.
- **What's sent:** every top-level `.js` file in MainCode (the same set `tools/check.js` validates); `tests/` and `tools/` stay behind. The module check runs first, and nothing is sent if it fails. The code must stay under 5 MB (currently about 1.25 MB).
- **Branches:** the tool refuses a branch the world doesn't have, and says which branch the world is running. Pushing to the running branch takes effect on the next tick.
- **Token:** `SCREEPS_SEASON_TOKEN` or `seasontoken.env` at the repo root (git-ignored), otherwise the persistent-world token (`viewtoken.env`). The season server currently accepts the persistent-world token.
- `--world ptr` and `--world mmo` work the same way.

## Automatic remote mining

`system.remoteMining.js` (phase `remoteMining`) runs remote mining for every home room from the moment it has a storage: scouting, choosing sources, and staffing them as mining **nodes** kept in memory. No flags are needed.

- **Scouting.** Every room within 2 of a home is looked at, nearest first, and summarised in `Memory.remoteIntel`: sources, owner, reservation, keeper lairs, hostile towers.
  - **Who looks:** the home's observer if it has one (it asks for the nearest room due a look before its normal sweep); otherwise a 1-MOVE scout (50 energy). Our own creeps passing through also refresh intel (every 1,000 ticks at most). A `MineScout` flag still forces a scout.
  - **Looking again:** free rooms after 20,000 ticks; rooms another player reserved after 30,000; rooms another player owns after 50,000. Owned rooms used to be skipped for good once seen.
- **Selection.** A source qualifies when, after paying for the creeps that mine it, it still returns at least half its 10 energy/tick.
  - **Costs counted:** the far miner (1,130 per 1,500 ticks), as many mules as the round trip needs (at most 3), and its share of the room's reserver. A reserver adds a tick of reservation per CLAIM part per working tick, so it costs about 1.4 energy/tick per room at any size.
  - **What this changes:** it used to need one mule to carry 85% of the output alone, which at RCL4 (1,300 energy, 650-carry mules) meant only sources within a ~76-tick round trip. An RCL4 home now mines out to about 150–170 ticks, with 2–3 mules on the far sources.
  - The round trip comes from a terrain path from home storage that pays swamp cost when loaded, and is cached per source. Excluded: owned rooms (except our shardX bait rooms, see below), player-reserved rooms, Source Keeper rooms, rooms with towers, `Memory.blockedRooms`, rooms in a different novice/respawn area, sources another home mines, and rooms with 4+ strikes.
  - **Decoys of ours as remotes (shardX):** they pay no reservation, so they count no reserver in the worth-mining sum, and they are always in sight, so 500 ticks with no attack clears a decoy's strikes and back-off, and homes in range replan at once. A remote room in sight with no hostile in it also leaves `FarRoomsUnderAttack` (every 50 ticks), so it gets no far guard for an attack long over.
- **Nodes.** The plan (`Memory.remotePlan[home].list`, nearest first: room, source id, position, round trip) is the list of mining nodes. Plans refresh every 2,000 ticks, at most one home and 10 new path searches per tick.
  - **Staffing** (`spawn.BuildFarCreeps`, after hand-placed flags): guards for a node room under attack (sized to the recorded threat, as before), then per node a miner, the mules its trip needs, and the room's reserver when its reservation runs low. A room of ours mined as a remote (a shardX decoy next to the room that mines it) gets no reserver: an owned controller can't be reserved, and its sources already give the full 3,000. Bait rooms (`system.bait`) are recorded in the intel like neutral rooms for this; our other rooms are homes and never are. W1N9 mined no remote at all: every room round it was one of its decoys, or reserved or owned by another player.
  - **Rampart caps:** with a 50mCap flag only the first two nodes are staffed, and with a 25mCap flag the first four (as the flag slots were).
  - **Creeps carry their node** (`memory.node`). `remoteMining.target(creep)` gives the roles the same `pos`/`room`/`remove()` target a flag did; removing a node (room taken, miner attacked) backs the room off. Node guards hold at home while it has been under attack for 100+ ticks, as flag guards did with their TEMP flags.
  - **Old auto flags** (tracked in `Memory.remoteAuto`) are retired for every home: their creeps get the node in memory, then the flag is removed. Entries for homes we no longer own just lose their flags.
  - **Hand-placed flags** (FarMining, FarGuard, SK rooms, minerals) work exactly as before, and their sources are left out of the plan. The road planner routes to nodes as it did to flags.
- **Opt out:** `Memory.settings.autoRemote = false` (all homes) or a `<home>NoAutoRemote` flag (one home).

**Remote bodies.**
- **Far mules:** CARRY/MOVE 1:1 (full speed on unpaved plains even when full) with no ATTACK part. A source's mules together carry 10 energy/tick × trip × 1.15: one mule when the home can afford that many pairs, otherwise several equal ones (at most 3), each 4–25 pairs. Manually flagged sources get one maximum-size mule.
- **Reservers:** CLAIM/MOVE pairs only.
- **Guards are sized to the threat:** `Memory.remoteThreat[room]` records the strongest enemy force seen in each remote room (damage, healing, effective HP, whether players; kept 1,500 ticks). For any recorded force, players or invaders, the spawner sends the cheapest full-speed ranged/heal kiter that `verdictFor` says wins, or two of them if one can't. If even two max-size guards would lose, nothing is sent. Disabled rooms only get guards when such a plan exists. With no recorded force, the default small melee/ranged guard goes.
- **No war mode:** the empire-wide "war mode" switch is gone. It was set when remote miners were attacked, after a long home attack, or by the `ToggleWar` flag, and stayed on for up to 1,000 ticks. While on, every remote guard was built from big fixed bodies whether a threat was still there or not. Guards now follow the recorded threat for their own room. The two early-room worker behaviours it switched (keeping towers fed, not chasing dropped energy) now apply while that room is under attack.
- **Paused (2026-11-03):** harassers and highway patrols are not spawned on any shard (`spawn.BuildInstruction` `PAUSED`): their CPU goes to pixel generation. Ones already out finish their lives. Take a role out of `PAUSED` to resume it.
- **Harassers:** 2-8 ATTACK/MOVE pairs plus a HEAL/MOVE pair. They hunt reservers first, then haulers carrying energy, then miners. Armed defenders go through the shared fight logic (engage only when winning, otherwise retreat and regroup). The CPU governor never thins them while hostiles are in their room.

**Recovering lost resources.**
- In their mining room, far mules first collect spilled energy, tombstones and ruins holding at least 200 energy (one shared lookup per room per tick). That covers spill from a late mule and haulers killed in PvP.
- Home logistics creeps (mule, distributor, lab worker, controller supplier, supplier, scraper, salvager) spend their last 30 ticks depositing their load into storage (or the terminal) when they can still reach it. That includes minerals and power.
- RCL8 and maintenance rooms also get the on-demand salvager, which retires after 100 idle ticks.

**Disabling unsafe remotes** (`Memory.remoteStatus`). A strike is registered when a player attacks a miner, when player fighters appear and our forces there aren't clearly winning, or when the room is claimed. Repeats within 100 ticks count as the same incident. A strike disables the **whole room**: every source, mule, reserver and guard. The back-off doubles per strike (1,500 → 3,000 → 6,000 … up to 50,000 ticks). Remote creeps assigned to a disabled room wait at home instead of walking in.

When the back-off ends, the room stays disabled until it has been seen clear: the observer looks first, otherwise a scout checks, or any passing creep. Seen hostile again means another strike. Strikes reset after 30,000 quiet ticks; at 4 strikes the planner drops the room (and its nodes) until then. The reset goes by time alone (checked every 1,000 ticks, once the back-off is also over), whether or not the room is seen: it used to need the room seen clear, and a dropped room is no longer looked at, so its strikes never reset (shard2 had rooms on 99-127 strikes). Legacy `FarMiningN;tick` flags from the old system are still restored as before.

**Scouts only go where there's a way** (`system.remoteMining.routeLength`, `creep.farScout`):
- Remote-mining scouting skips a nearby room whose room route from home (`Game.map.findRoute` through open rooms) is longer than 4 rooms, or that has none. A remote that far round is never worth mining.
- Every far scout (remote, bad-room and expansion targets) checks there is a route before heading for a target, and gets 75 ticks a room on it. With no route, or out of time, it moves on to the next target. A path search that can't finish gives a partial path ending at the nearest wall, never `ERR_NO_PATH`. ShardX E32N45's scout stood at the room's north wall re-planning every tick for E32N46: one room north, but 7 rooms round, since the two share no open edge.

**Harassing remotes taken from us** (`system.harass.js`, `creep.harasser`):
- **Lost remotes:** a remote one of our homes was mining (a plan node, or under one of its own hand-placed FarMining flags) that another player reserves, or works with miners, haulers or a reserver, is recorded in `Memory.remoteLost[room]`: home, player, whether they reserve it. It's forgotten once seen free of them, once claimed outright (towers, not a remote), or after 100,000 ticks unseen.
- **Only there, rarely:** that home alone sends harassers, one at a time per lost room, and the next only 3,000 ticks after the last was spawned, so harassing stays far cheaper than staffing and guarding the remote. Never while the CPU governor sheds harassers, the home lacks an essential creep, or the home is under attack. On every shard, shardX included. Observers no longer send a harasser to any room they see reserved, and the old `harasser` spawn instruction stays paused.
- **Body:** 3 RANGED_ATTACK, 4 MOVE, then the HEAL last (900; 2 RANGED_ATTACK and their MOVE, 400, in a poorer room). Parts are lost front to back, so the HEAL is the last to go and it can still mend itself while it delays them. No CLAIM part: it would cut the harasser's life to 600 ticks.
- **Behaviour:** shooting and moving are separate actions, so every tick it fires at whatever is within 3, armed or not (`combat.tactics.act`: a single shot, a mass attack when several are close, a heal when it needs one). That includes enemies it's only passing, not just the one it's after (a melee body strikes the best adjacent one). Prey comes in tiers, nearest first within each: working CLAIM parts (reservers), then WORK (miners), then haulers carrying energy. Anything else in reach (a scout, an armed creep) is still shot. Then it kites anything armed that could hit it within a step or two (`combat.tactics.escape`, the `combat.kite` planner), still firing as it backs off and drawing their guards after it. Otherwise it closes to range 2 of the best prey, going round armed hostiles' reach. It never chases a creep outside those tiers: it used to rank by parts and health, and spent its time after a scout. Closing in never steps back into danger (`combat.tactics.safeApproach`). With armed hostiles near, it moves one step a tick onto the neighbouring tile nearest its target that it can leave before any of them could hit it there, counting its fatigue on that tile (a swamp holds it), and that won't set off a kite next tick. If no such tile exists, it holds. It used to kite a step away, find itself clear, and step straight back, dancing on two tiles while two melee creeps walked up to it. The step back put it on a swamp, and it died stuck there (shard2 E38N35). With only armed creeps there, it closes to range 3 of the nearest, bringing it into its fire and kiting back as it comes.
- **Border hops** (`hopWait`): fleeing over the edge of its target room loses its chasers, whose logic often stalls once the target leaves their sight, and a short wait can see them leave. So in the room it hopped to, it steps off the edge on the first tick (left on an exit tile, the game puts a creep back over the border) and waits 4 ticks. If it can still see the room it left (our other creeps, an observer), it also waits until no armed creep stands within 6 tiles of where it crossed, for up to 60 ticks. Kiting still comes first, counting hostiles in sight across the border. It used to walk straight back in, and its chasers had it in reach again at once.

## Automatic expansion

`system.expansion.js` claims a new room on its own when the shard has CPU to spare. It never runs on shard1 or shard2 (`NO_EXPAND_SHARDS`), which were cut down to free CPU for shardX. An expansion already under way there is undone: a room it claimed goes to `system.retire` (drained, then unclaimed). It runs one expansion at a time on each shard, against that shard's own CPU limit. Run `expansion()` in the console to see the CPU budget, what is in progress and the ranked candidates with the reason each one is rejected. To switch it off, set `Memory.settings.autoExpand = false`; the manual `ClaimThis` / `SendHelper` flags still work either way.

- **CPU check** (every 500 ticks): shard average (governor EMA) − harasser CPU + one average room must be ≤ 85% of `Game.cpu.limit`.
  - Harasser CPU is tracked in its own bucket (`~harasser` in the room CPU table) rather than its home room's, since harassers are a bonus role that only uses free CPU.
  - Room averages need 100+ samples before they count.
  - A claim refused for GCL backs off for 20,000 ticks.
- **Scouting from RCL6:** rooms at RCL6+ with a storage (any amount stored), a spawn, and not under attack look for candidates: observers, else a 1-MOVE scout every 1,500 ticks visiting up to 20 rooms. This starts well before the room can afford to sponsor.
- **Claiming waits for the area to be known:** no claim until 80% of the rooms within 6 of the scouting homes are known (scouted, or unclaimable by name), so the best candidate is chosen from the area rather than the first valid room seen. After 30,000 ticks of scanning it claims from what is known (some rooms no scout reaches). `expansion()` shows the share known.
- **Sponsors:** rooms at RCL6+ with 50k+ storage energy, a spawn, and not under attack. The sponsor nearest the target by route (at most 10 rooms) sends the claimer, then 6 helpers at a time until the new room has built its terminal. After that the room develops itself.
  - Helpers fill spawns and extensions first while the young room is below half its spawn energy.
  - If the sponsor stops qualifying, another one takes over.
- **Candidates must:**
  - have a controller that nobody owns or reserves (except us), 2+ sources, and no source keepers;
  - have no room owned by us or a whitelisted player within 2 rooms;
  - not be next to (including diagonally) a room claimed by anyone else. Reserved neighbours are fine. All 8 neighbours must have been scouted;
  - be one where the base planner fits a full layout (storage plus every structure count) from terrain and the recorded source, controller and mineral positions;
  - be reachable without crossing claimed rooms.
- **Ranking:** linear distance to our nearest room, capped at 6 (farther spreads territory), plus free remote sources in the bordering rooms. Free means not owned, not reserved by others, and not source-keeper rooms.
- **Intel:** `Memory.expandIntel` is recorded from any vision, only while the CPU check passes, so a CPU-capped shard spends nothing on it.
  - Observers in scouting homes (RCL6+) look at unknown rooms within 7.
  - Scouting homes without an observer send a 1-MOVE scout every 1,500 ticks.
  - Entries expire after 100,000 ticks.
- **Failures:** a target is dropped and skipped for 100,000 ticks if someone else claims or reserves it, if the new room is lost, or if it isn't claimed within 5,000 ticks.
  - The 5,000-tick timeout only applies while no claimer is on its way. shard3's E25N43 was once dropped on the very tick it was claimed, and then got no helpers.
  - A claimer reporting a refused claim on a room that is already ours is ignored.
- **Safety net:** every 100 ticks, a room of ours with no terminal that is not able to sponsor others (and not retiring) is supported like an expansion until it has a terminal. Any old failure mark is cleared. This also covers manual claims. Not on shardX: rooms there sponsor nobody (the target rushes its own controller to RCL8, the rest are bait rooms run by `system.bait`), and a support already under way there is dropped, its helpers sent home. W1N9 had adopted the bait room E2N11 and fed it helpers and a guard for days.
- **Supplies:**
  - **Helpers leave loaded:** every helper (expansions, `SendHelper` flags, shardX) leaves home with a full load of energy from storage, else the terminal.
  - **Helpers end at RCL5** (`room.stage.rcl5Built`): once the room is RCL5 with everything RCL5 allows built (1 spawn, 30 extensions, 2 towers, storage, 2 links), no more helpers are sent, for auto-expansion and shardX alike (shardX reports it as `r5`; fortified rooms' second-home helpers stop too). Its own miners take a source's full 3,000 per 300 ticks by then: 5 WORK is a 700-energy miner, out of 1,800. Guards, guard quads and support haulers go on.
  - **Support haulers:** once the developing room's own storage is built and the 6 helpers are out, the sponsor also sends up to 3 support haulers (CARRY/MOVE, up to 25 each). They truck energy from its storage into the new room's while the new room holds under 100k and the sponsor can spare it. A sponsor down to 75k pauses the hauling until its storage is back to 150k (`Memory.expansion.supplyPaused`). The haulers on the road retire after their current load. Without the gap, hauling restarted the moment the sponsor crept back over 75k and kept it pinned there.
  - **Helpers in the room they build** (`creep.helper.js`) work for building speed:
    - **Gathering (when empty):** storage or terminal first. Then the nearest loose energy in the room (dropped, containers, tombstones, ruins): picking it up is instant, while harvesting a load takes about 50 ticks. It only counts when what is left after other helpers' claims would fill this helper, or when it lies within 3 tiles (a cheap top-up, at least 50). Each helper claims what it heads for (`lootTarget`), so they no longer all beeline for the same half-empty container.
    - **Harvesting:** the nearest source with energy and a free harvesting tile. Free tiles are the open tiles around it, minus the creeps already working it. A helper never stands at an empty source while it carries energy, and only waits for one that refills within 20 ticks. With nothing to take at all, it waits 3 tiles from the nearest source.
    - **Working (when full, or when no more energy is close at hand)**, jobs in this order:
      - fill every spawn and extension with room, so the room makes its own creeps;
      - a controller close to downgrading (unless it is attack-blocked);
      - towers below 500;
      - controller walls below target;
      - in a young room with no tower yet, only spawn, tower and wall sites are built, and otherwise the controller is upgraded to RCL3 and its tower. Sites placed meanwhile (an attack-blocked controller lets the builder place everything) wait for the tower;
      - then construction **one site at a time** (spawn, tower, extension, storage, container, the rest; the furthest along first, then the nearest);
      - otherwise upgrading.
      - **Sticky jobs:** a job, once started, is kept until the helper runs dry or the job can't be done any more (target full, finished or gone, controller blocked, a creep on the site). Only then is the next one picked. Helpers used to drop the controller the moment it was out of downgrade danger.
    - **Hostiles:** helpers used to walk straight into attackers.
      - With an armed hostile in reach, a helper escapes (see Escape above) before anything else.
      - While armed hostiles are in its room, all its paths keep out of their reach.
      - It doesn't enter its room while that is unsafe: it waits in the room before, off the border, and goes in once it's clear.
    - **Positioning:** it builds and upgrades from range 3, and makes no repairs or detours to sign. Only on a tick it actually works in place (a successful harvest, build, repair or upgrade) is it parked (`onPoint`), so others neither swap it off its tile nor path through it. It is never parked merely for standing still: two helpers blocked in each other's way were both marked parked, became walls to each other's paths and froze (shardX E29N36).
  - **Retiring:** a support hauler retires when trucking is no longer wanted, or when it couldn't finish another round trip.
- **Young rooms** (ours without their own terminal; RCL7+ with a storage always counts as established, so a migration rebuilding the terminal changes nothing; `room.stage.js`) spend energy on building and upgrading:
  - **No upkeep structures:** no road or rampart sites are placed by auto-build, planned routes, extension roads, the rampart pass in `system.rooms`, or creeps walking for that room. Road and rampart sites already there are removed.
  - **Focus:** builders go to the nearest site, so order alone decides nothing. In any room, auto-build places only the spawn while the room has none. When the controller level allows a tower that isn't built yet, it places only tower sites until they stand. Then the rest follows (re-checked every 100 ticks). A young room with no tower yet that someone else carries (an auto-expansion target, a shardX room, or a room with sponsor helpers in it) is limited to its spawn: hostile creeps can stomp construction sites unopposed, so builders upgrade the controller instead. A room on its own (a fresh start, the Seasonal World) builds its extensions from RCL2, since it has nobody else to grow it. At RCL3 the tower goes down first, then everything else. Other sites already placed there are removed (containers stay, the miners need them).
- **Safe mode while under construction** (`system.safeMode.js`, every tick): a room of ours with no terminal yet activates safe mode only once another player is actually hurting it. The room's event log (last tick) must show:
  - one of our creeps damaged by an attack;
  - a structure in the room damaged, dismantling included;
  - or our controller attacked.
  - **What doesn't count:** hostiles merely in the room. A quad stuck on an exit next door marched in and out of shardX's E29N36 without touching anything. Invaders, source keepers, whitelisted players, and attackers already gone don't count either.
  - **Guards:** only with a charge available, no cooldown, the controller not attack-blocked (the game refuses then), and no other room of ours on the shard in safe mode. It notifies by `Game.notify`.
  - **No safe mode possible:** an attacked room that can't have safe mode is still flagged as attacked, so its guard quads are sent. The game allows only one room per shard in safe mode, so with several young rooms attacked at once, only the first gets it. Before, only a safe mode activation flagged a room, so the others got no quads.
  - **The older trigger:** `tower.Operate`'s proximity rule (a player creep within 5 of a tower below RCL7) now skips rooms under construction.
- **Last-resort safe mode for built rooms** (`system.safeMode.lastResort`): rooms with a terminal had no automatic safe mode above RCL6, so shardX W1N9 (RCL7) would have sat through a breach. Against another player's armed creeps (attack, ranged, dismantle, claim) it now fires on:
  - **Breach:** the rampart/wall ring was seen closed, and now a spawn, storage, terminal or tower, or a tile next to one, is reachable from the exits without crossing our ramparts or walls (checked every 3 ticks while armed players are in the room).
  - **Breach imminent:** a barrier players are hitting loses hits (net of repairs, over the last 20 ticks) fast enough to fall within 30 ticks, and its loss would open the ring. Walls that are several layers deep don't trigger until the last layer.
  - **Core damage:** a spawn, storage, terminal or tower hit by a player and under half its hits.
  - **Controller:** the controller attacked, or a claimer within 5 tiles with an open path to it. A creep with only CLAIM parts never counts as a breach.
  - Rooms whose ring was never seen closed only get the last two (and the proximity rule below RCL7).
- **Reserved safe mode:** the game allows one room per shard in safe mode at a time, for 20,000 ticks. Where one room is clearly the shard's most developed (the only one at the top RCL, RCL6+), no other room on that shard activates safe mode; attacked rooms there latch guard squads instead. On shardX that keeps it for W1N9. `Memory.safeModeReserve = 'room'` picks the room; `false` turns the reservation off.
- **No building under fire within ranged reach** (`system.safeMode.buildHeld`): while another player's armed creeps are in the room, no site is placed (`base.builder`) or built (young-room builders) on a tile within 3 of where they can stand outside the walls, unless one of our ramparts covers it. Ramparts and walls are still placed. Below RCL8 the base's structures have no ramparts of their own, and W1N9's builders kept rebuilding extensions 2–3 tiles inside the ring for the ranged quad outside to shoot. With nothing safe to build, a builder under attack repairs the room's repair target instead of upgrading.
- **Tower fire against healer quads** (`tower.Operate`). W1N9 was hit by two separate quads, each with two healers of about 15 T3 HEAL parts. They pulled back whenever two defenders were in range, yet the towers, full of energy, never fired:
  - **When towers fire:** when towers plus the defenders in range beat the target's healing (its own and its neighbours'), fastest kill first; or to join any defender already in range of it, even short of a kill. The attackers weigh potential damage and leave the wall under joint fire. Otherwise they hold fire: energy is kept and the burst comes as a surprise. They used to need a kill from towers and in-range defenders alone, and never had a target against these quads.
  - **No energy reserve gate:** a target is only picked when the shot counts, so towers fire whatever storage and terminal hold. A 2,000 storage + terminal floor (storage alone before that) kept W1N9's full towers silent once its stores ran low.
  - **A fresh pick every tick** (it was kept 5 ticks): quad members trade places and heal each other.
  - **Healing only with no target,** or for one of ours under 40% hits. Towers used to heal whenever the target was near full hits, which a quad keeps its members at, so they healed a scratched defender in the middle of a burst.
  - **Joint fire is a test:** fire short of a kill (towers joining defenders) only pays if it moves the attackers or wears them down. After 5 ticks of it, if no armed hostile has moved and none has lost 5% of its hits, it stops for 25 ticks: a quad that soaks it and stays put was only draining the room's energy. More defenders in range (25% more damage) lift the suspension; a kill always fires.
- **Defenders focus fire:** with the shared focus in range and healed by its side, a defender shoots it with a single ranged attack instead of mass attack, which spread its damage over a quad its healers cover. Beside it (range 1) it uses mass attack: full damage on the focus, and some on the rest of the quad. Unhealed groups still take mass attack.
- **XKHO2 for rooms still building up** (`system.defenseBoost.js`): a room with a terminal and fewer than 3 labs (no lab worker) keeps T3 ranged boosts for its defenders (x4 damage):
  - **One boost lab:** below RCL8 such a room builds its plan's first boost lab (`base.builder`, `EARLY_LABS`); the rest still wait for RCL8.
  - **Supply** (with the market, every 100 ticks): its XKHO2 is topped up to 3,000 (terminal, storage, lab), enough for five 20-ranged defenders. It comes from another room of ours on the shard that keeps 3,000 after sending. When none can, it's bought from the cheapest ask within 1.2x the market's average price (with at least 2,000 traded in the history), one deal per run, logged in `Memory.mineralBuys`.
  - **Loading:** its distributors keep the lab at 1,500 XKHO2 and 1,000 energy (another mineral is taken out first); defenders boost from it when boosted attackers come (`creep.combat`).
- **Any ranged boost tier** (`defense.rangedBoost.js`): XKHO2 (x4), else KHO2 (x3), else KO (x2; invaders drop it). A room uses the best tier it holds at least 300 of (storage, terminal, labs), else XKHO2. The boost labs load it (`system.labLayout.boostMineral`, the lab worker, `loadLab`), defenders boost from a lab with any tier for as many parts as it holds, and `defense.staffing.boostShortfall` counts a part's extra damage at that tier. Rooms with no XKHO2 used to fight unboosted with KHO2 or KO in the terminal.
  - **Buying:** the tier whose extra damage is cheapest (price / (multiplier - 1)), each within 1.2x its own average, so dear XKHO2 loses to cheap KHO2 or KO. Supply counts all tiers together, and a donor sends its best tier first, as much as it can spare.
  - **Rooms under attack** (`rescue`, every 10 ticks): a room of ours a player attacks, whatever its lab count, is topped up to 3,000 of any tier by terminal from our rooms not under attack. Rooms that keep their own stock keep 3,000; full lab rooms keep 1,000, since their labs make more. With nothing to spare, it buys as above.
- **Temporary guards** (`system.tempGuards.js`) hold a room we don't own, such as a portal room where shardX travellers are being picked off.
  - **Console:** `tempGuard('W0N20', 'E1N16', 3, 5000)` keeps 3 room guards from E1N16 in W0N20 for 5,000 ticks. `tempGuard('W0N20')` cancels it (guards already out live out their time), and `tempGuard()` lists active orders.
  - Each replacement is ordered before the guard it replaces dies (spawn time plus the measured trip).
  - **Gathering:** a group starting from nothing waits at home until all are spawned (at most 150 ticks), then sets out together, so no guard arrives alone.
  - **Spawning:** ahead of shardX orders, one order per tick.
- **Room guard** (`creep.roomGuard.js`): once a room is claimed, its sponsor (auto-expansion; for shardX, the home room) keeps a ranger there.
  - **Body** (`combat.bodies.roomGuard`): a full-speed kiter with ranged parts in front, MOVE behind them and HEAL last. From 5,600 energy (RCL7+) that's 19 RANGED_ATTACK, 25 MOVE, 6 HEAL (190 damage and 72 heal per tick). Smaller sponsors get 10/11/1, TOUGH + 7/9/1, or ranged/MOVE pairs.
    - **Why:** the old RCL7/8 body had its 25 MOVE in front, so every hit cost speed and a kiter (W0N20's harassers keep their ranged parts in front of their MOVE) got away. Its 2 ATTACK parts also cancelled that tick's heal whenever they swung.
  - **Part order everywhere** (`combat.bodies.order`): TOUGH, then weapons, then MOVE, then HEAL, for room guards, quads, room defenders and default far guards. Damage hits parts front to back, so fighters lose firepower before speed and keep healing to the end.
  - **Behaviour:** on the way it doesn't fight, only steps away from armed hostiles that come close.
    - **In the room:** it fights with the shared combat logic when it would not have to retreat.
    - **Outmatched or badly hurt:** it holds its post instead of retreating home: it backs away from armed hostiles inside the room, shooting what is in range, and picks off claimers and dismantlers out of their reach. A retreat sent it home, and it walked straight back in, bouncing on the room border (shardX E29N36).
    - **Idle:** it parks within 3 of the controller.
    - **Counted as a fighter:** guards and claim hunters now count in the combat estimate (`COMBAT_ROLES`).
  - **Pre-queueing:** on arrival it records its trip (ticks from spawn to arrival). The next guard is ordered when the current one has less life left than spawn time (3 ticks per part) + trip + 50, so the replacement arrives before the last one dies. Before a trip is measured, it estimates 50 per room + 50.
  - **Priority:** in auto-expansion it is the sponsor's first order, before helpers and haulers.
  - **shardX:** shardX reports its guards' remaining life and trip through InterShardMemory, and the home room applies the same rule. A guard still on its way can't be seen on shardX yet, so orders are at least 400 ticks apart.
- **Escalated roomguard quads** (`system.guardSquads.js`, `creep.guardQuad.js`, `system.guardBoosts.js`): successful or observed safe mode latches siege defense while an owned room is young. shardX E29N36 is seeded for its prior Harabi attack; other rooms retain the ordinary guard until escalation. The sponsor reserves two quads immediately but delays spawning until the remaining safe-mode window is close to calculated spawn, boost and travel time (plus a 250-tick margin), so creep life is not wasted waiting.
  - **Four identical members** (`combat.bodies.quadMember`): 10 TOUGH, 22 RANGED_ATTACK, 10 MOVE, 8 HEAL in that order (5,900 energy, all T3-boosted). Smaller sponsors scale every part down together.
    - Every member heals and shoots in the same tick (heal and rangedAttack don't conflict), so any focused member is healed by the other three (1,536 heal per tick, boosted). The quad deals 3,520 ranged damage.
    - That's about what three rangers and a dedicated healer gave (3,600 / 1,440), without the one member whose loss broke the quad.
  - **Two homes:** the sponsor builds one quad, and a helper home builds the other. The helper is the nearest room to the portal corner (or to the target, for a room on this shard) that can build and boost the same quad: storage, terminal, labs, a spawn, at least the sponsor's spawn energy, not retiring, and at most 3 rooms farther than the sponsor. It's re-chosen every 1,000 ticks.
    - Each new squad goes to whichever home has fewer squads still alive when it would arrive (ties: the sponsor), so a replacement comes from the home whose quad is expiring.
    - With no helper, the sponsor builds both. Squads already started keep the room that started them.
    - Before this, one room boosted every quad and couldn't keep up (shardX W1N22: E1N16 built them all while E3N18, as close to the W0N20 portal, built none).
  - Each home reserves T3 TOUGH, MOVE, ranged and healing minerals for its own squads and its share of the formations not yet built (both quads plus a replacement, split as new squads would be), moves itself to the front of empire energy/material transfer queues, and protects the stock from sales. Siege energy targets rise to 500k storage / 150k terminal. Temporary lab leases suspend reactions in those labs and are serviced by lab workers. Base minerals for the boosts are bought when critically low (Market, below).
  - **Paused for shardX rooms** (boosts ran dry): no new quad members are spawned for shardX targets (`guardSquads.xQuadsOn`), and a member still waiting at home for a squad that won't fill is recalled (it unboosts and recycles). Squads already travelling or posted stay, and the targets themselves stay registered. `Memory.settings.shardXQuads = true` resumes them.
  - **Boost window:** a member boosts whatever is ready as soon as it has spawned. The window for the other boosts (100 ticks, or the safe-mode departure) only starts once the **whole squad** has spawned. Until then, and within the window, a compound that isn't in stock yet is waited for (it may arrive by terminal), and the member doesn't finish early. Before, each member's window started at its own spawn; quad members spawn one after another (about 150 ticks each), so the first ones gave up on everything but MOVE while the rest were still spawning.
  - **Past the window:** a member no longer waits for compounds still on their way, but it still takes every boost whose lab holds it right now. The window also ends at the departure to relieve the posted squad. A replacement spawns member by member, so that departure had always passed before boosting began, and the window then ended at once with only MOVE. Every replacement squad left with only MOVE boosted (E1N16, E26N32, against boosted Harabi quads, with all four compounds loaded in their labs).
    - **Top-up:** a member that finished that way and is still assembling at home reopens boosting once for compounds now in their labs.
  - **MOVE boost required:** a member never leaves home with an unboosted MOVE part (XZHO2 removes 4× the fatigue; unboosted, a quad of 10 MOVE to 40 other parts crawls at a quarter speed). The other boosts keep their 100-tick window (or the safe-mode departure) and are skipped when absent. MOVE is waited for however long it takes, and `guardBlocked` says why.
  - **Spawn gate:** a member is only spawned at a home with an XZHO2 lab leased and enough XZHO2 for all its MOVE parts, on top of what members already waiting there will still take. `t.moveBlocked` names a home held back for this.
  - **Who fills the boost labs:**
    - **Leases only when due** (`system.guardBoosts.prepare`): labs are leased only for a squad that can spawn soon. Its shard's quads must be on, and its spawn window must open within 500 ticks (safe mode ending within the lead time), or members must already be out. Otherwise the labs react. A target not yet due still reserves its minerals; a paused one (shardX quads) reserves nothing. Placeholder squads for paused shardX quads held 4 labs in each of 10 shard2 rooms, E18N26 included.
    - **Lab worker:** carries only the compounds (flushing a wrong mineral first). Labs short of what members waiting at home need go first (MOVE first), then top-ups for squads still to come. In lease order, E26N32's worker kept topping up XGHO2 and XKHO2 for later squads while a member waited on an empty XZHO2 lab.
    - **Distributors and mules:** fill the leased labs' energy once the spawns and extensions are full. They fill only what the planned boosts use (20 per part), not 2,000 per lab. Only a room with neither leaves energy to the lab worker, after the compounds. Before, the lab worker carried up to 8,000 energy into four labs before most compounds, and boosting stalled behind it.
    - **Waiting members park away:** quad members waiting at home stay at least 4 tiles from the labs, storage and terminal, both while waiting for a compound to reach its lab and once done while their squad finishes. Sixteen members crowding E1N16's lab block kept its lab worker from reaching the labs. `guardBlocked` says what a member is waiting for.
    - **No refilling old squads:** a squad's empty slots are refilled only in its first 600 ticks (a casualty while forming up). After that, the next squad is its replacement, and a squad with nobody left is retired. Before, squads whose members had died were refilled indefinitely next to their replacements (E1N16: squads 31 and 32, 7,000+ ticks old, alongside 41 and 55, four quads for a target that wants two).
    - **Helper home:** labs are counted in the room itself. The heap-only lab list is empty on the first tick after a global reset (every deploy), so no helper was found anywhere and that was cached for 1,000 ticks; E1N16 built every W1N22 quad. A "no helper" result is now re-checked after 100 ticks.
    - **No switching away:** while a leased lab is short of its compound, or a quad member at home is still waiting to be boosted, the lab worker doesn't turn into a distributor. One already on loan puts its load away and comes straight back.
    - **Back from loan when there's nothing to fill:** a lab worker on loan as a distributor goes back once the spawns and extensions are full, putting any load in the storage first. It used to top itself up and wait by the spawn, full, never emptying, so it never went back.
  - Boosting runs before departure, with at most 100 ticks of local preparation and an earlier coverage deadline when necessary. Missing minerals are skipped; partial or unboosted squads still deploy. Unboosted MOVE makes these bodies much slower.
  - **Targeting (all fighters):** focus goes to the target we kill fastest against the healing that reaches it; targets we can't out-damage come after those we can. Threat alone used to pick his T3-TOUGH healers.
  - **Group choice (quads):** the group that loses a member to us soonest (kill time plus the walk there), so split pairs come first. The group chased is kept unless another dies 30% sooner.
  - **Duel verdict (quads):** retreat is decided as a duel: our fastest kill on the group against their fastest kill on one of us. A member whose boosted TOUGH takes each whole volley, with our healing covering what gets through, can't be killed. Side totals called the fight with a full Harabi quad lost.
  - **Split attackers:** armed hostiles within 6 tiles of each other (chained) form a group, and the quad fights one group at a time.
    - **Which group:** the one holding the tower's target first (`Memory.towerPickedTarget`, the hostile the tower does the most net damage to), then the group it is already chasing (`guardFocus`, no switching back and forth), then the nearest.
    - **Focus:** the tower's target when it is in that group, else the target already chased, else the best target in the group.
    - **Running them down:** when nobody in the fight has melee parts, the quad closes to range 1 of its focus instead of stopping at range 3. At 3 it halted the moment the target was in reach, and every step the target took away put it out of reach again. With melee among them it still stops at 3.
    - **Verdict:** retreat is decided against that group plus any other threat within 7 tiles of the quad, not every hostile in the room. In shardX W1N22 Harabi's two groups at opposite ends of the room read as "lose" together, and the quad held still by the tower instead of beating either one. It still never follows them through the border.
  - **Border hoppers:** when the last enemy in the room leaves over the border, the quad holds where it stands for 5 ticks before its no-enemy routines (healing workers, parking at the controller), ready for the enemy to step back in. It never follows through the border. An enemy gone from mid-room (killed) starts no hold.
  - **Healing workers:** with no hostiles in the room and no member hurt, the quad heals our damaged creeps there (helpers, builders), closest first, moving up to within 3 of them.
  - **Travel:** squads move in **single file** all the way, portals included, to the **staging room**: the last room before the target on a route avoiding claimed and closed rooms.
    - **Line leader:** once the members have come together (one room, all within 3 of each other), the one with the shortest path to the goal leads and each next is the nearest remaining member. The order is kept while the goal and members stay the same, and picked again for a new goal. Before, slot 0 always led, and from the back of the line it had to work its way through the other three.
    - There they form the 2x2 right against the border into the target, on a stretch where the exit tiles and the two tiles behind them in the target are walkable. The spot is chosen once and kept, because recomputed from the moving leader it slid along with it. Forming may take the walk there plus 30 ticks, then the squad goes anyway.
    - **Entry by pairs:** the front pair steps across and one tile further in; the back pair closes up to the border, then follows once the front has made room. The squad finishes as a 2x2 inside, in 3 ticks when unopposed.
      - Members already inside hold and shoot or heal anything in range while they wait. They never retreat during entry: judged alone, the first pair would lose against a larger force and walk back out, which was the shardX E29N36 border bounce.
      - If the back pair still cannot get in after 20 ticks it goes anyway. After 60 ticks the entry is dropped and the rest cross single file.
    - Without such a spot (a narrow exit), the 2x2 forms a few tiles back and the squad crosses in quick single file.
    - A member that crosses alone before the squad has committed to going in comes back out to the others.
    - A single-file leader never waits on an exit tile, which blocked followers coming across.
    - Moving as a 2x2 through open rooms broke formation whenever one member was blocked, and the squad bounced in place (shardX E30N40).
  - **In the target room,** the shared controller moves the squad as a 2x2 footprint, waits for fatigue or occupied tiles, and uses single file at chokepoints. The footprint avoids our own construction sites for blocking structures (Traveler routes around them, so a formation tile on one could never be reached; a quad in shardX W1N22 froze around a spawn site). Two posted squads are included in one room-wide strength decision, and ranged members use mass attack when its aggregate damage beats focused fire. During safe mode they hold the room instead of retreating. Once posted, they never pursue enemies outside the room; idle squads park near the controller. Every member heals the most threatened member it can reach.
  - Individual slots and acknowledged cross-shard manifests replace the ordinary guard's 400-tick order gap. Scheduling includes spawn queues, refill allowance, preparation, terrain, measured travel and different shard tick speeds. Replacements overlap the old squad; long routes pipeline successors before the first wave arrives, and casualties are replenished. Deaths, resource shortages and blocked travel can still cause coverage gaps.
  - **Rampart shell (every young room, attacked or not):** from RCL2 the builder places ramparts over the room's current spawns, towers and storage, plus the `Supply` tile once the storage stands (the tower supplier works from it). They take construction priority over extensions. A rampart costs 1 energy to build.
    - **Repair cap:** helpers, the young repairer, towers and the room's repair target raise the shell to 50k hits (about 500 energy each), or 250k once the room has been attacked. Established rooms (terminal) have no cap here.
    - **Everything else:** other ramparts are neither placed nor repaired in a young room. Towers used to raise any rampart there toward its maximum as the least-hit structure.
  - Terminal construction (or RCL7+ with storage) stops new orders and releases lab/mineral reservations. Existing guards continue defending for their remaining lives. In-flight manifests remain available.
  - Run `guardSquads()` in the game console for member phases, coverage gaps, replacement lead time and boost shortages. Persistent state is in `Memory.guardSquads` and `Memory.guardBoosts`; InterShardMemory uses the independent `guards` key. Deploy all modules to the participating shards before expecting roster handoffs.
- **Controller attackers** (an attacked controller cannot enter safe mode):
  - **Claim hunter** (`system.claimDefense.js`, `creep.claimHunter.js`): in a room of ours without a tower, while another player's creep with CLAIM parts is present and no hunter is out, the spawns hold everything else so energy pools. Then they spawn a hunter of ATTACK/MOVE pairs, as large as the room's spawn energy allows (or the biggest affordable after 300 ticks). It kills claimers first, then other hostiles, and retires once the room is clear.
  - **Safe mode first:** safe mode also fires when such a claimer is within 5 tiles of the controller with an open path to a tile next to it. Further off, the towers have time to kill it. Our ramparts count as closed, public ones too, because `system.defense` closes any within 4 of a hostile.
  - **Walls:** a young room (RCL2+) whose controller is 8+ tiles from its base core gets walls on the controller's free neighbours. Never on planned tiles, and never where a wall would cut a path. Helpers build them right after the spawn (1 energy each) and repair them to 10k hits × controller level. Walls, not ramparts, because ramparts decay.
- **Blocked controller:** while it cannot be upgraded (`upgradeBlocked`), the tower-first hold is lifted so the other structures are placed and helpers build those instead. The tower-less cleanup only removes sites with no progress.
- **Energy flow and budgets** (`system.energyFlow`; console `energyFlow()`): spending follows what a room earns, not storage breakpoints. Energy is counted where it moves: the creep actions (harvest, build, repair, upgrade) and tower repairs are wrapped, and on success they add what they moved to a per-room tally in heap. Harvest is 2 per WORK, boosts included, capped by what the source holds; build 5 per WORK, capped by energy carried and progress left; upgrade 1 per WORK (15 at RCL8); repair 1 per WORK, capped by hits missing; a tower repair 10. Every 10 ticks the tallies go into rolling averages (half-life 2,000 ticks) per home room. This replaced reading every visible room's event log each sample (spiky; a few CPU a sample on shard2). Deposits aren't counted, since the same energy is moved two or three times on its way.
  - **Earned:** energy harvested by its creeps (remote mining included).
  - **Spent:** upgrading, building and repairing (its creeps and its towers), and spawning (every successful spawn, counted at the spawn).
  - **Stored:** storage plus terminal energy.
  - **Unaccounted** (in the report): income less everything counted. That covers energy harvested and left to decay on the ground, tower shots and terminal exports.
  - **CPU** (in the report): the cost of each sample, and the counting's own overhead per tick, timed by the wrappers on one tick in 100.
  - **Budget** (energy per tick for optional work, after 300 ticks of data):
    - **With a storage** (feedback on what is stored): what optional work costs now (upgrading, building, repairing) plus the change in storage, plus a correction toward the reserve. Stored energy above the reserve is spent over 10,000 ticks; a shortfall is rebuilt over 3,000.
      - **Why storage:** every other drain counts through the storage change: power processing, terminal shipments and sales, towers, decay. The first version used income less spawning and missed those (20-56/tick in shard2's RCL8 rooms).
      - **Steady state:** a room holding steady at its reserve has a budget equal to what it spends now.
    - **Without a storage:** income less spawning.
    - **Reserves:** 20k at RCL4-5, 50k at RCL6-7, 250k at RCL8.
  - **What it sets:**
    - RCL5-7 upgraders: one always (its 12-WORK module comes off the budget first), and up to 4 more modules from what is left. Rooms under attack keep their one upgrader below RCL8 too.
    - Workers before links: the budget less the dedicated upgrader's share.
    - Repairers at every level (a working creep is counted at 80% of its WORK a tick): what is left after upgraders, at most 3 (2 at RCL8, so a surplus can't swamp shard2's CPU). They can rise above the old storage tiers to spend a surplus on ramparts, and drop to none in a room short of its reserve. Rampart caps (25M/50M flags, 290M) still hold. While the CPU governor is shedding, the budget can only lower the count.
    - Rooms without a storage losing over a fifth of their income unaccounted (left to decay on the ground) get another distributor, up to 3.
    - A sponsor with a negative budget sends no support haulers.
    - Workers in rooms before links (1-8).
    - Hardened shardX rooms: repairers from up to half the budget, at most 3, and no new ring sites while the budget is spent.
    - Until a room has the data, the old storage breakpoints apply.
  - **Why:** shardX W1N9's fortified ring kept up to three repairers on a two-source room until its storage was empty. Then (under 50k) it had none, and the ring rotted.
- **Young room spawning** (`spawn.BuildCreeps.js`, rooms below RCL5): bodies are sized to the energy on hand, not the full capacity, so a room spawns as soon as it can afford a useful body.
  - **Controller-wall repairs:** built walls adjacent to the controller keep one local repairer staffed, even with upgrade focus. After energy logistics and one upgrader, it takes priority over extra upgraders and builders. It continuously strengthens the weakest controller wall beyond the helpers' initial hit target, and is exempt from optional CPU throttling.
  - **Fitting:** a chosen body that would still cost more is trimmed to fit.
  - **Bootstrap** (no storage and no container at any source yet, e.g. a fresh RCL1 room without a sponsor):
    - **Harvesters are carrying generalists:** the 300-energy `[WORK, CARRY, CARRY, MOVE, MOVE]` unit, or 2–3 of those blocks with more energy, at most 3 per source (fewer if the source has fewer free tiles).
    - **What they do:** pick up energy lying within 5, harvest, then fill the spawn and extensions, then build (the container at their source first), then upgrade. Next to the source they place its container site.
    - **Never cut down:** the spawn waits for 300 energy rather than making a creep that can't carry. No distributor, upgrader or builder is made yet, since those only take energy from containers and storage.
    - Once a source container stands, the miners' economy below takes over.
    - **Before:** harvester bodies were cut down to the energy in the spawn: at 150 a `[MOVE, WORK]` with no CARRY, which drops everything it harvests. The 5-WORK rule then kept ordering more (shardSeason W1N7: six of them and over 5,000 energy on the ground, with the distributor and upgraders idle).
  - **Harvesters:** each source is mined to 5 WORK (its full 10 energy/tick). Early bodies (RCL1–2: 2–4 WORK) can't reach that alone, so a source gets more harvesters until it has 5 WORK or no free tile. One harvester per source used to leave a third or more of the energy unmined.
  - **Supplier:** only with a storage and towers. It only takes energy from the storage; before RCL4 the distributor fills the towers. It used to be spawned for any `Supply` flag, which auto-build places early, and then had nothing to pick up. On its tile it feeds the towers first, then tops up the spawn(s) beside the tile (two intents a refill, where a distributor walked there and back for each 300 a spawn takes), and picks up energy dropped on its own tile.
  - **Repairer** (besides the controller walls): only for something it would repair: a damaged non-road structure, or a container below half. Roads are patched by passing creeps, and source containers by their harvesters; other walls and ramparts aren't raised here. Decaying roads used to keep a repairer alive permanently, and it spent its energy on walls.
  - **Roles before links:** harvesters (miners), distributors, **one dedicated upgrader, always**, and workers.
    - **The upgrader:** reaching RCL8 matters most. It is spawned right after harvesters and distributors, sized to the room once a distributor fills the extensions, and takes energy like the workers (dropped piles first). Only one: five upgraders took the energy while one small builder worked through the sites (shardSeason W24N8 at RCL3, 9,000 energy on the ground). Bootstrap mode (no containers yet) has none; the harvesters upgrade.
    - **Workers** (the `builder` role, `creep.workV2`): upgrade first when the controller's downgrade timer is below 30% of its full value (at most 10,000), else build, else upgrade. Energy from dropped piles first when about as close as a container (it decays), then containers and the storage, walked right up to (working range 3 is only for building and upgrading; W24N8's workers stood 2–3 tiles from the storage, empty). Bodies of WORK/CARRY/MOVE blocks (up to 8) sized to the room's full energy once it has a worker and a distributor; the first one at whatever the spawn holds.
    - **Positioning:** workers (and early upgraders) go to the controller or a site only as far as working range (3), and are parked (`onPoint`) on a tick they worked there, so others path round them to another free tile in range and can't swap them aside. Two workers in a line to the controller used to swap places every few ticks, the one behind always out of range. Roads patched in passing don't count as working.
    - **How many workers:** about 6 WORK per source, plus one for every 3,000 energy waiting (source containers, dropped energy, the storage), at most 8.
    - **Distributors:** a second one while the one there is under half the size the room affords (a distributor made when the spawn held 100 stayed 1 CARRY), at full size. They pick up dropped energy too.
    - Repairers for the controller walls, the tower supplier (storage and towers) and bootstrap mode are unchanged.
  - **Helpers:** each sponsor helper in the room stands in for a worker (the room keeps one of its own).
  - **Bodies for unpaved ground.** Young rooms have no roads, and off-road each WORK and each loaded CARRY adds 2 fatigue per plains tile (10 on swamp) while each MOVE removes 2. Bodies are whole blocks sized to the energy on hand; MOVE is never cut to make a body fit.
    - **Upgrader / repairer:** `[WORK, CARRY, MOVE]` blocks (up to 8 / 6). Full speed empty, half speed loaded; they work in place most of their life.
    - **Builder:** `[WORK, CARRY, CARRY, MOVE, MOVE]` blocks (up to 5). It walks between sites all day: full speed empty, two-thirds loaded, and a load lasts twice as long. Below 300 energy it gets the basic block.
    - **Distributor:** CARRY/MOVE 1:1, sized to the energy (up to 8 pairs, 400 per trip). It used to stay at 150 carried whatever the room could afford.
    - **Harvester:** up to 5 WORK, one CARRY (it harvests straight into its container; the CARRY builds and repairs it), MOVE for half the rest. Made at full size whenever energy still comes in (another harvester at work and a distributor to fill the extensions): the spawn saves up for it. Only with no income does it take what fits, and never without CARRY. A source with every tile held by undersized harvesters retires the smallest once a full one is affordable. At its source a harvester is parked (passing creeps path round it), and it only walks to the storage when full: swapped off its tile with a few energy, it used to walk them home, and W24N8's far source container was never rebuilt. Sized to the energy on hand, W24N8 (shardSeason) got four 1-WORK harvesters on one source after a bad patch, and that source stayed a third mined for their whole lives.
    - **Before:** the worker body dropped MOVE parts to fit, so 800 energy gave 5 WORK, 5 CARRY and 1 MOVE, crossing one tile every 5–10 ticks off-road.
    - RCL5+ rooms (`spawn.BuildCreeps5`) keep their bodies: their miners and upgraders work from links in place, and distributors and mules are storage-sized.
    - **RCL5+ builders** (`spawn.BuildCreeps5.builderMax`): a room on links with construction sites and at least 20,000 stored keeps a dedicated worker (the `builder` role above, taking from the storage), two with over 20,000 progress left and 50,000 stored. It spawns after miners, mules, distributors and the supplier, before upgraders and repairers. Mules only built once every spawn, extension and tower was full, which with busy spawns was never: shard3 E29N43 left a power spawn and an extension site untouched for days mid migration, with 100k stored.
  - **Swamp roads** (`system.swampRoads.js`): the one exception to "no roads before the terminal".
    - **Measuring:** every tick, each of our creeps held by fatigue on a swamp tile without a road counts as a creep-tick lost there.
    - **Building:** every 1,500 ticks, tiles that cost at least 100 creep-ticks get a road site, at most 3 per pass. A swamp road costs 1,500 energy, so only the worst tiles qualify.
    - **Timing:** only once the room has a tower (before that only spawn and tower are built).
    - The builder keeps these sites in young rooms, and the road planner takes over when the room has its terminal.
  - **Harvester cost bug:** the harvester body never paid for its first CARRY, so it always cost 50 more than the energy it was sized for, could never be afforded, and blocked every other role. shardX E29N36 sat at 400/400 energy spawning nothing.
  - **Own creeps only:** the room counts only creeps homed there for its no-creeps-left fallback; visiting helpers and guards no longer hide that it has none.
- **Previous owner's leftovers:** structures another player left in a room we own are destroyed by auto-build, and the room is replanned fresh. Otherwise the planner adopted their storage as ours and our own core was never built.

## Retiring rooms (one-time)

`system.retire.js` retires the least energy-efficient rooms so CPU can be moved to shardX. The targets are in `KEEP`: shard1 keeps 7 rooms, shard2 keeps 25. Other shards are untouched.

- **Measuring** starts by itself on those shards when the code is deployed and runs for 5,000 ticks.
  - Every 10th tick, each visible room's event log is read. Energy harvested from sources is credited to the harvester's home room, remote mining included.
  - The home room's CPU average is sampled at the same time.
  - Efficiency = energy harvested per tick ÷ CPU per tick.
- **`retireRooms()`** prints the ranking and the plan (a dry run). Rooms are dropped worst first until the keep count is reached.
  - It never takes the last room on the shard holding one of the 7 base minerals (H O U L K Z X), so every compound can still be made and sold.
  - Rooms without enough data, and an expansion in progress, are kept.
  - It warns about power creeps homed in a room that will be retired.
- **`retireRooms('now')`** unclaims every room still draining on that shard straight away, through the same finish (orders cancelled, creeps, flags and Memory removed, operators unassigned). Whatever is still in their storage, terminal and factory is lost.
- **`retireRooms('confirm')`** starts it once measuring is done. `retireRooms('cancel')` stops rooms that haven't been unclaimed yet, and `retireRooms()` then shows progress. A retiring room:
  - only replaces its refill, supplier and miner creeps, plus one drain hauler (16 CARRY) that moves factory and storage contents into the terminal;
  - runs no remote mining, flag commands, expansion sponsorship, reactions, terminal requests or sales, and nothing is sent to it;
  - ships everything from its terminal to the nearest kept room on the shard (goods first, energy last, with transfer costs paid from its energy);
  - once storage, terminal and factory hold under 5,000 (or after 30,000 ticks): cancels its market orders, unclaims, removes its creeps and flags, and cleans its Memory entries. Structures are left standing.

## Settling shardX (one-time)

**On/off switch:** `ENABLED = true` in `system.shardX.js`, so a deploy doesn't switch it off. `Memory.settings.shardX = false` switches it off on that shard without a deploy.

**While switched off:**
- **What stops:** no scouting, claiming, helpers or guard squads, whatever mode shard2 has saved. Its queue is cleared, and the guard squads stop treating shardX rooms as targets.
- **Recall:** everything still bound for the portal is recalled (`creep.recall.js`). It walks home; boosted creeps unboost at a free lab, dropping half the compounds for the salvager; then it recycles at a spawn. A creep already on the far side retires there.
- **Lost targets generally:** guard squads whose target room is lost (not graduated) are recalled the same way.
- **To resume:** remove `Memory.settings.shardX = false` (or set it to `true`), then `shardX('scout')` / `shardX('claim')` on shard2.
- **Quads only during a claim:** a shardX room is guarded by quads only while shardX is on, in claim (or done) mode, and the room is still one of its targets. Otherwise the quad target is dropped and its members are recalled. Before this, the old E29N36 target outlived the attempt and restarted quads when shardX was switched back on to scout.
- **Attacked-room flags expire:** a room flagged as attacked loses the flag once it's no longer ours, so a lost room can't re-arm quads later.

`system.shardX.js`, controlled from the shard2 console. shard1 and shard3 follow shard2's mode through InterShardMemory. The same code must also run on shardX.

- **`shardX('scout')`:** shard2, shard1 and shard3 each send one 1-MOVE scout every 100 ticks. They rotate through the nearest highway corner of each of their homes, and the scout comes from that home.
  - Every corner near our rooms has single-tile portals to the other shards. The scout steps into the shardX one; a corner without one is noted and skipped.
  - Sending pauses while shardX reports 15 scouts alive (shardX has little CPU).
- **InterShardMemory** goes through `runtime.ism.js`. It keeps one merged copy of this shard's data in heap, so systems writing their own key on the same tick (`pc` power creeps, `xs` shardX) no longer drop each other's. Before this, shardX's candidates never reached shard2. Other shards are read at most once per tick.
- **Memory between shards:** Memory is kept separately on each shard, so a creep publishes its memory (including its shard) in its shard's InterShardMemory just before entering. shardX gives it that memory on arrival. Failing that, shardX infers the role from the body.
- **On shardX, scouts explore** nearest-first, skipping rooms claimed by others and source-keeper rooms.
  - A 1-MOVE scout moves at full speed on any terrain, like the claimer (CLAIM, ATTACK + 10 MOVE), so its life used when it enters a room measures the real trip from its home's spawn.
  - Each room is tagged with the fastest trip seen: home as shard:room, arrival room, and ticks to the controller (life used + range).
  - Scouts go up to 600 ticks out (a ring past the claim limit, so edge rooms' neighbours are known).
  - Every room is also recorded in `Memory.expandIntel`, `Memory.badRooms` and `Memory.remoteIntel`.
- **Candidates:** the auto-expansion rules (the base planner must fit, 2 checks per 100 ticks), plus a controller reachable within 500 ticks. Highway and source-keeper rooms count as known neighbours, since nobody can claim them.
- **Spawn priority:** a home's spawns take shardX orders (scouts, claimer, helpers) before its own auto-expansion support.
- **`shardX('claim')`:** stops scouting. shard2 picks the 3 best candidates, each from a different home on any home shard, spaced like auto-expansion.
  - Each home's own shard sends a claimer through the same corner, and **helpers from the start**: 4 at a time until shardX reports a terminal, so they arrive loaded and work the moment the room is claimed. From then on shardX's own auto-expansion takes over.
  - **Claimers until claimed:** a new claimer goes once none is on its way (on the home shard or reported on shardX) and the last one has had time to arrive (the trip plus 150 ticks, at least 300).
  - **On arrival** (`creep.claimer.js`, shardX targets):
    - **Reserved by another player:** the claimer wears the reservation down with `attackController` (a tick per CLAIM part per tick), then claims. Once shardX reports the reservation, the next claimer is a breaker with as many CLAIM parts as the home can afford (19 at RCL8).
    - **Owned by another player:** never attacked. It's reported, the target is dropped, and the next best candidate takes its place. The lost room and its neighbours aren't picked again for 50,000 ticks.
    - **Any other refusal** is reported (`er` in shardX's progress), and claimers keep coming.
  - **Spacing:** two neighbouring candidates are never both picked; picks stay more than 2 rooms apart.
- **Reclaiming a lost room.** shardX remembers every target it has held. One that is no longer ours (declaimed by an attacker) is reported as lost, with the armed player creeps in it and the controller's attack block (`upgradeBlocked`).
  - **Notice:** shard2 logs it and sends a `Game.notify`. If every room had its terminal (mode `done`, when support had stopped), it switches back to `claim`.
  - **Quads first:** the lost room stays a guard-quad target even without an attack flag, and quads already bound for it are no longer recalled (they used to be, as for any lost room).
  - **Claimer and helpers wait** while armed players are in the room and none of our guards is, and while the controller's attack block would outlast the claimer's trip. Then claimers keep coming until it's ours again, a reservation is worn down as for any claim, and helpers follow.
  - **Taken by another player** (they claimed it): dropped and reported as before; it can't be claimed without attacking their controller.
  - `shardX()` shows a lost target as "lost: reclaiming", with the hostiles and the controller block.
- **Fortified rebuild after a loss** (`shardX.fortified`, `base.builder`): shardX counts each loss of a target (`Memory.xs.losses`). Once reclaimed, the room builds only towers, ramparts over its towers (and over a spawn it still has), and walls on every free tile around its controller, wherever the controller is, until its second tower stands (RCL5).
  - **Removed sites:** every other site is removed, even partly built ones (spawn, extensions, roads, swamp roads).
  - **Who carries the room:** the sponsor's helpers and guard quads, as they do until the terminal.
  - **Why:** E22N32, W1N22 and W1N9 were overrun repeatedly by Harabi. His claimers went for the controller, and his 25-WORK dismantlers (about 1,250 structure damage per tick, no healing) took down spawns and extensions, which cost 15,000 and 3,000 energy each to rebuild. One tower at close range kills such a dismantler in about 9 ticks; two halve that.
  - **Extra helpers:** while a room is fortified, its second supporting room (the helper home that also builds its second guard quad) keeps 2 more helpers there, on top of the sponsor's 4. The sponsor counts only its own helpers, so the extra ones add to its 4 rather than replacing them.
  - **Hardened from RCL5** (`shardX.hardened`): a fortified room (lost before, marked by hand, or a promoted focus room) at RCL5 or above, where progress slows, also gets the following. Its outer ring follows the rule for every room (one tile from RCL6, deeper from RCL8; see Base layout), ramparts only.
    - **An outer rampart ring** (`base.builder.ringTiles`, kept with the plan): open tiles just outside the planned base footprint (planned structures and roads within 13 of the core, plus the tiles round the controller when it is that close), on the side reachable from the exits. That includes gaps between the base and the controller. Defenders get cover all round. Ring sites go down after the planned structures each pass.
      - **Next to exits:** nothing can be built within 1 tile of an exit. There the barrier moves inward onto the base's own tiles (ramparts on its roads and structures), further in while those are that close too. W1N9's base runs up to its north exits and its first ring had gaps there.
      - **Ramparts only:** the ring is never built of walls. An earlier version made every other outer tile a wall when the ring outnumbered what its repairers kept up (W1N9: 34 ramparts and 38 walls). Defenders can't stand on walls, so they found no posts, and the defence failed.
      - **Old ring walls replaced:** a constructed wall still on a ring tile is destroyed and replaced by a rampart (placed the next pass), one a pass. It only happens while the room is quiet (no armed hostiles, not under attack) and every ring rampart holds at least 100k hits, so each new rampart is built up before the next wall goes.
      - **Only where an enemy can get to:** a ring tile is kept only if an enemy can reach a tile next to it from an exit without crossing another ring tile. A corridor between the base and the room's edge walls is sealed at its mouth, not ramparted along its length (shard2 E3N18's west side, about 90 of 189 ring tiles). The ring is recomputed every 5,000 ticks.
      - **Every tile closed:** a ring tile gets its rampart whatever stands on it (over a structure or road). W1N9's ring had gaps on wall tiles where roads were built later, and on edge tiles beside its north exit under extensions.
    - **Free repairs:** no young-room rampart cap; its ramparts and walls always count as repair work. Repairers follow its storage: 1 under 50k energy, 2 under 150k, 3 above. The shared repair target is re-picked every 50 ticks, so the lowest gets the next work; repairers used to pour everything into one rampart (W1N9: 5,600 to 379,000 hits).
  - **Manual:** on shardX, `shardX('fortify', ['W1N22'])` marks rooms by hand, `shardX('unfortify', [...])` clears them, and `shardX('fortify')` lists them.
- **Walled-in controllers** (`creep.breach`): the attacker leaves our old walls up round a lost decoy's controller so it cannot be retaken, and a remote's controller can be walled off too. shardX target claimers carry an ATTACK part and break through the same way, as do their many-CLAIM breakers; E28N31's claimers kept stopping behind 1-hit walls. Decoy claimers carry an ATTACK part (and their WORK part); reservers get one when a reserver before them found the way blocked (`Memory.remoteIntel[room].cw`, kept 20,000 ticks). Either plans a path to the controller where walls and others' ramparts can be crossed at a cost (the weakest cheapest, next to the controller or further out) and breaks the first one on it: dismantled with WORK, else attacked. Checked at most every 10 ticks per creep.
- **Bait rooms** (`system.bait`, `creep.xBait`): decoys around the targets that use our spare GCL to spend the attacker's time rather than ours. They run while shardX is claiming or done.
  - **Which rooms:** every room within 3 of a target that has a controller (1-source rooms too), isn't owned or reserved by another player, and isn't a highway or keeper room. Up to 10 per target, nearest first; rooms we already hold come first.
  - **Everywhere else:** every other room any home has scouted on shardX is a bait room too, if a claimer reaches it in time. Each is sponsored by the home with the fastest scouted trip, through that home's corner. Up to 80 are reported, nearest trips first. Rooms around the targets and bait centres come first and keep first call on the free room slots, and the targets' own claimers, helpers and guards are still ordered before any bait creep.
    - **Spawning:** each home queues at most one bait order at a time (the spawn queue holds one per home), so every home with free spawn time takes part.
    - **CPU:** shardX has little CPU. No new bait claims while its CPU governor sheds anything or its bucket is under 4,000; rooms already held keep their creep. Bait creeps are economy tier, so the governor thins them before essential creeps.
  - **One creep per room:** the target's sponsor sends it through the target's corner. To claim: CLAIM, WORK, CARRY, 3 MOVE (900 energy), only where the estimated trip leaves it 50 ticks at the controller (a CLAIM creep lives 600). Once the room is ours, replacements are 3 WORK, 2 CARRY, 5 MOVE (650 energy, 1,500 ticks).
  - **Spawn site:** from the claim on, it keeps a spawn construction site in the room, built to about 200 energy below RCL3, and finished with the rest of the base from RCL3. The attacker ignores rooms without a spawn, tower or worker. A site that gets destroyed is placed again after 1,500 ticks at the earliest, so each room costs at most about 200 energy per 1,500 ticks. Order of work: controller walls, spawn site, tower, upgrading.
  - **Controller walls:** from RCL2 it walls the free tiles next to the controller and keeps those walls at about 2,000 hits (about 20 energy each), building and repairing them before anything else. A lone declaimer can't reach the controller; the attacker has to bring something that breaks a wall.
    - **Never in the way:** no wall goes on a tile next to a source. If the ring would cut off any part of the room (a source, the upgrading tiles, an exit), none are placed.
    - **Reclaiming:** a bait claimer that finds the controller walled in (our walls, after the room was lost) dismantles the weakest one first.
  - **What it does:** claims, then harvests and upgrades. From RCL3 it places one tower 2-4 tiles from the controller, builds it, and keeps it full before upgrading again (it is a real tower and shoots).
  - **Full-looking bases:** the attacker went past bare decoys for the primary rooms, so from RCL3 a decoy gets a normal base plan (one plan on the shard every 20 ticks, with CPU to spare; a one-source room just has no upgrade miner's tile), and its creep builds it.
    - **One site at a time:** one open site in the room (walls too), and none placed while the shard has 50+ sites, so the main rooms keep theirs under the 100 cap. Kinds in order: tower, spawn, extensions, links, observer, storage, labs, power spawn, terminal, factory, nuker, as many as its level allows. No ramparts or roads: they need upkeep for ever.
    - **The creep's priorities:** the controller when its timer is under 30% of full (until 50%), then walls, the spawn site's first 200 energy, the tower (and keeping towers full), the base. Below RCL3 it upgrades instead of building, so the tower comes first; with all its level allows built it upgrades too.
    - **Own creep:** a decoy's built spawn keeps one bait creep of its own going (`system.bait.keepLocal`, checked every 10 ticks): the same job for that room, as large as the room's energy pays for (300, which a spawn regains by itself, up to 1,250: 5 WORK). Its workers fill the spawns and extensions up to that before building on, after the controller timer, walls and tower. None while armed hostiles are in the room or the bucket is under 1,000. A creep from the sponsor doesn't count against it and works alongside it, though the sponsor orders none while any bait creep is bound for the room.
    - **Otherwise for show:** a decoy's spawns run no room upkeep (`system.spawning` skips the room), and it is nobody's home for remote mining, roads, scouts, guard squads or the energy ledger, so a built-up decoy costs next to no CPU beyond its one creep and its towers.
  - **Nothing else:** no helpers, guards or quads, no swamp roads, and never safe mode (it would take the shard's one safe mode from the real targets).
  - **Upgrade block:** no creep is sent while the controller's upgrade block would outlast its trip. A creep that finds the controller blocked, or owned or reserved by someone else, notes it (the room is skipped until the block ends, or for 1,500 ticks) and is recycled.
  - **Fleeing:** it uses the shared escape logic, and waits outside its room while armed hostiles are in it, so the attacker has to keep coming back.
  - **GCL:** a claim is only sent into a free room slot. Every home shard publishes its room count (`rc`). shardX sums them with its own rooms, keeps a slot for every target not held right now (it needs one to be reclaimed), subtracts bait claimers already on their way, and reports the rest (`bf`). A claim refused for GCL stops bait claims for 5,000 ticks.
- **`shardX('focus', ['W1N9'])`** (shard2): all in on the named targets.
  - **Bait centres:** the other targets are dropped, and become bait centres. The room itself, and every room within 3 of it, keeps one bait creep from its old sponsor. An owned centre is marked a bait room on shardX: nothing more is built there and it never takes safe mode. Bait claims there need a free GCL slot like any other.
  - **Their quads:** squads for the dropped rooms that are still entirely on the home shard (spawning, boosting, on their way to the portal) go to the first focused target, boosts and all. Squads already over the portal stay and defend their room until they die.
    - **Manifests:** a moved squad's manifests (the memory its members get on the far side of the portal) name the new target too, and a member already over the portal follows its source shard's manifest when the destination there changes. Without this, two boosted quads moved to W1N9 crossed with their old destination and headed north for W1N22.
  - **Their claimers, helpers and guards:** those not yet through the portal go home and recycle. The ones already on shardX finish their lives there.
  - **More help for the focus:** the sponsor keeps 6 helpers there instead of 4. While the room is fortified, the second home keeps 4 instead of 2.
  - **Focus shifts** (`shiftFocus`, checked every 25 ticks on shard2): when the one focus room's controller is attacked (upgrade block) or the room is lost, the focus moves to the held 2-source bait room furthest along (level, then progress; 1-source rooms and rooms blocked themselves are skipped). It shifts again on every attack, so rooms keep being tested and the attacker can't tell which one is the real one.
    - **New sponsor:** the home that runs that decoy builds it up with the fortified rules (shardX un-marks it as bait and marks it fortified). Until shardX reports on it, it counts as already held: no claimer is sent to a room that is ours.
    - **Old focus:** becomes a bait centre, with its decoy ring kept by its old sponsor.
    - **Quads:** they move to the new focus, including ones posted on shardX (their manifests are rewritten and they follow), when the new sponsor is on the same shard. A sponsor on another shard builds its own; in focus mode the focus room always gets quads.
    - Logged, notified and listed by `shardX()` (the last 3 shifts).
  - **Promotions** (`promoteBait`, every 500 ticks on shard2): while no target is attacked (no upgrade block, not lost, no armed players in it), a held 2-source bait room whose full base fits (the base planner, checked once per room on shardX) becomes a full target, built as a normal room (not fortified).
    - **Sponsor:** the home that runs that decoy, only if it is not still building up another target (its helpers run until that target's RCL5 structures stand). One promotion per home at a time.
    - **Where:** never within 2 rooms of another target. Furthest along first (level, then progress).
    - The room is claimed already: helpers and guards follow as for any target, it leaves the bait rooms, and shard2 switches back to claim mode (no fresh automatic claims) until it has its terminal.
  - `shardX()` shows the centres; `shardX('reset')` clears them.
- **Pests** (`system.nuisance`, `creep.xNuisance`): every shardX room seen reserved by Harabi (and nobody else) in the last 10,000 ticks gets one CARRY+MOVE creep (100 energy), while shardX is claiming or done.
  - **Why:** HarabiBot (public v2 source) treats any foreign creep with a CARRY part on its remote rooms or paths as a threat: those remotes turn unsafe and a remote-defense mission opens.
  - **Up to date:** shardX refreshes the owner and reservation of every room in sight every 100 ticks, not only rooms scouts pass through. A bait creep that finds its room owned or reserved by someone else records it before recycling, so a room Harabi reserves switches to a pest room on the next report.
  - **Sponsor:** the home that scouted the room (fastest trip) sends it through its corner. One per room at a time, one order per home at a time, at most 15 rooms. None while shardX is short of CPU.
  - **Behaviour:** it flees anything with damaging parts, and waits outside the room while armed hostiles are in it. In the room it takes energy from the fullest container and drops it on a tile next to that container, preferring one 2+ tiles from the source: HarabiBot's haulers only pick up dropped energy within 1 of a source, so elsewhere it just decays. It retires once the room is no longer Harabi's reservation.
- **`shardX('candidates')`** (shard2) lists the candidates shardX reports (up to 30): room, score, trip ticks, sponsor and corner.
- **`shardX('claim', ['E19N28', 'E22N31@E32N33', 'W1N22'])`** claims the named candidates instead of automatic picks.
  - Each room must be one of shardX's reported candidates.
  - **Sponsor:** by default the home with the fastest scouted trip. `ROOM@HOME` names another home on shard2 instead; it goes through that home's nearest corner, the trip is estimated from the room distance, and it must stay within the 500-tick claim limit. A sponsor on another shard can only be the scouted one (`ROOM@shard3:E29N43`).
  - Sponsors must all differ, and a warning is shown when picks are within 2 rooms of each other.
  - Hand-picked targets aren't refilled: one lost to another player is dropped and reported, and you pick its replacement. A plain `shardX('claim')` goes back to automatic picks.
- **Status** (`shardX()` on shard2) shows what blocks each target: another owner, another player's reservation and its ticks left, or a refused claim.
- **`shardX('cancel')`** stops everything; **`shardX()`** shows status on any shard.
- **`shardX('reset')`** (works while switched off) forgets the whole attempt before a fresh start.
  - **On shard2:** clears the mode, targets, orders, travellers and quad targets for shardX rooms, and what shard2 publishes to the other shards. Quad members still on shard2 go home, unboost and recycle.
  - **On shardX:** clears its orders and attacked-room flags.
  - Creeps already on shardX are left alone. Scouted map data (portals, rooms seen) is kept.

## One creep per job with several spawns

Every spawn in a room runs its spawn checks on the same tick, but a creep ordered with `spawnCreep` only shows up in `Game.creeps` on the next tick. Each spawn used to see the job as unfilled, so a room with 3 spawns could order 3 remote miners for one source. The remote-spawn check that was meant to stop this compared a space-joined list with `!=` and never matched.

`spawn.state.js` wraps `StructureSpawn.prototype.spawnCreep` once per global. After a successful order (dry runs excluded), it calls `runtime.cache.notePending`, which adds a placeholder creep (`pending: true`, `id: ''`, the ordered memory) to every census for the rest of the tick:
- `homeCreeps(room)`: remote, power, scout, claimer, ranger, harasser and other special spawns
- the room creep list used by the room spawners
- the per-role counts in `buildSpawnRoleCache`

So a job one spawn already took counts as filled for the other spawns, for every role, including roles added later. Assault healers are never paired with a placeholder (it has no id yet). The `creepInQue` queue still blocks repeated orders until the spawn finishes.

**Opaque creep names.** Creep names are public, and the spawn modules name creeps `<role>_<spawn>_<tick>`, which tells an opponent what each creep does and where it came from. The same `spawnCreep` wrapper replaces every real order's name with 8 random letters and digits. Names are unique against living creeps, leftover creep memory and names already ordered this tick. The role stays in creep memory, which only we can read. Dry runs keep their name. Creeps spawned before this change keep their old names until they die.

## Room staffing (RCL5+)

**Links by role** (`system.links`). Two receivers keep a purpose: the **upgrade link** (nearest within 4 of the controller; upgraders draw from it) and the **storage link** (the hub beside the storage). Every other link is a **sender**. Roles are kept in `Memory.linkRoles` with the structure lists, and creeps ask by purpose (`upgradeLink`, `storageLink`), not by position in `Memory.linkList`.
- **Transfers:** each sender off cooldown sends to a receiver with room enough to be worth a transfer (400: a link loses 3% and cools down a tick per tile), the upgrade link first (at RCL8 the storage link first), the amount it can take; receivers fill once per tick (what is on its way counts). A full sender also sends a smaller load (100+), so the miner beside it never drops its energy. This replaced fixed pairs: with three links (RCL6) the storage link took the second source link's place and received nothing, the upgrade miner dropped its energy whenever the controller link was full, and every such room kept a scraper.
- **The upgrade miner** stores in whichever link beside its spot has most room (its assigned link otherwise).
- **The hub link is the first energy pickup** (`creep.logistics.overflowSource`): distributors, mules, repairers, upgrade suppliers and workers take from the storage link before their own link, the storage or the terminal, whatever it holds.
- **Scrapers** are no longer kept in every room with under 4 links: one is spawned only while 500+ energy lies dropped within 3 of the sender links.
- **The upgrade supplier** (below RCL8): 8 CARRY (400 carried), MOVE for full speed on roads loaded, and only the WORK the room can afford: what the energy budget (`system.energyFlow` staffing, `spare`) has left once its upgraders and repairers are paid for, at 80% duty, 0 to 10 (2 until the budget is trusted). A room spent out gets a pure hauler; the old 50-part body (10 WORK) out-spent shardX W1N9's 20 a tick income. It fills the upgrade link when that and the upgrade miner's links all hold under 200 (nothing is coming its way), or when the link is dry (under 100) with an upgrader in place within 4 tiles of it out of energy, whatever the miner's links hold (under 400 they send nothing yet; not under attack, when upgraders hold on purpose). Otherwise it fills the power spawn when it needs energy, and otherwise upgrades the controller itself. At RCL8 it keeps its carry body and only runs power.

**Essentials always spawn first** (`spawn.essentials.js`). A room with a storage needs three kinds of creep to keep its energy chain alive:
- a distributor or mule, which refills spawns and extensions from the storage
- a tower supplier, if it has towers
- a storage miner, except in maintenance mode. A room with a storage but no links yet (`spawn.BuildCreeps`) needs a harvester instead, its kind of miner. It used to need a storage miner too, which that spawner never makes: shardSeason W24N8 stood down every scout and remote creep from the day its storage stood, and never mined a remote. Before links, a room with harvesters at work and energy stored but no distributor makes the distributor first, at whatever the spawn holds.

While any of these is missing:
- **Other spawn paths stand down:** flag commands (power, claims, assaults, rangers), remote mining, scouts, highway patrol and observer harassers. Previously a harasser could take the first energy a collapsing room scraped together.
- **Missing roles go first:** the room's staffing spawns them in this order: refill, supplier, miner.
- **Body size:** bodies are sized to the energy actually in the spawns and extensions, not the room's capacity. Previously an RCL8 room with near-empty extensions waited forever for a 1,600-energy mule while it had no supplier.

Counts are kept low by putting work into bodies, not creeps:
- Upgraders turn extra count into 12-WORK modules on one body (`GetUpgraderConfig`), so a higher upgrader count usually means larger upgraders, not more of them.
- Repairers use a full 50-part body (16 WORK / 17 CARRY / 17 MOVE) once storage is at 450k+ and the room can afford it. Operator rooms with 700k+ storage staff 3 of them, matching the old 4 × 12 WORK.
- The distributor (32 CARRY / 16 MOVE) and supplier (8 CARRY / 4 MOVE) scale with room energy, for fewer round trips per refill.
- The second mule (storage ≥ 225k) is staffed only while there are construction sites.
- The salvager (RCL5-7) is staffed only when there's something to collect: tombstones with ≥ 200 resources, ≥ 1,000 dropped resources, or a weak attack in progress (`roomsPrepSalvager`).

Rooms below RCL5 are limited by spawn energy rather than creep count. Their worker bodies already use nearly all available energy, so they keep the existing counts.

## Automatic base layout

Every owned room is laid out automatically. Rooms no longer opt in. `base.planner.js` is a pure planner: it works on terrain and structure arrays only, with no PathFinder. `base.builder.js` stores the plan and places sites. `tool.generateBase.js`, the old 2,500-line generator, is now a small wrapper.

- **Only hard requirement:** a free 3x3 next to a source.
  - Centre: the Supply tile, where the supplier stands.
  - Ring: storage, spawn and 6 towers. The spawn keeps a free tile outside the core for its other creeps; the supplier spawns straight onto the Supply tile.
  - **The Supply tile is the supplier's:** every spawn order that gives no directions (far miners, haulers, reservers, guards, helpers, quads, bait) gets the normal spawner's, which leave out the Supply tile (`spawn.state` `defaultDirections`). Creeps waiting in their home room, for a disabled or unsafe remote or for tower repairs, park 4–8 tiles from the storage, off roads, structures and the plan's Supply and miner tiles (`combat.tactics.parkAtHome`). They used to stop within 3 of the storage, wherever that was. A far miner counts as parked (never pushed aside) only in its remote room, so at home the supplier can swap it off. One already on the tile is walled in there for good (every neighbour is core), so the supplier has a spawn beside it recycle the creep (`creep.supplier` `freeSpot`). Only another of our creeps, not a supplier, and only when no neighbour can be stood on. Shard2 E32N39's far miner was spawned onto the Supply tile and held it for its whole life while the supplier fed the towers on foot. The other way round: a supplier spawned outside while the core was being rebuilt (the room then spawns suppliers in any direction) is walled out of its tile once the core closes. If the spawn beside the tile can now spawn onto it, the supplier recycles itself at the nearest spawn and the next one is spawned onto the tile (`lockedOut`). Otherwise it works on foot and looks again every 50 ticks. Shard1 E19N59's supplier tried to walk onto its enclosed tile for 1,729 ticks and did nothing else, its towers unfed. Its storage miner's tile (40,44) was walled in by the plan itself: a tower, the link, the storage, the terminal, three extensions and its source. The passes that move planned structures (lanes, fixBehind, repairCore, relocate) never kept the miners' tiles open. Now every build pass checks the storage and upgrade miner tiles (`openWorkTiles`, `sealedWorkTiles`). A sealed one gets one extension beside it moved (`relocate`), and the freed tile becomes a kept-clear planned path, so the migration takes the old extension down first and nothing is planned there again.
  - Outside the core: the storageMiner tile, touching both the storage and the source.
  - The storage also keeps a free neighbour for haulers.

  Every placement that fits is scored by the open space around it and its distance to the controller. A Supply flag, a hand-placed first spawn, or core towers/storage already on matching tiles are kept.
- **Everything else is packed into the space connected to the core:**
  - A diagonal road lattice anchored on the core: roads where (dx+dy)%4 or (dx−dy)%4 is 0. That makes 62.5% of tiles buildable, and every buildable tile touches a road.
  - Structures take the nearest free slots, found by flooding outward from the core, so walls just shape the base instead of ruling the room out.
  - Spawns go first, then towers, terminal, storage link, factory and power spawn near the storage, boost labs near the spawn, 60 extensions, nuker and observer.
  - A final reachability check drops and refills any structure that a 1-wide gap would cut off.
- **Kept-clear paths:** from the core to the controller, both sources, the mineral and every exit, so no structure can block them. They are not built as roads here; `system.roads` routes and builds those.
- **Labs:**
  - **All 10 in reaction range:** a 4x4 stamp with a road along one diagonal and the other two corners left free. Both inputs sit beside the road, every other lab is within range 2 of both, and the lab worker reaches all 10 from the two middle road tiles. No labs are set aside for boosts: any lab holds a boost when one is wanted (Lab reactions, below).
  - **Lab list order:** `labList` follows the plan's roles when all 10 stand on planned tiles: 0–2 load a boost on demand (nearest the first spawn), reagents 3–4, outputs 5+. While labs are moving, the plan's reagent pair is kept once both stand, unless another pair reaches more labs.
- **Links** are placed so `updateRoomStructureLists` assigns their roles correctly:
  - controller link within 2 of the controller
  - storage link within 3 of the storage and more than 4 from the controller
  - two source links beside the upgradeMiner tile, more than 4 from the controller and more than 3 from the storage
- **Building:**
  - Sites for whatever the RCL allows, in priority order, at most 10 per pass, leaving headroom under the 100-site cap.
  - **Priority** (what grows the room fastest): towers always first (defence), then extensions (bigger creeps, cheap), the storage, links, more spawns, the terminal, then labs, factory, observer, power spawn and nuker. A kind with sites still unfinished holds back every kind after it, and their unstarted sites are removed (started ones are finished), so builders only work on the most useful thing. A terminal (100k) used to go up beside half-built extensions. A room without a spawn still gets only its spawn first.
  - Base roads only beside built or planned structures.
  - The Supply, storageMiner and upgradeMiner flags.
  - Ramparts over finished planned structures and the Supply tile from RCL 8 (not the miners' tiles, and no more ramparts round the controller from `system.rooms`). Below RCL8, in every room, fortified ones included, ramparts go only over spawns, towers and storage, and the `Supply` tile once the storage stands (it covers the tower supplier); not extensions or the tiles around the controller. Unstarted rampart sites elsewhere are removed (the ring's stay). A room in development could not keep up with building and repairing more. Ramparts already built stay.
  - **Under attack, nothing outside the ring** (`system.safeMode.buildHeld`: under fire and exposed, which covers every tile outside the ring and within 3 of it): no structure or road sites there (the base plan, route roads, roads laid by walking creeps), unstarted sites there removed, and no tower road repairs there. Ramparts and walls are exempt. It all comes back once the attack is over.
  - **Stray cleanup** (`clearStrays`, each build pass, none while hostiles are in the room): ramparts go only over our structures (built or as sites), on the Supply tile and on the ring with its depth (`rampartTiles`). Others are destroyed (20 per pass, next pass 5 ticks later), in migrating rooms too. An enemy does not come from those sides, each costs repairs, and finding repair targets among them costs CPU (about 2,240 ramparts with 232 billion hits when this went in). From 1M hits up, and for constructed walls off the ring, only once 80% of the ring holds 100k+ hits (`ringHolds`): till then they may be all that covers a gap. Walls beside the controller stay in young rooms and on shardX. In a fresh layout not migrating, one structure of ours per pass on a tile not planned for its kind is destroyed (never the last or a spawning spawn, a non-empty storage, terminal or factory, or a store holding more than 2,000 energy or anything but energy). Other players' structures go by `clearLeftovers` (every 100 ticks, then a replan).
  - **Rampart ring** (`ringTiles`, every room with a tower, terminal or not): from RCL6 one tile wide (rooms were being attacked between RCL6 and 7 with nothing in the way). New ring sites only go down while the room can afford them (`system.energyFlow.ringAffordable`): it earns more than spawning takes and holds its usual reserve (50k at RCL6). Repairs, upgrading and a watch stockpile don't count against it. In a young room (no terminal) ring ramparts are repaired up to the shell cap, 50k hits or 250k once attacked (about 500 or 2,500 energy each). Below RCL8 the room re-picks its repair target every 50 ticks, so new low ramparts get covered. It sits just outside the planned base footprint (see the shardX fortified section for how the ring is drawn round exits and the controller). From RCL8 it goes 2 tiles deeper: every tile inside the ring within 2 of it (structures, roads and the open ground between them), so a ranged attacker (range 3) outside reaches nothing uncovered. In two steps to spread the energy. No new ring sites while the room's energy budget (`system.energyFlow`) is at or below zero. Ring sites go down after the planned structures each pass.
  - **Finishing a ring:** once three-quarters of a ring's tiles have ramparts, its missing tiles get sites whatever the storage holds. The holes are the way in, and a rampart costs next to nothing to place. The ring's depth still waits for the reserve. shardX E32N45 had 9 of 36 tiles open for good while its storage stayed under 50,000.
  - **Roads on swamp ring tiles** (`ringSwampRoads`): the ring's swamp tiles, outer and depth, get roads under their ramparts, so defenders move along the ring at full speed. They count as the base's own roads, so they're kept and tower-repaired.
  - **Covering structures in reach below RCL8** (`ringCover`): until the depth ramparts arrive at RCL8, every structure of ours inside the ring that a ranged attacker standing outside it can hit (within 3 of any tile reachable from the exits without crossing the ring) gets its own rampart, built with the ring and repaired to the ring's cap. Roads, containers, walls and the controller stay bare. Above all this keeps the extensions alive, so the room can still spawn large defenders mid-siege.
  - Labs, the factory and the extractor only from RCL 8: below it they would take energy the controller needs. Ones already built stay; unstarted sites for them are removed. The exception is one boost lab once the room has a terminal (`system.defenseBoost`).
- **What it never touches:** existing structures are never destroyed. The one exception, in fresh layouts only, is a road on a tile reserved for a building.
- **Rooms with a storage are adopted:** the storage and core stay, flags aren't moved, and the plan only fills gaps around existing structures. Their roads are never removed.
- **CPU:** a plan is computed once and kept in `Memory.basePlan` (a few ms per room). At most one room is planned per tick, and only when the CPU governor allows path-heavy work, so a deploy with every room unplanned spreads over several ticks. At most one room is built per tick: on an RCL change, otherwise every ~1,000 ticks (staggered). Both are charged to the room's CPU. A room where no core fits is retried after 20,000 ticks.
- **Flags:**
  - `RemoveAutobuildRoom`: opt this room out.
  - `AddAutobuildRoom`: opt it back in.
  - `InitAutoBuild`: replan now.
  - `VisualizeBase`: draw the plan, including a preview for rooms not owned yet. It no longer runs the generator every tick.
  - `Memory.settings.basePlanning = false` turns the whole system off.

**Never seal a path** (`base.connectivity.js`). A plan is drawn for the finished room, but while a room is being built or migrated, old structures can make a planned tile the only way through. A link site on such a tile once trapped every creep of a room in one corner. Every construction site that blocks movement is now checked against the room as it stands: every free tile next to a spawn (where a new creep can appear) must still reach a room exit, and the storage, sources, mineral and controller must stay reachable from the exits. Anything that was reachable before must still be reachable afterwards. The work tiles of parked creeps (Supply, storageMiner, upgradeMiner) never count as a way through. (A factory site in E29N43 would otherwise have left one spawn exit reachable only across the storage miner.) Every structure a creep has to fill or empty (extensions, spawns, towers, labs, links, terminal, factory, power spawn, nuker) must also keep a free neighbour reachable from the exits, or touch a parked work tile whose creep serves that kind: the supplier's tile serves towers and spawns, and the miners' tiles serve their link (and the storage). A power spawn beside the storage miner is not served, because the operator must stand next to it to renew (shard3 E29N43). Our sites that nothing could reach are removed. When every free planned tile of a kind is unusable, auto-build moves that planned tile to the nearest free tile around the storage that works (not a planned road, path or structure tile), so a structure torn down by a migration is still rebuilt. A new site for such a structure must be reachable that way itself. During migrations, new-plan extensions placed beside old-layout towers had walled extensions in (E19N59 37,47; E11N23). Every 100 ticks, an extension that is already walled in is destroyed, one per room per pass, and rebuilt once its tile can be reached. Other walled-in kinds are only reported in the console.

**Nothing behind a terrain wall** (`base.builder.behindWall`). A base structure (spawn, extension, tower, storage, terminal, factory, power spawn, nuker, observer, lab) is never sited on a tile whose walk from the storage (terrain only) is longer than 1.5× its range plus 4. Such a tile is near as the crow flies but the long way round, outside the base and its defences. A planned tile like that is moved instead, and relocation picks the nearest tile by walking, not by range. Relocation used to go by range within 8 of the storage: shardX E19N44's second spawn went to 36,30, in a pocket north of a wall band (a 23-tile walk for a range of 6), and would have stood outside its defences. Links, containers, roads and barriers aren't checked, since they go where their job is. Structures already standing are left alone (E13N22 and E22N19 have a few behind walls); one that is destroyed is rebuilt on a proper tile.
- **Builder:** skips a planned tile that would cut a path; it gets built later, once the way around exists.
- **Existing sites:** any site that already cuts a path is removed. Every room is checked every 100 ticks (staggered), as well as on each build pass.
- **Containers on planned tiles** (`base.builder.clearContainer`): in a fresh layout, a container on a tile planned for another structure that is now due is taken down, its contents spilling for the workers, and the site goes in on the next pass (not under attack, never on a planned container tile). Harvesters don't start a container on a tile the plan holds for something else; they move to a free tile beside their source. One standing on a storage or other solid site steps off it, since `build()` fails while a creep is on the tile. ShardX E27N39's harvesters built their drop container where its storage goes, beside the source. The builder skipped container tiles for good, so the room reached RCL6 with no storage and failed.
- **Migration:** a structure is only removed when its replacement can go down without cutting a path.
- **Emptying a terminal or factory to move it** (`base.migrate.evacuated`): done once its goods are under the limit (3,000; a lab's 100) and its energy under 5,000 (a lab's energy doesn't count). The lab worker carries the goods. The distributors carry the energy to the storage once spawns and extensions are full (`evacuationEnergy`), and the lab worker only does that in a room with no distributor or mule. Nothing refills it meanwhile: no mule energy for the terminal or factory, no terminal top-ups from the storage, no energy sent in by other rooms (`market.FindBuyers` energy-need sends, `system.energyAid`), and no minerals loaded into a factory being emptied. Before, everything together had to drop under 3,000, but mules keep terminals at 60k energy. Shard2's terminals (11 rooms at once) were emptied for 3,000 ticks, given up, and picked again 2,000 ticks later, over and over. A step being emptied is also called off only for a more urgent step that can actually be taken now (`outranked` runs `chooseStep`). A higher-ranked structure that can't move yet (no free tile, energy short) used to call a terminal or factory step off within 10 ticks, and the next pass picked it again: "moving terminal ... (emptying it first)", then "something more urgent first", over and over in several rooms with nothing emptied (shard1 E24N58's factory). The lab worker no longer loads the room's mineral into a factory being emptied. Their lab workers did nothing else meanwhile: E27N43's reaction stood without its O and its labs held old squad boosts.

### Lanes past the core

The 3x3 core is a wall where it fills a gap in the terrain: shard2 E39N37's stands in a passage 3 tiles high, and a spawn 3 tiles from the storage was an 89-tile walk. Each plan is measured once (`base.corePass.js`, mark `lp`): how much further the finished plan makes each structure, source, mineral and controller than the terrain alone, from the tiles where creeps reach the storage.

- **When:** a mean detour of 8.5+ tiles, with 5+ structures at least 15 further, or any part of the base cut off from the storage altogether. A cut-off structure only adds its terrain distance to the mean, so shard2 E18N22 (its core sealing a 3-tile gap, 61 structures beyond it, the way round out through the west exit) measured 7.9 and was left. A fix to the check re-measures every plan (`PASS_VERSION` in `base.builder`). Rooms below that keep their plan exactly as it was.
- **The lane:** a search for the cheapest way through what's planned, then accepted only if it brings the mean detour to 60% or less of what it was, displacing at most 6 structures. Links, labs and the nuker aren't moved for it.
- **What moves:** the first spawn stays beside the Supply tile (a tower gives way). Displaced towers and spawns go as near the Supply tile as they can, on an extension's tile if that's nearer, and the extension moves further out.
- **The price:** towers off the core are out of the supplier's reach from its tile, so it walks to them. It is only parked (`atSpot`) while on its tile, so it gives way on foot.
- **Moves:** what stands on a lane has the same priority as towers in the migration order. A lane or Supply-tile blocker only needs its own rebuild cost in storage, not the usual 30k on top, since taking it down is free and the room starves while it stands. A tower or spawn there goes even with no free tile to move to (never below 2 towers or 1 spawn). Shard2 E39N37's lane tower was held by both rules: 15k stored against a 35k floor, and its planned tile under the terminal. Its haulers walked 90 tiles round the room meanwhile.

### Plans behind terrain

A planned tile whose walk from the storage is far longer than its range (`behindWall`) is moved once (`fixBehind`, mark `bw`): a free tile near the storage, or the nearest extension's tile with that extension moving on. Lab tiles get a new set (`base.labRefit`). Nukers and links stay. `base.migrate` moves what stands there first.

### Moving labs into reaction range

Plans from before the 10-lab stamp (no `lf` mark in `Memory.basePlan[room]`) get new lab tiles once (`base.labRefit.js`, one room per tick, not held back by the CPU governor's planning limit). The rest of the plan stays.

- **Fewest new labs:** each new lab costs 50,000 energy, so it keeps as many standing labs as it can. It uses free tiles, roads and extensions. Each displaced extension goes to a tile a moved lab leaves. Other buildings, kept-clear paths, flag tiles and creep tiles by the sources and controller are never used, and a flood fill rejects any choice that cuts something off.
- **Labs first:** in RCL8 rooms outside shardX, while a lab (or what stands on a lab's tile) is out of place, nothing else moves. A terminal or factory still being emptied goes back to work, lab sites come first among the room's sites, and the next step starts 5 ticks after the last lab is built. A lab move needs 100,000 energy in storage.
- **Turns:** rooms with labs to move take turns when due, one a tick. Their `lf` mark goes from 1 to 2 once the labs stand.
- **Below RCL8 the labs stay:** that's at most one lab, for defenders' boosts. Those rooms and shardX's RCL8 rooms follow the ordinary migration order.
- **Emptying a lab:** its minerals go to the storage first; after 300 ticks the rest stays in the ruin for the salvagers. Lab energy isn't carried out.

### Migrating established rooms

Rooms with a storage start out adopted (see above), and then move onto the layout one structure at a time (`base.migrate.js`).

- **Pace:** one due room looks for a step each tick (each room every 50 ticks), a step starts 20 ticks after the last one finished, 5 for labs or what stands behind terrain.
- **The core stays the core:** towers and the first spawn are never relocated off the 8 tiles round the Supply tile, because the supplier couldn't reach them there. Plans that were get them back (`coreRepair`, once, mark `cf`), and whatever was planned there takes the tile they leave. A tile refused for now waits, and a step with no site after 110 ticks ends so the structure holding things up can move.
- **Flags and spawns:** layout flags follow the plan every 20 ticks once their planned tile is clear, whatever the migration is doing. A supplier can't be ordered only onto a Supply tile with a structure on it. Every 10 ticks, a finished creep a spawn can't let out gets all 8 directions, because directions are fixed when a creep is ordered.
- **Order in a room:** in every room, towers, what stands on a tower's planned tile, and what stands on the Supply tile. Then, until a spawn stands on the first planned spawn tile beside the Supply tile, spawns and what stands on that tile. Then what stands behind terrain, labs (RCL8 outside shardX), and the rest. A step in progress gives way to a higher rank, unless its structure is just being destroyed. Towers and that first spawn don't wait for the room's other sites and need their rebuild cost plus 30k in storage. A rank short of energy holds the ranks below it, so it can save up.
- **Target:** planned once per room, as if the room were empty. Only immovables count: the storage (the core forms around it; a full storage can't realistically be moved), the nuker (its energy and ghodium can't be taken out), walls, sources and the controller. If no core fits around the storage, the room stays adopted and is retried after 20,000 ticks.
- **One step at a time per room:**
  1. Pick an out-of-place structure. Blockers go first: those on a tile the plan needs for something else, on a core creep tile, or on a kept-clear path.
  2. Terminals, factories and labs that hold goods are emptied into the storage first, by the lab worker.
  3. The structure is destroyed. The builder places the replacement site at its planned tile on the next tick.
  4. Once the replacement is built, a 300-tick cooldown runs before the next step.

  Stray construction sites of movable kinds are removed. A step that can't empty its target within 3,000 ticks is abandoned and retried later.
- **Safety:**
  - Nothing moves while hostiles are in the room, when construction sites are short (95+), or without twice the rebuild cost plus 30k energy in storage.
  - A structure only goes if its replacement has a free planned tile. The exception is cheap blockers (extension, link, observer, lab, container), which may be cleared to make way.
  - Spawns: never the last one, never one that is spawning.
  - Towers: at least 2 always stay up.
  - Spawns, towers, terminal, factory and power spawn only move when the room has no other construction sites, so builders rebuild them first.
  - The power spawn only moves while the room's operator has 2,500+ ticks to live, enough to cover the rebuild.
  - Terminal and factory only move if the storage can take their contents.
- **Layout flags:** Supply and storageMiner move once their planned tile is clear. upgradeMiner moves once its new link is built. The miners are sent to the new spot, and the upgrade miner gets the new link.

  **Tower supplier:** auto-build rooms with 3+ spawns make the supplier in the spawn beside the Supply flag, but only while such a spawn exists. Mid-migration (old spawn moved, new one not built) or with no Supply flag, any spawn makes it. The builder never places a missing Supply flag on a tile a structure still covers. The supplier fills towers on foot while its Supply tile is blocked, and walks to the flag again whenever it moves.
- **Off switch:** `Memory.settings.baseMigration = false` stops it. Progress is kept in `Memory.baseMigrate`.

## Planned roads

`system.roads.js` (phase `roads`) keeps a road plan per owned room in `Memory.roadPlan[room]`. It's refreshed every 5,000 ticks, at most one room per tick, and only when the CPU governor allows path-heavy work.

- **Core:** existing roads next to our structures, i.e. the generated base layout (extension/lab fields, storage and spawn surroundings).
- **Routes:** paths from storage (or a spawn) to every spawn, tower, lab, terminal, factory, power spawn, nuker and link, to extensions with no adjacent road, to the controller (range 3), sources, the mineral, this room's mining nodes and its `FarMining` flags. Existing roads cost 1, plains 3 and swamps 15, and each path lowers the cost of the tiles it uses, so routes merge into shared trunks.
- **Repair** (tower road repair, early-room workers) only touches planned roads. Everything else decays: about 50k ticks on plains, much longer on swamp/wall tiles.
- **Building:** missing route tiles get road sites, 10 per pass, never on wall tiles, and only while there are under 90 construction sites in total.
- **Walking creeps** no longer drop road sites in planned rooms. Rooms without a plan keep the old behavior.
- **No tunnels:** a road on a wall tile costs 150x a plain road to build and maintain. Such tiles are never routed through, built, kept or repaired (towers, workers, helpers), in any room, so existing tunnels decay away.
- `Memory.settings.roadCleanup = true` removes up to 20 off-plan roads per pass instead of waiting for decay (not while under attack).
- `Memory.settings.roadPlanning = false` turns the system off.

## RCL8 maintenance mode and controller upkeep

`system.maintenance.js` (evaluated during room management, `Memory.roomMode[room]`):
- **Established:** RCL8, no construction sites, all spawns/extensions/towers/storage/terminal built, and every rampart at 25M+ hits (two nukes on the same tile).
- **Maintenance:** established, storage energy ≥ 300k to enter (stays until it drops below 150k), not under attack, no nukes inbound. An attack or nuke ends it at once; everything else is re-checked every 100 ticks.

In maintenance:
- No miners (storage pays until 150k, then miners return) and no repairers.
- One hauler instead of hauler + distributor (an operator covers it where present).
- Supplier, lab worker and mineral miner are unchanged.
- Spawn checks run every 50 ticks, and tower maintenance repair every 100.

Remote mining and its path-heavy planning/scouting are skipped for any **established** room unless storage is below 100k, and for any RCL8 room holding 300k or more, established or not (its far creeps already stopped spawning there). An RCL8 room is rarely established (every rampart at 25M+): shard1 E19N59, with 141 of 247 ramparts under 25M, kept planning with 1.07M stored. The room panel shows a `MAINTENANCE` chip.

**Controller upkeep (all RCL8 rooms).** GCL isn't a goal, so there's no permanent upgrader. When `ticksToDowngrade` falls below 150k (of 200k), a 1-WORK upgrader (900 energy) draws from storage and tops the timer up at 100 ticks per upgrade tick, then retires about 1,000 short of full. Keeping the timer above half also keeps safe mode available. The controller supplier is then only spawned while there's power to process.

**Lean spawning in a deficit** (`system.energyFlow.lean`). A room whose stores keep falling (more than 1 a tick, on the ledger's average) while it holds less than its reserve (plus any watch stockpile) spawns its spenders smaller until storage + terminal are back at the reserve: a 4-WORK upgrader below RCL8, builders sized to half the spawn capacity (at least 300 energy), and 2-WORK repairers. Both spawners apply it. Fewer parts cost less to spawn and burn less while working. Miners, haulers and remote creeps keep their size, since they bring the energy in. shardX E32N45 earned 25 a tick and spent 33 (10 of it on spawning its 4–12 WORK workers), its storage running down toward 33k of a 50k reserve.

**Burning a surplus at RCL8** (`system.energyFlow.staffing`). While the shard has CPU to spare (its average under 80% of the limit and nothing shed, `cpuSpare`), a room with energy to spend gets, in this order: one full upgrader (15 WORK, no lab boost) burning the 15 a tick an RCL8 controller takes, into GCL, instead of the 1-WORK upkeep; then up to 6 repairers instead of 2, as many as the rest of the budget pays for. Without spare CPU (shard2) it stays at upkeep and 2 repairers, and a shedding governor never adds any. shard1 E19N59 overflowed its storage at 1.07M with +112.7 a tick to spend: two repairers and no upgrader.

Settings:
- `Memory.settings.gclFocus = true` restores full-time upgraders.
- `Memory.settings.maintenanceMode = false` (or a `<room>NoMaintenance` flag) disables maintenance mode.

## Power creep (base operator)

`creep.baseOp.js` runs one job at a time from a priority list. Conditions are checked lazily, and an idle operator re-checks every 5 ticks (every tick while the room is under attack):

1. `OPERATE_TOWER` (under attack)
2. `OPERATE_EXTENSION`
3. `FILL_SPAWNS` (level-5 extensions: only when *spawns* lack energy)
4. `OPERATE_SPAWN`
5. `REGEN_SOURCE` (only while the storage holds under 500k: level 5 adds about 17 a tick per source, and shard1 E19N59 overflowed at 1.07M with half its income from it)
6. `OPERATE_LAB`
7. `OPERATE_POWER`
8. `FILL_POWER`

With no job it does busywork: terminal, labs, factory, overflow link to storage, power spawn/nuker. It rests 5 ticks when nothing needs energy.

Intents are never doubled. Ops are generated only on ticks no other power was used, and a finished job hands over to the next one on the following tick. Armed hostiles in reach are handled last, so they override the job's movement: hold position on a rampart, else move to the nearest rampart without crossing hostile reach, else flee every threat. Renewal is postponed while threatened unless TTL < 60.

**Ops** (`OPS_CARRY` 600, `OPS_STORE` 10,000):
- **Generating:** always below 600 carried, and past that while the room's storage holds under 10,000 ops (and it has room to carry them). It used to stop at 600.
- **Depositing:** at the storage (busywork), anything carried above 600 goes into it.
- **Fetching** (`FETCH_OPS`): when a power it would use now is short only of ops (the job check passes with unlimited ops), it takes ops from the storage back up to 600 first. A power that fails for lack of ops re-checks the next tick. `OPERATE_SPAWN`, which waits for 600 ops carried, is not a reason to fetch.
- **Kept by the rest of the room:** each room keeps 10,000 ops in storage and terminal together (`system.mineralBudget` `OPS_KEEP`, its keep floor). Only what's above that is sold (`sellTradeGoods`), or dumped where there's no market. Every ops unit that reached a store used to be dumped by the lab worker or sold.

**Assignment, moves between shards, creation** (`system.powerCreeps.js`, every 100 ticks on each shard; the `SpawnOperator` flag still works as a manual override):
- **Who owns which operator:** power creep memory is kept per shard, so a home is only trusted on the shard where the operator is spawned (or while it is unspawned). Its home must be one of our rooms with a power spawn (or a power spawn site during a migration rebuild) that is not retiring.
- **Respawning:** an operator with a home on this shard respawns there once its cooldown is over.
- **Spawned here without a home** (its room was retired or lost): it gets another room here that needs one and walks there. If none needs one and another shard is waiting, it suicides so it can spawn there after its cooldown.
- **Free operators** (unspawned, fully built, not reserved by any shard) go to rooms with a power spawn but no operator, shard by shard: shardX, then shard2, then shard1 (any other shard last). Within a shard, the first room that comes up wins.
- **Moving to shardX:** when shardX has rooms waiting that the free operators (cooldowns included) don't cover, shard1 gives operators up first, then shard2 once shard1 has none. They are unassigned, suicided and spawned on shardX after their cooldown.
- **New operators:** shard2 creates one when the account has 26 free power levels (1 to create + 25 levels). It upgrades it one level per tick to GENERATE_OPS 4, OPERATE_TOWER 3, OPERATE_LAB 5, OPERATE_EXTENSION 5, REGEN_SOURCE 5, OPERATE_POWER 3.
- **Coordination:** shards share their state through InterShardMemory (`pc`: rooms waiting, reserved operators, claims, how many assigned). Shards run their passes at different moments, so handing out a free operator takes two passes:
  - A shard first publishes a claim (operator → room).
  - It spawns only 5 min × (priority rank + 1) later, and only if no higher-priority shard has claimed that operator meanwhile.
  - A shard only claims once every higher-priority shard has published its state, or has been seen silent for 30 minutes. (Right after a deploy, shard1 once took a free operator because shard2 had not written its entry yet.)
- **Retirement:** a retired room's operator is unassigned when the room is unclaimed.

Spawn staffing (`configurePowerCreepRoom`, mule/miner rules) and the lab worker's switch to distributor use `operatorPresent(room)`: the room's operator spawned there with TTL > 100. The `RoomOperator` flag alone no longer counts, so a dead or deleted operator no longer leaves the room without haulers.

## Power processing without an operator

Rooms without an operator in them get power into the power spawn in two ways:
- **upSupplier** (RCL8, staffed while storage + terminal hold 100+ power): refills power whenever the power spawn has 50+ free, from storage or else the terminal.
  - It only fetches energy when the upgrader link has room (or the power spawn is low on energy and has power to burn).
  - Energy it can't deliver goes back to storage.
  - Previously, with no upgrader at RCL8, it sat holding energy for the full link and never made another power run.
- **Distributor**, once the room's spawns and extensions are full: it fetches power the same way, delivers anything it carries, and tops up the power spawn's energy below 4,000 while it has power. Power it can't deliver goes back to storage.

## Lab reactions

`system.labs.js` replaces the per-room producer flags (`<room>XGHO2Producer` and the rest). The Overhaul branch ignores those flags, so they can stay for the Nightmare branch.

- **Plan:** every 100 ticks the planner adds up terminal, storage and lab contents across the shard's rooms and compares them with a target per lab room (T3 boosts, plus G for nukers; `TARGET_PER_ROOM`). It walks each short end product's recipe tree. Every reaction in that tree whose two inputs are in stock is a candidate.
- **Priority:**
  1. Boosts a guard squad is waiting for.
  2. Combat boosts: attack (XUH2O), ranged (XKHO2), heal (XLHO2), dismantle (XZH2O), move (XZHO2) and tough (XGHO2), each with a target of 10k per lab room. The one lowest against its target goes first.
  3. Upgrade (XGH2O) and repair (XLH2O), only once every combat boost is at its target. Until then they aren't made at all, not even by otherwise idle labs.
  - **Repairers use XLH2O only under a player attack** (`creep.repair`): a repairer boosts only while its room is under attack by another player (not NPC invaders or keepers, not whitelisted), and only with 750+ ticks left to live. Repairers used to boost the moment a lab held it. One already working boosts if such an attack starts.
- **Assign:** each room with at least 6 labs (labs 4 and 5 are the reagents, 6+ are outputs) gets one reaction in `Memory.labJobs[room]`. A room keeps its reaction while it is still a candidate, or while its labs still hold a batch, so labs are not flushed every check. New assignments prefer reactions whose inputs are already in that room's terminal, which saves shipping. A product goes to 1 room for every 6,000 missing, up to 2 rooms or 1 per 4 lab rooms, whichever is more (7 with shard2's 25).
- **For sale** (`profitList`): with every target met, and in rooms left over once the shortages are covered, rooms make what pays most per tick on the shard's market. That's the product's price less its two inputs' (volume-weighted average of the market history), divided by its reaction time, among products with 10,000+ traded and 3,000 of each input in storages and terminals. 3,000 of each input is set aside per room, and a product gets at most 2 rooms (or 1 per 4 lab rooms). Shard1 when this went in: LH (about 57 credits a tick of margin), XUH2O (50), XZHO2 (48), then XGHO2, GHO2 and ZHO2. KO and ZO lose money and are never made.
  - **Cap:** a product is no longer made for sale once the shard holds its sell line plus 50,000 (`PROFIT_CAP`), so with enough of one in stock the rooms move on to the next. The sell line is 1.5× target for a boost and 10,000 for anything else (`sellLine`).
  - **Selling** (`system.market.sellCompounds`, `sellable`): the boosts, and every product made for sale here (`Memory.labForSale`), above the sell line. Reagents only ever bought or mined are never sold off.
  - **No market** (the Seasonal World): the old way. Boosts beyond target, up to 2× target, lowest stock first.
- **Inputs that never arrive:** inputs count only from storages and terminals (`freeStock`), which is what the terminals ship, not lab contents. A job whose inputs haven't been in its room (storage, terminal or labs) for 500 ticks is dropped (`Memory.labStall`), and the room isn't given that product again for 3,000 ticks (`Memory.labDry`). Shard1's 7 lab rooms held reactions whose inputs never reached them (LH2O 1,296 in all, GH mostly in another room's lab) for 10,000–34,000 ticks, and made nothing.
- **Minimum run** (`MIN_RUN`, 2,000 ticks): a room keeps a new reaction at least this long, whatever the demand does. Emptying and refilling labs is time nothing is made, and shard2 E22N19 switched before it had even loaded one lab. Inputs that never arrive still drop it after 500 ticks.
- **Run:** the lab worker follows the room's current reaction every tick. When it changes, labs still holding the old minerals are emptied into the terminal. It no longer swaps flags, suicides to pick up a new recipe, or places sell orders. Terminal logistics request only the current reagents and withdraw requests for old ones.
- **Manual:** `Memory.labOverride[room] = RESOURCE_...` pins a room to one product. `WarBoosts` still swaps the boost labs.
- **Lab roles** (`system.labLayout.js`): an output only reacts within range 2 of both reagent labs, and `runReaction` fails silently otherwise. The lab list used to be in find order in rooms built before the base planner, and their reagent labs could stand 12 tiles apart: shard2 E18N22 and shard1 E38N46 reacted in no lab at all. `arrange` (with the structure lists) now picks the pair that reaches the most labs; a planned stamp pair is kept unless another pair reaches more. Labs no pair reaches become the boost labs, since they can never react. Live gains when this went in: E18N22 0 → 3 outputs, E38N46 0 → 3, E28N48 0 → 1, E21N58 2 → 5, E25N38 3 → 5, E38N44 and E22N19 1 → 2. Reactions are only run in labs in reach.
- **Operators** (`PWR_OPERATE_LAB`, `operateTargets`): only labs the room's reaction can run in now: reacting and in reach, holding the product or nothing, with room for it, while both reagent labs hold the job's minerals. Most room first. Never the reagent labs, or with no reaction running.
- **Flex boost labs:** a boost lab within reach of both reagent labs reacts like an output while nothing in the room wants its boost. In a planned room all three are in reach. Wanted means: XGH2O while an upgrader (spawning included) hasn't boosted, at RCL6+; XLH2O while a player attacks and a repairer with 750+ ticks hasn't boosted; XKHO2 while boosted player creeps are in the room. Any other boost (`WarBoosts` staging) is always wanted, and so is any boost with under 300 in the room. A wanted lab is emptied of the product and gets 1,000 of its boost (one lab worker trip). It stays a boost lab 50 ticks after the last want, then its leftover is taken back to the terminal. A new upgrader keeps upgrading for up to 150 ticks while its lab loads, instead of giving up on the boost. Guard squad leases still take precedence. Planned bases keep their boost labs next to the spawns, out of reach of the stamp, so this only helps where the labs stand together: 1–3 boost labs in E19N59, E24N58, E13N22, E17N41, E39N37, E37N39, E12N15 and E27N13.
  - **Loaded only on demand** (`creep.labWorker` `labView`): a boost lab that isn't reacting holds its boost only while something wants it (`boostWanted`, the rules above; war staging; a boost with no rule). Otherwise it's emptied and left empty, flex or not, reaction or none. A creep about to boost waits for any boost lab being loaded (`boostPending`). Before, every boost lab was kept full of its default boost. A room waiting for its reaction's inputs (shard2 E22N19, waiting on X) loaded XKHO2 into labs nobody was going to boost from, and its next reaction had to wait for them to be cleared. A boost lab whose boost is the reaction's own product (XKHO2 from X + KHO2) reacts like any other while nobody wants that boost. It used to be kept out as holding the product as its boost, and with boost labs emptied it then did nothing at all (E22N19).
- **Lab worker throughput:** 1,000 carried (20 CARRY, full speed on roads). It now tops up a product load from the other outputs (100+ each) before the terminal trip. The fastest reactions (5 ticks) in 8 labs move about 24 a tick (two reagents in, one product out), roughly 3 trips per 125 ticks, so the worker is about a third busy at worst. The reagent labs refill below 2,000, about 250 ticks of reactions in hand.
- **Clearing labs in one round** (`creep.labWorker` `sweep`): a round starts empty-handed when a lab holds a mineral it shouldn't (a compound swap, a leftover), or an output holds 1,000 of the product. While it has room it collects every wrong mineral, then the products, fullest output first, plus anything 100+ in a lab right beside it, several kinds at once. Then it delivers each: a boost lab that holds the product as its boost and is short, the nuker for ghodium, else the terminal (the storage when the terminal can't take it or is being cleared of overflow). Balancing, trimming and factory overflow wait until the round is delivered. It used to withdraw from one lab (10 units, say) and carry that straight to the terminal with 990 of room left, and took products from the first output in list order with a full load.
  - **Collect, then deliver everything:** a round collects until it's full or nothing is left to take, then delivers until it's empty, before any more pickups. Once the first kind was delivered it used to have room again and go back to the labs with the second kind still in hand.
  - **No idle ticks:** a move is a separate intent from a withdraw or transfer, so the lab worker sets off on the same tick, as distributors do. On its last pickup it heads for the first drop-off. Between drop-offs at different stores it heads for the next one. Emptied, it heads for the next lab to clear, else back to the terminal. After a reagent or boost load from the terminal it heads straight for its lab. The same goes for its store-to-store hauling: terminal balancing (after a drop-off, toward the next balancing move's source), emptying a terminal or factory for a migration, and the leftover and overflow drop-offs. It used to stand still for a tick after each.

## Mineral budget

`system.mineralBudget.js` keeps rooms from clogging with assorted minerals. A full storage can't bank energy, and haulers end up shuffling goods between full containers.
- **Limits:**
  - **Storage:** at least 100k free, and at most 300k of non-energy goods.
  - **Terminal:** at least 30k free, unless the storage can take the overflow.
  - **Factory:** at least 5k free, unless the storage or terminal can take it.
- **Dumping:** anything above that is dumped on the floor by the lab worker, one load at a time, and the pile decays. It goes cheapest first: base minerals, then factory goods, then compounds by reaction depth, T3 boosts last.
- **Floors:** no resource goes below 10k (room total, storage + terminal), or 30k for the room's reaction inputs, its boost-lab minerals and ghodium. Energy and power are never dumped.
- **Trade goods** (deposit commodities: silicon, metal, biomass, mist and the factory chain made from them): nothing here uses them.
  - **Selling** (`system.market.sellTradeGoods`): sold first chance, every market run (50 ticks). Each terminal sells into the best buy order paying at least half the recent average price; with no such bid it lists its stock once.
  - **Dumping:** they're the first excess dumped when space runs out (no keep floor), and are dumped outright where there's no market (Seasonal World).
  - **Before:** they were sold only every 1,000 ticks, into bids at or above the last price paid, a price that barely ever fell. shard2's terminals held 223k silicon and 18k biomass.
- **Ops** in storage or terminal are dumped at once. Operators make their own and never take any from there.
- **Terminal vs storage** (`terminalBalance`, carried out by the lab worker): the terminal is a working buffer, not the stockpile.
  - **Excess out:** 10k of each resource (two send batches) and up to 75k energy stay in the terminal. Anything above goes to the storage, but only as much as keeps the storage within its own budget (100k free, 300k goods), so moving never triggers dumping.
  - **Top-ups:** a resource the terminal holds less than 5k of is topped up from the storage to 10k, minerals first. Energy below 20k is topped up to 30k, which stays under the distributor's 31k terminal-to-storage line so the two don't ping-pong.
  - **No flip-flops:**
    - **Energy top-ups need a storage at 100k+:** below that every role draws on the terminal first. The lab worker used to top the terminal up from such a storage, go on loan as a distributor, take the energy back out of the terminal and put it in the storage, over and over.
    - **No reversals:** energy just moved between the storage and the terminal isn't moved straight back the other way for 300 ticks (`creep.logistics.reverses`), by the lab worker's balancing or the distributor's storage top-up. The urgent refill of a storage under 5k (the towers' supplier) is exempt.
    - **Mules:** a mule with nothing to fill or build tops the terminal up only from a storage at 100k+ (it was 50k), never while the room draws on the terminal first, and never straight back. In shardX E23N31, with the storage at 99.9–100.1k, a mule took the terminal's own energy and put it back in, over and over. Under attack its spare energy no longer goes into the controller either.
    - **Factory:** the room mineral is loaded only when the factory keeps 2k free after the load, which is the overflow cleanup's line. Mules and the operator fill energy to 10k, and the cleanup only takes energy above 15k back down to 10k. Both pairs used to share one line, so the same load went in and out for good.
  - **Exceptions:** trade goods stay in the terminal while there's a market (they're sold from there), and power stays in the storage (the power spawn is fed from it).
  - **Full terminal:** a lab worker holding a load the terminal can't take puts it in the storage.
  - **Before:** the lab worker moved storage minerals into the terminal whenever it had 15–25k free, and pushed only base minerals back below 10k free. Terminals sat at 275–300k of 300k, holding the whole stockpile (GO 630k, UH2O 377k, ZH 341k across shard2), and a full terminal can't receive sends.
- **Dumped piles:** dumped types are remembered for 3,000 ticks. Salvagers and scrapers leave those piles alone, and they don't trigger salvager spawns.
- **No more shuffling:**
  - Terminal-overflow cleanup no longer puts a load back into the terminal it is clearing; with the storage full, the load is dumped.
  - The salvager delivers to the terminal when the storage is full, and drops goods when neither has room, instead of retrying a full storage forever.
- **Storage counts for reactions:**
  - **Lab feeding:** the lab worker feeds reaction and boost labs from the storage when the terminal lacks the mineral.
  - **Planner:** inputs held in storage count as local, and a room is only skipped when neither its terminal nor its storage has room.
  - **Mineral requests:** a room no longer asks other rooms for minerals its storage already holds.

## Market

- **Credit floor:** nothing is bought with the last 5,000,000 credits (`SPEND_FLOOR`): base minerals, the defenders' XKHO2 and CPU unlocks all stop there. A 40,000-unit T3 listing at 2,500 costs that much in fees. Defenders' XKHO2 also spends at most 10% of what's above the floor per deal.
- **Recovery:** below the floor, shard2 sells pixels straight into the best bids (up to 5 deals per market run, no fee), to about 500,000 past the floor. Bids under 70% of the recent price are left.
- **Pixel listings:** only as many as the fee can pay for, not all or none.
- **Reference price:** the volume-weighted median of the daily prices, not the average, because a few absurd trades put pixels' average near ten times real prices.

- **Sell orders** (surplus T3, pixels): one order per resource for the whole empire. Our own orders are recognised by order id, so rooms never undercut each other.
- **Pricing by depth:** other sellers' orders are walked cheapest first. Our price goes 0.001 under the level where their combined amount reaches 25% of our largest order (10,000 for a 40,000 order). A token order, e.g. 500 units placed a tick under us to pull our price down, no longer sets our price: buyers clear it in one deal and then pay ours. Many small orders that together add up to real volume still count. With no meaningful competition, the price holds, or recovers to the recent average if a bait order had dragged it below that.
- **Price changes:** cuts are free and immediate. A raise costs 5% of the increase × remaining amount (about 766,000 credits to lift a 40,000 order by 383), so it only happens when the gap is at least 1%. All raises in a pass share one credit budget that never touches the 5,000-credit reserve, smallest orders first, so a short budget still moves as many orders as possible. Prices never go below 70% of the market history's volume-weighted average, or 0.5 for compounds.
- **Base minerals for the boost labs** (`system.mineralBuy`, every 100 ticks, per shard): every boost short of its lab target is expanded down its recipe tree, drawing on compounds and minerals in stock at each step; what is left at the bottom is the base minerals (H, O, U, L, K, Z, X) still missing. One that is missing and below 3,000 per lab room is bought up to 10,000 per lab room, never more than is missing.
  - **Fair price:** only asks at or below 110% of the volume-weighted average of the market history (~14 days), and only when at least 20,000 traded in that window, so a thin or spoofed market is left alone. Cheapest first.
  - **Limits:** up to 3 deals a run, one per terminal (a lab room's with 10,000+ energy for the transfer), and a quarter of the credits above the 5,000 reserve. Purchases are logged in `Memory.mineralBuys` (last 20).
- **Pixels:** listed as a sell order instead of dumped into the highest buy order. A buy order within 5% of our ask is sold into directly. Every pixel is listed (the order is extended as more are made); they used to wait for a lot of 10, and 5 sat unsold.
- **CPU unlocks:** a filled bid really costs bid × 1.05 (the order fee), so the market buys asks at or below that, or below the recent average, outright. That buys up to 3 asks per run, as many units as credits allow (5,000 credits are kept for fees). Otherwise it keeps one bid (5 units) 0.001 above the best other bid. The bid stays below the cheapest ask and never above 105% of the recent average, so the bot doesn't join bidding wars. A bid left higher than needed is cut for free.
- **Shards:** intershard items (CPU unlocks, pixels, access keys) belong to the account, not a shard. Only shard2 (`MARKET_SHARD`) buys, sells, reprices or cleans up their orders, and spends the daily unlock. Before, every shard acted on the same orders in the same tick: overlapping price changes and duplicate fees. Room resources are still traded by each shard for its own rooms, and every shard still generates pixels from its own bucket.
- **Cleanup:** filled orders are cancelled so they stop taking order slots. The daily unlock isn't attempted (or notified) without a token.

## Room defense

`defense.watch.js` keeps a small per-room record (`Memory.defenseWatch`) of how hostiles use the room. It tracks entries, ticks present, and ticks with every hostile within 3 tiles of an exit. A room is **draining** when hostiles stay at the border at least 80% of the time and have re-entered 3+ times or loitered 50+ ticks. A hostile that pushes deeper, or uses WORK/ATTACK against a wall or our structure, ends drain mode immediately.

While draining:
- No defenders are spawned, and the economy is not locked out of spawning.
- The bouncer does not advance the empire-wide war-mode timer.
- Towers ignore drain bait: creeps within 2 tiles of an exit that they can't kill within 2 ticks, unless the creep is damaging structures.

**Under attack** (`system.defense`):
- **Armed hostiles only:** a room is under attack only for a hostile with live ATTACK, RANGED_ATTACK or WORK parts (or a power creep). A 1-MOVE scout hopping on E32N45's border kept it "under attack". Every hostile still closes the ramparts.
- **Lost rooms come off:** the lists (`Memory.roomsUnderAttack`, `roomsPrepSalvager`) are pruned every tick of rooms no longer ours. A room of ours without a tower stays listed only while an armed hostile is in it. A room came off only through its own towers, so one lost while listed, or one with no tower (shardX's RCL2 decoys), stayed for good: a dozen on shardX.
- **One-volley kills:** towers shoot any hostile one volley of every tower kills (net of its own and its neighbours' healing, through boosted TOUGH): on a border tile, and in a room not under attack (scouts, unarmed hoppers). The scout on E32N45's border was never shot.

Always, not only while draining:
- A room leaves "under attack" only after 20 quiet ticks, so ramparts no longer open and close on every bounce.
- "Towers have no target" requests defenders only if a hostile is inside the room or sieging.
- Boosted player attackers are now recognised (`determineCreepThreat` used to always return false), so defenders spawn for them straight away.

**Energy aid under attack** (`system.energyAid.js`). The terminal energy queue (`Memory.energyNeedRooms`) is only served every 50 ticks by a room with 250k in storage and 50k in its terminal. shardX W1N9, attacked, sat at 80 energy with an empty terminal while E23N31 held 128k, and no room on the shard met that bar. Now a room attacked by another player (under attack, player creeps present, not NPCs or whitelisted) with under 30k in storage + terminal is an emergency:
- Every 10 ticks, each owned room with a terminal off cooldown, not itself under a player attack and not retiring, sends to the driest emergency room: up to 20k a send (at least 2k), never taking itself below 50k with the transfer cost counted. Sends to the same room in one tick count toward its batch, and the aid stops once the room holds 30k.
- The emergency room also moves to the front of the normal energy queue.
- **Using the aid** (`creep.logistics.homeEnergy`): under attack, or with the storage below 100k, every role draws energy from the terminal first: young-room workers, builders, repairers and distributors (`creep.workV2`), RCL5+ distributors and repairers. Young-room workers used to look only at the storage: W1N9's drained its last 120 while 18k of aid sat in the terminal.
- **On watch after a safe mode** (`system.siegeWatch.js`): while a room of ours is in safe mode or its cooldown (safe mode only ever answers an attack), its shard is on watch. Safe mode only pauses an attack: W1N9's attackers came back each time, and the room had spent its energy.
  - **The other rooms stockpile:** their energy reserve (`system.energyFlow.budget`) rises by 100k (RCL6+) or 50k (RCL4–5), so less goes into upgrading and repairs. Their terminals keep 60k energy ready to send instead of 30k (the lab worker's top-up, and the distributors no longer move terminal energy above that back to the storage).
  - **The watched room is supplied now:** every 100 ticks, once no emergency needs it, rooms send it energy until its storage + terminal hold 200k. Up to 20k a send; each donor keeps its usual reserve (50k at RCL6, 250k at RCL8). The watched room never donates.
  - **Back to normal:** the watch ends with the cooldown. If no attack came by then, the economy runs as before.
  - **Terminals only:** a room with no terminal (never built, or lost) puts no shard on watch, since it can't be sent energy. A room with no terminal of its own keeps no extra reserve, since it can't send any.
- **Stocking the storage:** the supplier feeds the towers from the storage and can't reach the terminal (W1N9: Supply 17,8, terminal 18,6), unless it stands next to it. So while the storage holds under 5,000 and the terminal has energy, distributors carrying terminal energy put it in the storage. Under attack they do this before the extensions; otherwise once spawns and extensions are full.

Defenders (`creep.combat.js`) fight from ramparts. Each claims the free walkable rampart closest to the towers' current target; posts are claimed once per room per tick, and a defender keeps its post unless another is clearly better.
- **Ranged boosts by need** (`defense.staffing.boostShortfall`): XKHO2 goes on as many ranged parts as the fight needs: what the easiest target's healing still outlasts after the towers and the defenders as they are (boosted parts counted boosted), at 30 extra damage per boosted part. None while they already win. Each defender boosts only its share (`memory.boostParts`, less what the room's other defenders are on their way to boost), rechecked every 10 ticks. They used to boost every ranged part whenever any attacker was boosted at all, while an outgunned quad simply ran (shardX E23N31). The flex lab switches to XKHO2 by the same test.
- **Posts are planned together** (`planPosts`, each tick per room): every rampart, and an open tile inside the rampart ring within range 3 of the enemy that no hostile can hit this tick or that the defender can tank (the damage there for as long as it is out in the open, with half its hits), goes to the defender it costs least. The best spot by the enemy goes to whoever is nearest it, so a line of defenders runs along a line of ramparts after the enemy, each a step or two, instead of the one furthest away crossing open ground. Chasing keeps attackers moving and off any one wall (shardX E23N31).
- **Fatigue in the open** (`creep.combat.exposedTicks`): a defender stepping onto an exposed tile is out there until the step's fatigue is gone (the terrain's cost times its non-MOVE parts, less its working MOVE power a tick), plus one tick of margin. A full-speed defender is out 2 ticks on road or plain and 6 on swamp. A road-built one (below) is out 2 on a road, 3 on plain and 11 on swamp, and lost MOVE parts slow it further. Paths (`exposeThreatZones`) and open-tile posts weigh the damage over those ticks: a tile it can't survive for that long is a wall, and the path cost rises with each extra tick.
  - **In range:** a defender stays put unless another tile is clearly better, and nearer is better. Being next to an enemy at all counts for more than staying put, so a free rampart beside the enemy wins: there a ranged mass attack hits for full damage. Deeper in a chain of ramparts is better too (`postDepths`: rampart steps from a post next to safe open ground). Ramparts are often reached only along other ramparts, so defenders fill a chain from its far end and leave the entrance free for the next one in. Boosted defenders pick first (by the share of their ranged parts boosted): the tile nearest the enemy is theirs even with an unboosted one on it, who is given another and swaps back along the chain. In E23N31 a defender held the middle of a chain beside the attackers, and the two ramparts beyond it stayed empty. An open tile is used only where no rampart in range is free.
  - **Out of range:** it moves along the ramparts towards the enemy, and never onto open ground. During a border drain, ramparts only.
  - **Inside the ring only:** never a tile outside it, and paths never cross outside (`insideRing`, from `system.safeMode.flood`): out there E23N31's defenders were cut up chasing a quad. A room whose ring isn't closed keeps its defenders on ramparts. A defender already outside may still path back in.
  - **Split cover** (`coverPlan`): with two or more enemy groups (threats within 3 of each other) damaging the walls, defenders are shared out by each group's wall damage: at least one each, nearest first, and the rest where there is most damage per defender. A group only gets defenders if enough of them, with the towers, beat its healing (`groupNeed`, the staffing rule); with fewer it only backs off a step and keeps shooting the wall from range 3, as E23N31's north quad did with 2 defenders on two 38-HEAL healers. Groups the rest can't beat get none, and with fewer than two groups it can beat at once there's no split. They keep their group from tick to tick. Each covers its group: posts by it, and fire on its worst wall-breaker when in range. Wall damage (`wallThreat`) counts what a hostile actually hits our ramparts and walls for, from the event log (averaged, halving every 3 ticks), so a ranged squad parked by the walls counts as well as one dismantling. Keeping the walls up beats chasing a kill on a squad that runs as soon as it's losing (shardX E23N31).
  - **Controller sortie** (`sortieTarget`, `skirmish`): the one time defenders leave the ring. All of these must hold: the ring is closed and the controller is outside it; a hostile has been breaking a wall or rampart next to the controller for 5 ticks running (dismantling or melee beside it; rangers firing as they pass don't count); every armed hostile in the room is within 4 of one of those breakers; and the defenders alone aren't outmatched by that group. Then they skirmish: in to range 3 of the fastest breaker, fire, and step back out of the group's reach in the same tick. Any other armed hostile anywhere in the room ends it at once, and a defender under half its hits goes back to the ring to be healed.
- **Parked on post:** a defender on its post is parked (`atSpot`): Traveler never swaps it away, and paths go around it. In W1N9 two defenders traded places every tick between the rampart at 23,7 and the open tile 22,8, because the one off the ramparts pathed through the other to a post beyond it. A post a defender gets no closer to for 5 ticks is passed over for 50.
- **How many defenders** (`defense.staffing.js`): enough to beat the enemy's healing with the towers, instead of a fixed 2 (young rooms) or 6 for any hostile at all. For each armed hostile: the healing it gets this tick (its own and its neighbours') × 1.3, through its boosted TOUGH, less what our towers deal at their range (600 within 5 tiles down to 150 at 20, only towers with energy). Divide by one full-size defender's ranged damage; the easiest target sets the count. At least 1 against a player, at most 8. W1N9's quad (40 XLHO2 HEAL, 1,920 healing a tick on any member) against three towers 7–8 tiles away (~1,590) needs 5 defenders of 20 ranged parts; it had 2, one of them 2 parts.
- **RCL5+ defender bodies** (`spawn.BuildCreeps5.buildOptimalDefender`): RANGED_ATTACK/MOVE pairs (up to 25), full speed on any ground unboosted. The MOVE-light body (1 MOVE per 4 ranged, 650 a block) is used only when a lab holds enough XZHO2 and energy to boost every MOVE part and isn't leased for guard squads. Such a defender (`memory.moveBoost`) boosts its MOVE first, whatever the enemy. Before, the MOVE-light body was always built: W1N9's 20-ranged, 5-move defenders had only ranged boosts available, crawled at a quarter speed off-road, and the defence failed.
  - **Built for roads** (`ringRoadsReady`): once the rampart ring holds and every swamp tile on it has its road, unboosted defenders get 2 RANGED_ATTACK per MOVE: full speed on roads, half on plain. That's 33 ranged + 17 MOVE at RCL8 (5,800 energy) and 32 + 16 at RCL7, against 25 + 25. Defender staffing sizes from the same body.
- **Full-size bodies:** young-room defenders are sized to the room's capacity and wait for the energy, instead of spawning from whatever is on hand. Only the first one may go out at half size rather than wait.
- **Border hoppers:** a hostile on an exit tile leaves next tick, so it is only focused (by defenders, `combat.intel` score) when it dies this tick, and a tower target on an exit tile is ignored for defender focus. Posts are chosen by the focus or the nearest armed hostile not on an exit tile. With only hoppers in the room, a defender keeps the last anchor it had (100 ticks), so it stays on its post. W1N9's defender walked toward a quad's back half on the border while it was in, and back when it hopped out, and never fired.
- **Crossing open ground:** an open tile within an attacker's reach is crossed (at a high path cost) when the defender can take 2 ticks of the damage dealt there with half its current hits; the towers heal it once it is on its rampart. Only tiles it couldn't survive are blocked. Before, every such tile was a wall: W1N9's 40-part defender (4,000 hits) could never reach the ramparts in range of the focused quad, and went from post to post without firing.
- **No HEAL with towers:** young-room defenders (`combat.bodies.youngDefender`) carry one HEAL only where the room has no tower; towers heal them, and the HEAL cost two ranged parts.
- **No upgrading under attack** (`system.maintenance.attackHold`): while the room is under attack, no upgrader is spawned (RCL8 upkeep included), upgraders don't upgrade or withdraw, and the upgrade supplier only hauls. The exception is a critical controller timer, under half its maximum: safe mode can't be activated below half less 5,000, so upgrading resumes just above that. They path only along ramparts or through tiles out of hostile reach. They leave the ramparts only to hunt unarmed intruders, and never while draining. Actions use the shared combat logic.

Tower repairs (`tower.Operate`):
- **Paced by the budget below RCL8:** a room still developing repairs ramparts, walls and roads as often as its spare energy pays for (`system.energyFlow.budget`). The towers that reach the room's repair target well may spend half the budget (a quarter without a storage, where building needs it), scaled by how well they reach it. Never slower than the old storage tiers, at most every tick; with nothing to spare, the old pace.
- **Worth the energy:** a tower repair falls off with range, 800 hits within 5 tiles down to 200 at 20, for the same 10 energy (a repairer does 100 hits an energy). For ramparts and walls (repairers keep those too), a tower below half strength on the target skips it unless it is under 10k hits; that applies in every room. Roads are always repaired, at any range: towers are the only ones that repair them (the weakest planned road first), so a far road skipped would decay and hold every road behind it back.

Tower fixes:
- Power-creep OPERATE/DISRUPT_TOWER effects are now applied to damage estimates.
- A remembered target that left the room or reached the border is dropped immediately.

## Travel

- **Exit tiles cost more** (`Traveler.withExitCost`, every path search): 10 instead of 2 for plains (terrain walls on the edge stay walls). A creep on an exit tile is moved to the next room, so a path running along a border cannot be walked, but PathFinder chose one when it was shorter: in shardX E27N39 two decoy creeps were routed west along E27N40's bottom row to reach a tile in E27N39 and bounced over the border for good. Crossing a border costs a little more; running along one costs a lot more than going round inside the room.

- **Unreachable targets** (`room.reach`): distributors and salvagers skip dropped energy and resources nobody can stand next to (every tile beside it a terrain wall, a blocking structure or a parked creep), and drop such a target when they have one. The tower supplier picks up energy dropped on its own tile. In shard1 E19N59 a pile under the parked supplier, ringed by towers, a link and the storage, held a distributor and a salvager on the storage's only two free tiles; the boosted 50-part repairers could not refill, with 900k stored.
  - A pile under a parked supplier is left to the supplier, whatever is beside it: it drew distributors into the dead-end tile behind the supplier in E19N44.

`traveler.js` (all `travelTo` calls) changes from stock Traveler:
- **Room route first:** every trip into another room plans its room route before the tile path, not only trips of 3+ rooms. Without it, a creep stepping off an exit tile could be routed back through the room it just left and bounce at the border. Roles no longer wipe their path when they change rooms (harasser, highway patrol, ranger, distant supplier, assault units).
- **Widening:** if walls cut off the rooms on the route, the search is widened to neighbouring rooms, then run without a room restriction (twice the ops) before giving up. Long, winding trips get a full path instead of a partial one that is walked back and forth.
- **Head-on blocks:** a creep stuck behind one of our own creeps swaps places with it, as long as the other creep isn't moving this tick and isn't parked at a work spot (miners, the tower supplier, anything `atSpot`/`onPoint`). This clears head-on deadlocks in 1-wide corridors.
- **Surplus miners:** a miner whose tile holds a healthy miner with the same job goes home and recycles, and a replacement waits only for one near death. A miner still walking to its flag can be swapped with. shardX E19N44's second storage miner blocked the only corridor through its base.
- **No ping-pong:** a creep that was just swapped out of the way while waiting near a spot (`range` > 1, e.g. idle by the spawn) stays there for 3 ticks instead of walking straight back. Idle mules, distributors and repairers wait within 3 tiles of their spawn rather than on the tiles next to it. Two idle creeps wanting the same tile used to swap places every tick until spawning gave one of them work.
- **Border walls** (`room.status.js`): a wall on an exit tile can only be the game's, at the edge of a novice or respawn zone, so each visible room's walled sides are noted (`Memory.borderWalls`). The side matters: a room walled to the north can still be mined from the south. `accessible(home, room)` needs the same `getRoomStatus` as home, and a way there around closed rooms and walled sides within 4 rooms. Remote spawning checks it for hand-placed flags as well as planned nodes, and far miners and mules with no way to their work go home and recycle. When the zone ends and its walls go, flags work again.
- **Rooms we cannot enter** (`room.status.js`): closed, "out of borders", or novice/respawn zones we are not in. shardX is a checkerboard of open and closed 10×10 sectors. `Game.map.getRoomStatus` is cached per room for 10,000 ticks. Such rooms are never routed through, never scouted (a shardX scout used to push against the border forever) and never expansion candidates; they count as known neighbours.
- **Unreachable targets** (`system.reachability.js`): special spawns check for a route from the home room avoiding claimed rooms before spawning. This covers observer harassers and flag commands (claim, helper, rangers, power, loot, supply, assault).
  - No route: the spawn is skipped and `Memory.unreachable["HOME>TARGET"]` holds it off for 10,000 ticks before the next check. A flag in an unreachable room no longer holds up the flag commands after it.
  - A harasser already on its way checks every 25 ticks; if its target has become unreachable it goes home and recycles.
- **Haulers turn back on their last delivery:** mules, distributors (including young-room ones) and the operator filling spawns work out what is left after a transfer (the store only updates next tick). When the load is spent, they start walking back to their link, storage or container on the same tick instead of stepping on toward the next sink. Shared helper: `returnIfEmptied` in `creep.logistics.js`.
- **Old source containers removed** (`system.rooms.clearSourceContainers`, every 500 ticks): once a room runs on link miners (RCL5+, storage, 2+ links: `Memory.RoomsAt5`), the container next to a source whose link stands (within 2) is destroyed. Its link miner only feeds the link, and the early harvesters that used and rebuilt the container are no longer spawned. A source still without its link keeps its container; the mineral's container is never touched.
- **Room miners (RCL5+ rooms on links, E29N43 shard3):**
  - **Which miner:** a storage miner if there is none, then an upgrade miner if there is none, however many storage miners there are. Chosen by count it never got past two storage miners. A surplus storage miner, with no upgrade miner around, is made the upgrade miner on the second source straight away (`spawn.BuildCreeps5.rebalanceMiners`).
  - **Near death** a miner still walks to its tile; its job then reads `storageMinerNearDeath`, and it used to find no flag and stop short, in the way.
  - **On the way to its tile** a miner can be swapped aside like any creep (`atSpot` false); on its tile it can't. A miner short of its tile blocked the only way to it.
- **Link roles** (`system.industry.updateRoomStructureLists`): the link right beside the storage is the storage link even when the controller is close; the controller link is the nearest other link within 4 of the controller; links beyond the first two at the sources are kept as other links, not dropped. In E29N43 (storage and controller 3 apart) the storage's own link had been taken for the controller link, and the source links never sent.
- **Parked creeps are obstacles:** creeps on their work tile (`atSpot`/`onPoint`: miners, the tower supplier, upgraders in position) are impassable in path planning, because they never move aside. Paths planned through the storage miner deadlocked a queue of haulers at the storage in E29N43.
  - **Upgraders in position** (`creep.upgrader`): an upgrader next to its link and within reach of the controller (also while the link refills), or upgrading wherever it works from when it has no link, is parked. It can't be swapped aside, others path around it, and it no longer steps aside for creeps that ask. Upgraders and helpers kept pushing working upgraders off their spot by the link to upgrade there themselves, which slowed the room down.
- **Spawn exits:** in the tick before a spawn finishes a creep, if every exit tile is taken, one of our non-parked creeps on an exit steps one tile outward (`spawn.exit.js`).
- **Portals only on purpose:** a portal tile is never walked onto unless it is the trip's destination. Every creep using `travelTo` (inter-shard units, highway patrols, power and deposit crews, quads) gets this.
  - **In sight:** portal tiles are impassable in the structure matrix, as before, and also in the quads' own path grids.
  - **Out of sight:** a room planned without vision had no structures in its path at all. Portal tiles seen there are now remembered in `Memory.portalTiles` and blocked in such plans.
  - **Cached paths:** a path planned before its portal was known is replanned the moment its next step is a portal tile.
  - **Why:** a quad's lead member in shardX W0N10 followed a path planned before the room was in sight onto a portal to an unrelated shard.
- **Stuck repaths:** after `stuckValue` ticks the creep looks for a way around the other creeps. If none reaches the goal, it keeps its real path and waits/swaps instead of walking off and straight back. (Previously this repath happened at random, and the partial path that came back produced the "move, wait, move back" loop.)

### Bad rooms

`system.badRooms.js` keeps `Memory.badRooms[room] = { o: owner, t: last seen }` for rooms whose controller is **claimed** by a player not on `Memory.whiteList`. Reserved rooms don't count.
- **Updates:** every visible room is checked every 5 ticks, plus each observer sweep and scout visit. Rooms that are no longer claimed (or are claimed by a friend) are dropped.
- **Routing:** multi-room routes and path searches never enter a bad room; only the trip's own start or destination room may be one (attackers). The route cache refreshes when the list changes.
- **Re-checks:** a bad room nobody has seen for 20,000 ticks is looked at again. An observer within 10 rooms picks it up after remote-mining requests. Otherwise the nearest home sends a 1-MOVE scout (checked every 500 ticks, up to 6 rooms away), so a room that lost its owner becomes passable again.

## Console debugging

`runtime.console.js` defines these commands on `global` at load, so they work in the game console after every reset. Output is split into console-sized lines.

- `mem()`: every top-level Memory key with its size, largest first.
- `mem('basePlan.E14N18')`: one Memory path (dot separated), printed in full.
- `mem('*')`: all of Memory. This is large and costs noticeable CPU on big Memory.
- `memCreeps()`: creep memory size by field and by role, to see what to trim.
- `roomReport('E14N18')`: everything about one room:
  - **Live state:** controller, energy, storage/terminal, structure and construction-site counts, spawns and what they're spawning, tower energy, lowest rampart, hostiles, creeps in the room.
  - **Maintenance mode:** whether the room is in it, and every reason it doesn't qualify (`system.maintenance.diagnose`).
  - **Memory:** every entry keyed by the room or listing it, including its `creepInQue` records.
  - **Creeps homed there:** role, TTL, and where they are.
  - **Flags:** in the room or named after it.

## Memory cleanup

Memory is serialized at the end of every tick and parsed at the start of the next, so its size costs CPU on every tick. (The Nightmare branch is no longer a rollback target, so none of this keeps its keys.)

**Heap-only keys** (`runtime.heapMemory.js`): data rebuilt from the game every few ticks never goes through Memory. That covers the structure ID lists (`labList`, `linkList`, `sourceList`, `mineralList`, `extractorList`, `powerSpawnList`, `factoryList`, `nukerList`, `observerList`), `roomConfigs`, `structureScanTick`, `repairTarget`, the tower caches, `mineralTotals`, `remotePlan`, `roomCPU` and `isSpawning`.
- **During the tick:** the main loop attaches them to `Memory` at the start (the same objects every tick, so all code still uses `Memory.labList` etc.) and detaches them before Memory is saved.
- **After a global reset:** they start out missing and their owners rebuild them. Room scans run before creeps act.
- **Console:** `mem()` and `roomReport()` still show them, marked "heap only".

**Cleanup pass** (`runtime.memoryCleanup.js`, every 1,000 ticks) removes:
- **Unused top-level keys:** the old base generator's keys, old CPU counters, `FarGuardNeeded`, `FarCreeps`, `hasFired`, `energyCap`, `ClosedrampartList`, `roomCreeps`, `hostileEnterTicks` and `flagCount`. The init no longer creates any of them, and the dead flag-count code is gone.
- **Creep fields nothing reads**, plus any creep field holding `false` or `null`. No code compares memory to `false`/`null` exactly, so a missing field reads the same.
- **Fields only some roles read** (`slimCreep`, also applied to every new creep at spawn):
  - `fromSpawn` is kept only by defenders, distributors, mules, repairers and lab workers.
  - `terminalID` is kept only by mules.
  - Lab workers derive `lab1..10` / `mineral1..10` every tick from the room's lab list, boost config and lab planner job; a short `rx` key notices reaction changes.
- **Operator lists:** the power creep operator's `towerList` / `spawnList`. It looks its towers and spawns up each tick from the per-tick structure cache.
- **Idle travel data:** `_trav` records of creeps with no path left.
- **Expired entries:** remote threats, "outmatched" marks, cached remote round trips, and the trip caches of homes no longer owned.
- **Old intel:** remote intel more than 3 rooms from every home, or not seen in 100,000 ticks.
- **Empty records:** empty `Memory.rooms` / `Memory.flags` entries.

The console command `memCreeps()` shows where creep memory goes: characters per field and per role.

## Measure in-game CPU

Normal behavior and existing visuals remain enabled by default. In the Screeps console:

```js
Memory.settings = Object.assign(Memory.settings || {}, { profile: true });
// Inspect after representative ticks:
JSON.stringify(Memory.phaseCPU);
// Stop profiling; turn off informational dashboards if desired:
Memory.settings.profile = false;
Memory.settings.visuals = false;
// Reset phase measurements:
delete Memory.phaseCPU;
```

Each phase records count, average and maximum CPU. Profiling adds no per-phase CPU reads when disabled. `spawningAndRooms` includes room management and its terminal trading; the `market` phase is empire account-resource trading. Total CPU averaging now includes final dashboard rendering. The visuals setting controls the empire/room dashboards; explicit tower/base debug visualizations and role speech keep their existing controls. Low-energy notifications remain active when dashboards are disabled.

**Dashboards** (`system.visuals`): one panel style (dark, a coloured edge, bars with right-aligned values) and one colour scheme (green good, amber watch, red act).
- **Every room:** a shard panel top right (GCL, bucket, CPU against the limit, credits, tick; a chip while the CPU governor sheds work); boosts bottom left, each T3 against its lab target as a bar, the value amber or red when short; base minerals bottom right in their game colours, red below the buying threshold for the lab rooms (`system.mineralBuy`); the stock counts terminals, storages and labs, computed whole on any tick (`system.labs.stockCached`, 50-tick heap cache per global instance; it used to read 0 everywhere on a fresh instance until the next recount, and counted terminals only); the latest notification along the bottom with its age.
- **Owned rooms,** top left: RCL (and controller progress below 8), stored energy, the spendable energy budget a tick (`system.energyFlow`), room CPU, the weakest rampart or wall, each spawn (what it is making and how far along), and chips for what needs attention: under attack, safe mode, maintenance, low energy.
- **World map,** owned rooms: a card with stored energy and RCL (a progress bar below 8), and the weakest defence and power when there are any; a red frame for an attacked room, amber for low energy.
- **World map,** rooms we do not own that memory knows (remote and expansion intel, other players' rooms, remote plans): a two-line card, coloured by kind, with how long ago it was seen. Red: another player's room (owner, towers). Green: our remote (sources mined of the room's, its home), red `OFF xN` while disabled after N strikes. Violet: the expansion target. Amber: reserved by another player. Grey: keeper rooms, and other scouted rooms with sources (faint). A red frame where our remote creeps are under attack. Rebuilt every 25 ticks, at most 250 cards.

### CPU governor (low-CPU behavior)

`runtime.cpuGovernor.js` replaces the old bucket thresholds (the odd-tick skip at bucket < 1,000, and the 500/750/2,000/3,000 cut-offs). It steers on **average CPU vs. the limit**, not the bucket level:
- **Average.** `Memory.cpuGov.ema` is a ~100-tick moving average of CPU used per tick.
- **Shed level.** `shed` (0-3) moves at most one step per 100 ticks: up while the average is over the limit, down once it's under 90% of the limit. Between those it holds, so it can't flip-flop.
- **Emergency.** A bucket under 500 with no recent pixel jumps straight to 3.
- **Pixels** (deluxe generation on this account: 9,000 of the bucket each, not 10,000) are generated on every shard at a 9,800 bucket. The bucket stops at 10,000, so waiting longer only loses CPU, and 800 stays as the critical reserve (a tick draws at most 500 of the bucket). The only other bar is one of our own rooms under a player's attack: a player's armed creeps in it (attack, ranged, dismantle or claim parts; a 1-part scout on E32N45's border is no attack), and the room not in safe mode (attackers waiting out a safe mode can't hurt it) and not a shardX decoy room (those are there to be attacked and are never defended; W1N7, with four enemy creeps in it, kept back every shardX pixel). shardX ignores that bar entirely: it has the most CPU to spare (about two thirds of its limit on average), so the 800 kept is plenty, and a quad camped in W1N22 had stopped its pixels. Pixels used to need nothing shed, the average under 90% of the limit, and an empty `Memory.roomsUnderAttack`. That list also holds remote and bait rooms (shard1 W41S24, a dozen on shardX), and shard2 and shard3 average close to their limits with something shed, so almost no shard made pixels with a full bucket. For 2,000 ticks after a pixel a low bucket is treated as expected, not as an emergency.

| Creep tier | Runs on (of every 4 ticks) at shed 0 / 1 / 2 / 3 |
|---|---|
| essential: miners, upgraders, mules, distributors, suppliers, defenders, guards, combat/power roles, young-room workers, keeper-room miners | 4 / 4 / 4 / 4 |
| economy: far mules/miners/claimers, mineral miners, helpers, scouts | 4 / 4 / 3 / 2 |
| optional: repairers, lab worker, controller supplier, scrapers, salvagers, patrols, harassers | 4 / 3 / 2 / 1 |

Thinned creeps are staggered by name so each tick sheds about the same share. Some creeps are promoted to essential when their work is urgent: repairers while the room is under attack, the lab worker while boosts are staged (`WarBoosts`/`RunningAssault`), and the controller supplier when the controller is under 20,000 ticks from downgrading.

Features stop as the shed level rises:
- **Shed 1:** road placement and remote-hauler re-scans stop.
- **Shed 2:** scouting, harasser spawns and remote planning stop.
- **Shed 3:** remote spawning stops.

Planning and scouting also wait for a 1,000 bucket so a spike can't exceed the tick limit. While shedding, the dashboard shows `CPU SHED n : average` above the TIME box.

### Per-room CPU

`runtime.roomCpu.js` charges CPU to the room that owns the work and keeps `Memory.roomCPU[room] = { a, n, l }` (average, samples, last tick charged):
- **Creeps and power creeps** → `memory.homeRoom` (remote creeps count toward their base).
- **Towers and defense** (rampart control, threat detection) → the tower's room.
- **Spawns and room management** (links, labs, power spawn, factory, nuker, observer, terminal market, spawn logic) → the spawn's room.
- **Base auto-build** → the room being built.

Shared work (flags, empire state, account market, dashboards, Memory parsing) isn't attributed, so room averages add up to somewhat less than the shard Average. The average is a plain mean for the first 500 samples, then an exponential average over ~500 ticks; idle ticks count as zero. Rooms unused for 10,000 ticks are dropped, and the `ResetAverages` flag clears them.

Each base room's panel shows its **Room CPU** and its share of the shard average. Measuring costs one `Game.cpu.getUsed()` per creep/tower/spawn; disable it with `Memory.settings.roomCpu = false`.

```js
JSON.stringify(_.mapValues(Memory.roomCPU, r => r.a)); // all rooms at a glance
```

Compare live averages over the same number of ticks and similar creep/room populations; include 50/1,000/5,000/10,000-tick maintenance boundaries. Reset averages between comparisons. This workspace has no live shard connection, so no production CPU percentage or deployment success is claimed.

## Validation

With Node 18+ (no dependencies):

```sh
npm test
npm run check
```

The suite covers 12,096 legacy role-dispatch scenarios and 864 legacy logistics action/state scenarios, link and lab intents, multi-spawn energy reservations, fresh Memory/global resets, power-creep-only attacks, cache invalidation, road placement ordering, and Traveler topology changes. Reference fixtures were extracted from commit `145bf440da2204774a2483ab7c57ef01195754f0`; they are test data, never runtime imports.

Deterministic operation-count checks show 30 typed queries over 200 structures reducing type inspections from 6,000 to 200, and a stable room over 11 ticks allocating one structure matrix rather than eleven. Road generation obtains terrain once per pass instead of up to 2,304 times. These are workload reductions, not measurements of server CPU. Tests use Screeps API mocks, so they do not simulate engine pathfinding, combat resolution, or live market contention.
