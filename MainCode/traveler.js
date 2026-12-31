/**
 * To start using Traveler, require it in main.js:
 * Example: var Traveler = require('Traveler.js');
 */
"use strict";
// Changes from stock Traveler (see README "Travel"):
//  - every trip to another room plans its room route first (Game.map.findRoute), not only trips
//    over 2 rooms: without it PathFinder may route back through the room just left, so a creep
//    stepping off an exit tile is sent straight back (exit bounce)
//  - rooms claimed by non-whitelisted players (system.badRooms) are never routed through; only
//    the trip's own start or destination room may be one
//  - a route whose rooms are cut off by walls is widened to neighbouring rooms, then dropped,
//    before giving up: long winding paths no longer end in a partial path walked back and forth
//  - stuck behind one of our own creeps that is not moving and not parked at a work spot: swap
//    places with it (head-on deadlocks in 1-wide corridors)
//  - distributors never plan a path out of their room to a target inside it (ROOM_BOUND)
//  - creeps repairing or building in place answer a stuck creep asking for their tile (giveWay)
//  - a repath around creeps that cannot reach the target is discarded: the creep waits and
//    pushes instead of walking away from its goal and back again
//  - a forced replan (options.repath) keeps the stuck count, so creeps replanned every tick
//    (round armed hostiles) still push blockers and path around creeps
//  - portals are never walked onto unless they are the destination: their tiles are remembered
//    (Memory.portalTiles) and blocked in rooms planned without vision, and a cached path is
//    replanned when its next step turns out to be a portal (shardX W0N10: a quad's lead member
//    followed a path planned before the room was seen into a portal to an unrelated shard)
//  - on entering a room, a cached path that runs into something there is replanned at once
//    (wallAhead), and the walls of novice/respawn zones are remembered for rooms out of sight
//    (room.status.zoneMatrix). shardX E1N10: the path into E2N10, planned unseen, stepped from its
//    exit tile into the zone's wall; the creep was put back over the border, waited out its stuck
//    count and planned the same path again. Attack quads stood there for over 400 ticks
const runtimeCache = require('runtime.cache');
const badRooms = require('system.badRooms');
const roomStatus = require('room.status');
Object.defineProperty(exports, "__esModule", {
    value: true
});
class Traveler {
    /**
     * move creep to destination
     * @param creep
     * @param destination
     * @param options
     * @returns {number}
     */
    static travelTo(creep, destination, options = {}, doFlee = false) {
            // uncomment if you would like to register hostile rooms entered
            // this.updateRoomStatus(creep.room);
            if (!destination) {
                return ERR_INVALID_ARGS;
            }
            if (creep.fatigue > 0) {
                Traveler.circle(creep.pos, "aqua", .3);
                return ERR_BUSY;
            }
            destination = this.normalizePos(destination);
            // Base-bound roles (ROOM_BOUND) never plan out of the room for a target in it. Without a room
            // limit a stuck replan (creeps as obstacles) or a route round hostiles could go out one exit and
            // back in another: shardX E28N31 under attack, a distributor briefly blocked headed out the north
            // exit to come back in from the west.
            if (!doFlee && options.maxRooms === undefined && creep.memory && ROOM_BOUND.has(creep.memory.priority) &&
                creep.pos && destination.roomName === creep.pos.roomName) {
                options.maxRooms = 1;
            }
            if (!doFlee && Traveler.passes(creep)) options.passing = creep;
            // manage case where creep is nearby destination
            let rangeToDestination = creep.pos.getRangeTo(destination);
            // Waiting near a spot (range > 1, e.g. idle by the spawn), just swapped out of someone's way
            // (pushBlocker) and still about there: stay. Walking straight back made two idle creeps
            // trade places forever. Trips to an actual target (range 1) are not delayed.
            if (!doFlee && options.range > 1 && Traveler.wasPushed(creep) && rangeToDestination <= options.range + 1) {
                return OK;
            }
            if (!doFlee) {
                if (options.range && rangeToDestination <= options.range) {
                    return OK;
                } else if (rangeToDestination <= 1) {
                    if (rangeToDestination === 1 && !options.range) {
                        let direction = creep.pos.getDirectionTo(destination);
                        if (options.returnData) {
                            options.returnData.nextPos = destination;
                            options.returnData.path = direction.toString();
                        }
                        // Someone of ours on the tile itself: swap them off (pushBlocker; never a parked worker), or
                        // ask the operator, which is never found as a creep, to move (it answers "x;y" said beside it).
                        // A step short, this used to walk into them every tick: E19N44's new storage miner stood
                        // beside its tile for 100+ ticks while a repairer worked from it.
                        if (!Traveler.pushBlocker(creep, direction) && typeof LOOK_POWER_CREEPS !== 'undefined' &&
                            destination.lookFor && destination.lookFor(LOOK_POWER_CREEPS).some(p => p.my)) {
                            creep.say(destination.x + ";" + destination.y);
                        }
                        Traveler.markMoved(creep);
                        return creep.move(direction);
                    }
                    return OK;
                }
            }
            // initialize data object
            if (!creep.memory._trav) {
                delete creep.memory._travel;
                creep.memory._trav = {};
            }
            let travelData = creep.memory._trav;
            let state = this.deserializeState(travelData, destination);
            // uncomment to visualize destination
            // this.circle(destination.pos, "orange");
            // check if creep is stuck
            if (this.isStuck(creep, state)) {
                state.stuckCount++;
                if (travelData.path && travelData.path.length > 0) {
                    let nextDirection = parseInt(travelData.path[0], 10);
                    if (nextDirection) {
                        let nextPos = Traveler.positionAtDirection(creep.pos, nextDirection);
                        if (nextPos) {
                            creep.say(nextPos.x + ";" + nextPos.y);
                        }
                    }
                }
                //creep.say(options.returnData.nextPos.x + ";" + options.returnData.nextPos.y);
                Traveler.circle(creep.pos, "magenta", state.stuckCount * .2);
            } else {
                state.stuckCount = 0;
            }
            // handle case where creep is stuck
            if (!options.stuckValue) {
                options.stuckValue = DEFAULT_STUCK_VALUE;
            }
            let aroundCreeps = false;
            if (state.stuckCount >= options.stuckValue && travelData.path) {
                options.ignoreCreeps = false;
                options.freshMatrix = true;
                delete travelData.path;
                aroundCreeps = true;
            }
            // TODO:handle case where creep moved by some other function, but destination is still the same
            // delete path cache if destination is different
            if (!this.samePos(state.destination, destination)) {
                if (options.movingTarget) {
                    // For moving targets, always delete path and recalculate to ensure we track the current position
                    delete travelData.path;
                    state.destination = destination;
                } else {
                    delete travelData.path;
                }
            } else if (options.movingTarget) {
                // Even if destination appears the same, for moving targets we should recalculate periodically
                // to ensure we're not stuck following an old path to where the target used to be
                if (travelData.path && travelData.path.length > 5) {
                    delete travelData.path;
                }
            }
            // A forced replan (options.repath) of a path that was still good keeps the stuck count. Creeps
            // routed round armed hostiles (combat.tactics.routeAround) replan every tick, and the reset
            // below zeroed it each time: they never pushed a blocker or planned around creeps. shardX
            // E29N36 under a ranged quad: far mules, the builder and a loaded mule jammed the core.
            let repathed = false;
            if (options.repath && Math.random() < options.repath) {
                // add some chance that you will find a new path randomly
                repathed = !!travelData.path;
                delete travelData.path;
            }
            // A cached path planned without vision can lead onto a portal: replan (portalAhead).
            if (travelData.path && Traveler.portalAhead(creep, travelData.path, state.stuckCount === 0 ? 1 : 0, destination)) {
                delete travelData.path;
            }
            // Just over a border: the path through here may have been planned without seeing the room (wallAhead).
            if (!doFlee && Traveler.isExit(creep.pos)) {
                roomStatus.noteZoneWalls(creep.room);
                if (travelData.path && !options.ignoreStructures && Traveler.wallAhead(creep, travelData.path, state.stuckCount === 0 ? 1 : 0)) {
                    delete travelData.path;
                }
            }
            // pathfinding
            let newPath = false;
            if (!travelData.path) {
                newPath = true;
                if (creep.spawning) {
                    return ERR_BUSY;
                }
                state.destination = destination;
                let cpu = Game.cpu.getUsed();
                let ret = this.findTravelPath(creep.pos, destination, options, doFlee);
                if (aroundCreeps && ret.incomplete) {
                    // No way around the creeps in the way: keep the real path and wait/push
                    // rather than walking off and coming straight back.
                    options.ignoreCreeps = true;
                    ret = this.findTravelPath(creep.pos, destination, options, doFlee);
                }
                let cpuUsed = Game.cpu.getUsed() - cpu;
                const profile = require('runtime.profile');
                if (profile.on()) {
                    profile.record('travel.pathfind', cpuUsed);
                    profile.record('path:' + ((creep.memory && creep.memory.priority) || 'unknown'), cpuUsed);
                    profile.path((creep.memory && creep.memory.priority) || 'unknown', creep.pos.roomName, destination.roomName, cpuUsed);
                }
                state.cpu = _.round(cpuUsed + state.cpu);
                if (state.cpu > REPORT_CPU_THRESHOLD) {
                    // see note at end of file for more info on this
                    //console.log(`TRAVELER: heavy cpu use: ${creep.name}, cpu: ${state.cpu} origin: ${creep.pos}, dest: ${destination}`);
                }
                let color = "orange";
                if (ret.incomplete) {
                    // uncommenting this is a great way to diagnose creep behavior issues
                    // console.log(`TRAVELER: incomplete path for ${creep.name}`);
                    color = "red";
                }
                if (options.returnData) {
                    //options.returnData.pathfinderReturn = ret;
                }
                travelData.path = Traveler.serializePath(creep.pos, ret.path, color);
                if (!repathed) state.stuckCount = 0;
            }
            this.serializeState(creep, destination, state, travelData);
            if (!travelData.path || travelData.path.length === 0) {
                return ERR_NO_PATH;
            }
            if (options.returnData) {
                options.returnData.state = travelData.state;
                options.returnData.path = travelData.path;
            }
            // consume path
            if (state.stuckCount === 0 && !newPath) {
                travelData.path = travelData.path.substr(1);
            }
            let nextDirection = parseInt(travelData.path[0], 10);
            // (One it may displace: at once, not after a tick's standing in front of it.)
            if (nextDirection && (state.stuckCount > 0 || Traveler.displaces(creep, nextDirection))) {
                Traveler.pushBlocker(creep, nextDirection);
            }
            Traveler.markMoved(creep);
            /*if (options.returnData) {
                if (nextDirection) {
                    let nextPos = Traveler.positionAtDirection(creep.pos, nextDirection);
                    if (nextPos) {
                        options.returnData.nextPos = nextPos;
                    }
                }
                options.returnData.state = state;
                options.returnData.path = travelData.path;
            }*/
            return creep.move(nextDirection);
        }
        /**
         * make position objects consistent so that either can be used as an argument
         * @param destination
         * @returns {any}
         */
    static normalizePos(destination) {
            if (!(destination instanceof RoomPosition)) {
                return destination.pos;
            }
            return destination;
        }
        /**
         * check if room should be avoided by findRoute algorithm
         * @param roomName
         * @returns {RoomMemory|number}
         */
    static checkAvoid(roomName) {
            // Rooms we cannot enter (closed / out of borders: room.status) are never routed through.
            return badRooms.isBad(roomName) || !roomStatus.open(roomName) ||
                !!(Memory.rooms && Memory.rooms[roomName] && Memory.rooms[roomName].avoid);
        }
        /**
         * remember that a creep issued its own move this tick (pushBlocker leaves it alone)
         */
    static markMoved(creep) {
            if (Traveler._movedTick !== Game.time) {
                Traveler._movedTick = Game.time;
                Traveler._moved = Object.create(null);
            }
            Traveler._moved[creep.name] = true;
        }
    static movedThisTick(creep) {
            return Traveler._movedTick === Game.time && !!Traveler._moved[creep.name];
        }
        /**
         * our own creep standing on the next tile and going nowhere: swap places with it. Creeps
         * that run later this tick override this with their own move; parked workers (miners,
         * the tower supplier, anything at its spot) are never pushed: the path goes around them
         * after stuckValue ticks instead.
         */
    // Who changes places with a parked one: the operator with defenders and repairers (shardX W1N9, 2026-12-30: boxed in by them
    // it went round over the wall), and a repairer after the energy in front of the walls with the defender there
    // (defense.loot). The one displaced goes back to its place the tick after.
    static mayDisplace(creep, blocker) {
            const m = creep.memory || {}, role = ((blocker && blocker.memory && blocker.memory.priority) || '').replace(/NearDeath$/, '');
            if (m.priority === 'baseOp') return role === 'defender' || role === 'repair';
            // A defender on its way to its post: any worker in the way, at once.
            if (creep._toPost) return WORK_PEERS.has(role) || HAULERS.has(role);
            if (role !== 'defender') return false;
            // Anyone working by the walls gets past one with nobody in range (memory.spare); it steps back after.
            return !!m.loot || !!creep._looting || (!!blocker.memory.spare && Traveler.wallWorker(creep));
        }
    // The room's matrix for one that may displace parked creeps: their tiles as if nobody stood there. To every path they are
    // walls; a line of defenders on the ramparts left W1N9's operator only the way outside.
    static passMatrix(creep, room) {
            const matrix = Traveler.getStructureMatrix(room), bare = Traveler._bareMatrix[room.name];
            const swaps = bare && Traveler.passes(creep) ? Traveler.parkedCreeps(room).filter(c => Traveler.mayDisplace(creep, c)) : [];
            if (!swaps.length) return matrix;
            const out = matrix.clone();
            for (const c of swaps) out.set(c.pos.x, c.pos.y, bare.get(c.pos.x, c.pos.y));
            return out;
        }
    static passes(creep) { const m = creep.memory || {}; return m.priority === 'baseOp' || !!m.loot || !!creep._looting || !!creep._toPost || Traveler.wallWorker(creep); }
    static wallWorker(creep) {
            const role = ((creep.memory && creep.memory.priority) || '').replace(/NearDeath$/, '');
            return (WORK_PEERS.has(role) || HAULERS.has(role)) && !!creep.room && (Memory.roomsUnderAttack || []).includes(creep.room.name);
        }
    // Repairing from where it stands, this tick or last (noteWork): a fellow worker doesn't take its tile (pushBlocker).
    static noteWork(creep) { Traveler._working[creep.name] = Game.time; }
    static atWork(creep) { return Game.time - (Traveler._working[creep.name] || -10) <= 1; }
    static displaces(creep, direction) {
            if (!Traveler.passes(creep)) return false;
            const next = Traveler.positionAtDirection(creep.pos, direction);
            const blocker = next && next.lookFor(LOOK_CREEPS)[0];
            return !!blocker && blocker.my && Traveler.mayDisplace(creep, blocker);
        }
    static pushBlocker(creep, direction) {
            const next = Traveler.positionAtDirection(creep.pos, direction);
            if (!next) return false;
            const blocker = next.lookFor(LOOK_CREEPS)[0];
            if (!blocker || !blocker.my || blocker.spawning || blocker.fatigue > 0 || Traveler.movedThisTick(blocker)) return false;
            const memory = blocker.memory || {};
            // An attack quad member moves only with its squad (creep.attackQuad): a swap breaks the 2x2. At home
            // (boosting, waiting for the rest) it is swapped like anyone: never swapped, members waiting there for
            // their boosts jammed E19N44's base.
            if (memory.attackSquad && blocker.room && blocker.room.name !== memory.homeRoom) return false;
            // A worker of a parked role still on its way to its tile (atSpot false) can be swapped: a
            // miner short of its tile blocked the only way to it (E29N43's storage corridor).
            // Likewise one walking to its flag (ignoreTravel set on the way, atSpot only on arrival).
            const onTheWay = memory.ignoreTravel && !memory.atSpot;
            // A far miner is parked at its remote source, not in its home room (waiting there for the
            // remote to reopen, it held E32N39's Supply tile and the supplier could not push it off).
            const awayFromWork = !!memory.destination && /^farMiner/.test(memory.priority || '') && blocker.room && blocker.room.name !== memory.destination;
            const parked = memory.atSpot || memory.onPoint || (PARKED_ROLES.has(memory.priority) && memory.atSpot !== false && !onTheWay && !awayFromWork);
            // A worker that chose its own tile (builder, upgrader, helper...) holds it only off the room's
            // chokes (room.chokepoints): on one it is swapped aside like anyone. shardX E19N44's builder
            // parked in the single-file way to the south extensions and nothing got past it.
            if (parked && !Traveler.mayDisplace(creep, blocker) && Traveler.holdsTile(blocker)) return false;
            // Its own work done from that very tile: the way ends there, and the one put out would come straight back for it.
            if (WORK_PEERS.has(creep.memory && creep.memory.priority) && WORK_PEERS.has(memory.priority) && Traveler.atWork(blocker) &&
                ((creep.memory._trav && creep.memory._trav.path) || '').length <= 1) return false;
            // Never swapped onto a tile in an armed hostile's reach (with the ticks it would be stuck there:
            // combat.tactics.workerDanger): repairers were pushed out of safe work tiles into a quad's
            // range by creeps coming the other way. Fighters see to themselves.
            if (!FIGHTERS.has(memory.priority) && require('combat.tactics').unsafeFor(blocker, creep.pos.x, creep.pos.y)) return false;
            if (blocker.move(blocker.pos.getDirectionTo(creep.pos)) !== OK) return false;
            Traveler._pushed[blocker.name] = Game.time;
            return true;
        }
        /**
         * a creep working in place (repairing, building) answers one of ours beside it that asks for its
         * tile (a stuck creep says the tile it is stepping onto, "x;y"): it steps onto the asker's tile while
         * the asker steps onto its own, a swap. fits(x, y): the asker's tile is still within reach of its
         * work. A fellow worker (WORK_PEERS) is answered only then: two workers in a line to one job used to
         * trade places with the one behind always out of range. Never onto a tile in an armed hostile's
         * reach. shardX E23N31: builders and repairers on the new ramparts stood in the base's roads and the
         * traffic asking them to move waited (builders never answered, repairers only every 5th tick).
         * Returns true when it is moving.
         */
    static giveWay(creep, fits = () => true) {
            if (!creep || !creep.pos || typeof creep.pos.findInRange !== 'function' || creep.fatigue > 0 ||
                creep.spawning || Traveler.movedThisTick(creep)) return false;
            let askers = Traveler.askersFor(creep);
            if (!askers) {
                const asksHere = other => {
                    if (!other || other.id === creep.id || typeof other.saying !== 'string') return false;
                    const m = SAY_TILE.exec(other.saying);
                    return !!m && +m[1] === creep.pos.x && +m[2] === creep.pos.y;
                };
                askers = creep.pos.findInRange(FIND_MY_CREEPS, 1, { filter: asksHere }) || [];
                if (typeof FIND_MY_POWER_CREEPS !== 'undefined') {
                    askers = askers.concat(creep.pos.findInRange(FIND_MY_POWER_CREEPS, 1, { filter: asksHere }) || []);
                }
            }
            for (const asker of askers) {
                const priority = asker.memory && asker.memory.priority;
                if (WORK_PEERS.has(priority) && !fits(asker.pos.x, asker.pos.y)) continue;
                if (require('combat.tactics').unsafeFor(creep, asker.pos.x, asker.pos.y)) continue;
                if (creep.move(creep.pos.getDirectionTo(asker.pos)) !== OK) continue;
                Traveler.markMoved(creep);
                if (typeof creep.say === 'function') creep.say("💦", true);
                return true;
            }
            return false;
        }
    /**
         * our creeps (then power creeps) beside this one asking for its tile ("x;y", said last tick). Indexed once
         * per room per tick by the tile asked for: every working creep used to scan its neighbours every tick.
         * Null without a room to index (giveWay then scans as before).
         */
    static askersFor(creep) {
            const room = creep.room;
            if (!room || typeof room.find !== 'function') return null;
            if (Traveler._askTick !== Game.time) {
                Traveler._askTick = Game.time;
                Traveler._askers = Object.create(null);
            }
            let index = Traveler._askers[room.name];
            if (!index) {
                index = Traveler._askers[room.name] = Object.create(null);
                const add = other => {
                    if (!other || typeof other.saying !== 'string') return;
                    const m = SAY_TILE.exec(other.saying);
                    if (!m) return;
                    const k = +m[1] * 50 + +m[2];
                    (index[k] || (index[k] = [])).push(other);
                };
                for (const other of runtimeCache.findShared(room, FIND_MY_CREEPS)) add(other);
                if (typeof FIND_MY_POWER_CREEPS !== 'undefined') for (const other of runtimeCache.findShared(room, FIND_MY_POWER_CREEPS)) add(other);
            }
            const list = index[creep.pos.x * 50 + creep.pos.y];
            if (!list) return [];
            return list.filter(o => o.id !== creep.id && o.pos && o.pos.roomName === creep.pos.roomName &&
                Math.max(Math.abs(o.pos.x - creep.pos.x), Math.abs(o.pos.y - creep.pos.y)) <= 1);
        }
    /**
         * our creeps beside this one asking for its tile, for the roles that answer by themselves (they each scanned their
         * neighbours for a talking creep, every tick): the index above, or a scan without a room to index.
         */
    static talkers(creep) {
            const list = Traveler.askersFor(creep);
            if (list) return list;
            return creep.pos.findInRange(FIND_MY_CREEPS, 1, {
                filter: other => {
                    const m = other.id !== creep.id && other.saying ? SAY_TILE.exec(other.saying) : null;
                    return !!m && +m[1] === creep.pos.x && +m[2] === creep.pos.y;
                }
            });
        }
    static wasPushed(creep) {
            const at = Traveler._pushed[creep.name];
            if (at === undefined) return false;
            if (Game.time - at > PUSH_SETTLE) {
                delete Traveler._pushed[creep.name];
                return false;
            }
            return true;
        }
        /**
         * check if a position is an exit
         * @param pos
         * @returns {boolean}
         */
    static withExitCost(roomName, matrix) {
            let edges = Traveler._edges[roomName];
            if (!edges) {
                if (!Game.map || typeof Game.map.getRoomTerrain !== 'function') return matrix;
                edges = [];
                const terrain = Game.map.getRoomTerrain(roomName);
                for (let i = 0; i < 50; i++) {
                    for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) {
                        if (!(terrain.get(x, y) & TERRAIN_MASK_WALL)) edges.push(x * 50 + y);
                    }
                }
                Traveler._edges[roomName] = edges;
            }
            if (!edges.length) return matrix;
            // Cached: every room of every search used to copy its matrix and set the edges again.
            // A room out of sight with no portals depends on terrain only: kept for good. Any other
            // base matrix is shared for its tick (getStructureMatrix / getCreepMatrix): memoised on
            // the object itself. PathFinder never writes to a matrix, and roomCallback gets a clone.
            if (!matrix) {
                const kept = Traveler._exitTerrain[roomName];
                if (kept) return kept;
                return (Traveler._exitTerrain[roomName] = Traveler.markEdges(new PathFinder.CostMatrix(), edges));
            }
            const memo = Traveler._exitMemo.get(matrix);
            if (memo) return memo;
            const m = Traveler.markEdges(matrix.clone(), edges);
            Traveler._exitMemo.set(matrix, m);
            return m;
        }
    static markEdges(m, edges) {
            for (const t of edges) {
                const x = Math.floor(t / 50), y = t % 50;
                if (m.get(x, y) === 0) m.set(x, y, EXIT_COST);
            }
            return m;
        }
    static isExit(pos) {
            return pos.x === 0 || pos.y === 0 || pos.x === 49 || pos.y === 49;
        }
        /**
         * check two coordinates match
         * @param pos1
         * @param pos2
         * @returns {boolean}
         */
    static sameCoord(pos1, pos2) {
            return pos1.x === pos2.x && pos1.y === pos2.y;
        }
        /**
         * check if two positions match
         * @param pos1
         * @param pos2
         * @returns {boolean}
         */
    static samePos(pos1, pos2) {
            return this.sameCoord(pos1, pos2) && pos1.roomName === pos2.roomName;
        }
        /**
         * draw a circle at position
         * @param pos
         * @param color
         * @param opacity
         */
    static circle(pos, color, opacity) {
            if (!travelerVisualize()) return;
            new RoomVisual(pos.roomName).circle(pos, {
                radius: .45,
                fill: "transparent",
                stroke: color,
                strokeWidth: .15,
                opacity: opacity
            });
        }
        /**
         * update memory on whether a room should be avoided based on controller owner
         * @param room
         */
    static updateRoomStatus(room) {
            if (!room) {
                return;
            }
            if (room.controller) {
                if (room.controller.owner && !room.controller.my) {
                    room.memory.avoid = 1;
                } else {
                    delete room.memory.avoid;
                }
            }
        }
        /**
         * find a path from origin to destination
         * @param origin
         * @param destination
         * @param options
         * @returns {PathfinderReturn}
         */
    static findTravelPath(origin, destination, options = {}, doFlee = false) {
            _.defaults(options, {
                ignoreCreeps: true,
                maxOps: DEFAULT_MAXOPS,
                range: 1,
                flee: doFlee
            });
            if (options.movingTarget) {
                // For moving targets, use a smaller range to get closer for better tracking
                if (!options.range) {
                    options.range = 1;
                }
            }
            origin = this.normalizePos(origin);
            destination = this.normalizePos(destination);
            let originRoomName = origin.roomName;
            let destRoomName = destination.roomName;
            // check to see whether findRoute should be used
            let roomDistance = Game.map.getRoomLinearDistance(origin.roomName, destination.roomName);
            let allowedRooms = options.route;
            const crossRoom = originRoomName !== destRoomName && options.maxRooms !== 1;
            if (!allowedRooms && (options.useFindRoute || (options.useFindRoute === undefined && crossRoom))) {
                let route = this.findRoute(origin.roomName, destination.roomName, options, doFlee);
                if (route) {
                    allowedRooms = route;
                }
            }
            // A long route needs a long search: with the default ops, a route of many rooms came back incomplete, and
            // the creep walked its partial path into the corner nearest the goal and stood there. shardX E28N38
            // (2026-12-17): attack squads for E26N36, 21 rooms round by E30N31, needed ~35,000 ops (test).
            if (allowedRooms && options.maxOps === DEFAULT_MAXOPS) {
                options.maxOps = Math.min(MAX_ROUTE_OPS, Math.max(DEFAULT_MAXOPS, Object.keys(allowedRooms).length * OPS_PER_ROOM));
            }
            let roomsSearched = 0;
            let callback = (roomName) => {
                if (allowedRooms) {
                    if (!allowedRooms[roomName]) {
                        return false;
                    }
                } else if (!options.allowHostile && Traveler.checkAvoid(roomName) && roomName !== destRoomName && roomName !== originRoomName) {
                    return false;
                }
                roomsSearched++;
                let matrix;
                let room = Game.rooms[roomName];
                if (room) {
                    if (options.ignoreStructures) {
                        matrix = new PathFinder.CostMatrix();
                        if (!options.ignoreCreeps) {
                            Traveler.addCreepsToMatrix(room, matrix);
                        }
                    } else if (options.ignoreCreeps || roomName !== originRoomName) {
                        matrix = options.passing ? this.passMatrix(options.passing, room) : this.getStructureMatrix(room);
                    } else {
                        matrix = this.getCreepMatrix(room);
                    }
                    if (options.obstacles) {
                        matrix = matrix.clone();
                        for (let obstacle of options.obstacles) {
                            if (obstacle.pos.roomName !== roomName) {
                                continue;
                            }
                            matrix.set(obstacle.pos.x, obstacle.pos.y, 0xff);
                        }
                    }
                }
                if (!room) {
                    matrix = roomStatus.zoneMatrix(roomName);
                    const portals = Traveler.portalTiles(roomName);
                    if (portals.size) {
                        matrix = matrix ? matrix.clone() : new PathFinder.CostMatrix();
                        for (const tile of portals) {
                            const x = Math.floor(tile / 50), y = tile % 50;
                            if (roomName !== destRoomName || x !== destination.x || y !== destination.y) matrix.set(x, y, 0xff);
                        }
                    }
                }
                // Exit tiles cost EXIT_COST: a creep on one is moved to the next room, so a path along a
                // border cannot be walked. PathFinder took one (shardX E27N39: two decoy creeps sent west
                // along E27N40's bottom row to reach a tile in E27N39, bouncing over the border for good).
                // Crossing a border costs a little more; running along one costs a lot.
                matrix = Traveler.withExitCost(roomName, matrix);
                if (options.roomCallback) {
                    if (!matrix) {
                        matrix = new PathFinder.CostMatrix();
                    }
                    let outcome = options.roomCallback(roomName, matrix.clone());
                    if (outcome !== undefined) {
                        return outcome;
                    }
                }
                return matrix;
            };
            const search = (maxOps) => PathFinder.search(origin, {
                pos: destination,
                range: options.range
            }, {
                maxOps: maxOps,
                maxRooms: options.maxRooms,
                plainCost: options.offRoad ? 1 : options.ignoreRoads ? 1 : 2,
                swampCost: options.offRoad ? 1 : options.ignoreRoads ? 5 : 10,
                flee: options.flee,
                roomCallback: callback,
            });
            // Which search reached this target last time (_searchMemo): a route walled off needs the widened
            // search, or none at all, and every creep going the same way used to pay for all three searches
            // on every repath (50-70 CPU in one turn on shardX). Not for searches around creeps (transient).
            const widenable = allowedRooms && !options.route && !options.flee;
            const memoKey = widenable && options.ignoreCreeps !== false ? Traveler.searchKey(origin, destination, options) : undefined;
            const memo = memoKey && Traveler._searchMemo[memoKey];
            const known = memo && memo.until > Game.time ? memo.m : undefined;
            let ret;
            if (known === 'wide' || known === 'open') {
                const routeRooms = allowedRooms;
                allowedRooms = known === 'wide' ? Traveler.widenRoute(routeRooms, options) : undefined;
                const quick = search(known === 'wide' ? options.maxOps : Math.max(DEFAULT_MAXOPS * 2, options.maxOps));
                if (!quick.incomplete) {
                    ret = quick;
                } else {
                    allowedRooms = routeRooms;   // no longer works: the full sequence below
                    delete Traveler._searchMemo[memoKey];
                }
            }
            if (!ret) {
                ret = search(options.maxOps);
                if (!ret.incomplete && known === 'fail') delete Traveler._searchMemo[memoKey];
                // Every search failed a moment ago: the route's result is what they would end with anyway.
                if (ret.incomplete && widenable && known !== 'fail') {
                    // The route's rooms are cut off by walls (findRoute only knows room links):
                    // widen to the neighbours (never bad rooms), then search without a route.
                    let mode;
                    allowedRooms = Traveler.widenRoute(allowedRooms, options);
                    const wider = search(options.maxOps);
                    if (!wider.incomplete) {
                        ret = wider;
                        mode = 'wide';
                    } else {
                        allowedRooms = undefined;
                        const open = search(Math.max(DEFAULT_MAXOPS * 2, options.maxOps));   // no room limit: never more than the route's
                        if (!open.incomplete) ret = open;
                        mode = open.incomplete ? 'fail' : 'open';
                    }
                    if (memoKey) {
                        const ttl = options.roomCallback ? SEARCH_MEMO_TTL_CALLBACK : mode === 'fail' ? SEARCH_FAIL_TTL : SEARCH_MEMO_TTL;
                        Traveler._searchMemo[memoKey] = { m: mode, until: Game.time + ttl };
                    }
                }
            }
            if (ret.incomplete && options.ensurePath) {
                if (options.useFindRoute === undefined) {
                    // handle case where pathfinder failed at a short distance due to not using findRoute
                    // can happen for situations where the creep would have to take an uncommonly indirect path
                    // options.allowedRooms and options.routeCallback can also be used to handle this situation
                    if (roomDistance <= 2) {
                        console.log(`TRAVELER: path failed without findroute, trying with options.useFindRoute = true`);
                        console.log(`from: ${origin}, destination: ${destination}`);
                        options.useFindRoute = true;
                        ret = this.findTravelPath(origin, destination, options, doFlee);
                        console.log(`TRAVELER: second attempt was ${ret.incomplete ? "not " : ""}successful`);
                        return ret;
                    }
                    // TODO: handle case where a wall or some other obstacle is blocking the exit assumed by findRoute
                } else {}
            }
            return ret;
        }
        /**
         * find a viable sequence of rooms that can be used to narrow down pathfinder's search algorithm
         * @param origin
         * @param destination
         * @param options
         * @returns {{}}
         */
    // findTravelPath's memo key: the origin room, the target tile and what decides whether a search can reach it.
    static searchKey(origin, destination, options) {
            return origin.roomName + '>' + destination.roomName + ':' + destination.x + ',' + destination.y + '|' + options.range + '|' +
                options.maxOps + '|' + (options.maxRooms || 0) + '|' + (options.allowHostile ? 1 : 0) + (options.ignoreStructures ? 1 : 0) +
                (options.roomCallback ? 1 : 0) + (options.obstacles ? 1 : 0) + '|' + badRooms.version();
        }
    static widenRoute(allowedRooms, options) {
            const wider = Object.assign({}, allowedRooms);
            for (const roomName in allowedRooms) {
                const exits = Game.map.describeExits(roomName) || {};
                for (const dir in exits) {
                    const next = exits[dir];
                    if (options.allowHostile || !Traveler.checkAvoid(next)) wider[next] = true;
                }
            }
            return wider;
        }
    static findRoute(origin, destination, options = {}, doFlee = false) {
            let restrictDistance = options.restrictDistance || Game.map.getRoomLinearDistance(origin, destination) + 10;
            // Remote creeps repath across the same rooms constantly; reuse recent routes.
            // Custom route callbacks can depend on caller state, so those are never cached.
            const cacheKey = options.routeCallback ? undefined : [origin, destination, restrictDistance,
                options.preferHighway ? (options.highwayBias || 2.5) : 0, options.allowHostile ? 1 : 0, options.allowSK ? 1 : 0,
                badRooms.version()].join('|');
            if (cacheKey) {
                const cached = Traveler._routeCache[cacheKey];
                if (cached && Game.time - cached.tick < ROUTE_CACHE_TTL) {
                    return cached.rooms;
                }
            }
            let allowedRooms = {
                [origin]: true, [destination]: true
            };
            let highwayBias = 1;
            if (options.preferHighway) {
                highwayBias = 2.5;
                if (options.highwayBias) {
                    highwayBias = options.highwayBias;
                }
            }
            let ret = Game.map.findRoute(origin, destination, {
                routeCallback: (roomName) => {
                    if (options.routeCallback) {
                        let outcome = options.routeCallback(roomName);
                        if (outcome !== undefined) {
                            return outcome;
                        }
                    }
                    let rangeToRoom = Game.map.getRoomLinearDistance(origin, roomName);
                    if (rangeToRoom > restrictDistance) {
                        // room is too far out of the way
                        return Number.POSITIVE_INFINITY;
                    }
                    if (!options.allowHostile && Traveler.checkAvoid(roomName) &&
                        roomName !== destination && roomName !== origin) {
                        // room is marked as "avoid" in room memory
                        return Number.POSITIVE_INFINITY;
                    }
                    let parsed;
                    if (options.preferHighway) {
                        parsed = /^[WE]([0-9]+)[NS]([0-9]+)$/.exec(roomName);
                        let isHighway = (parsed[1] % 10 === 0) || (parsed[2] % 10 === 0);
                        if (isHighway) {
                            return 1;
                        }
                    }
                    // SK rooms are avoided when there is no vision in the room, harvested-from SK rooms are allowed
                    if (!options.allowSK && !Game.rooms[roomName]) {
                        if (!parsed) {
                            parsed = /^[WE]([0-9]+)[NS]([0-9]+)$/.exec(roomName);
                        }
                        let fMod = parsed[1] % 10;
                        let sMod = parsed[2] % 10;
                        let isSK = !(fMod === 5 && sMod === 5) &&
                            ((fMod >= 4) && (fMod <= 6)) &&
                            ((sMod >= 4) && (sMod <= 6));
                        if (isSK) {
                            return 10 * highwayBias;
                        }
                    }
                    return highwayBias;
                },
            });
            if (!_.isArray(ret)) {
                console.log(`couldn't findRoute to ${destination}`);
                return;
            }
            for (let value of ret) {
                allowedRooms[value.room] = true;
            }
            if (cacheKey) {
                Traveler._routeCache[cacheKey] = { tick: Game.time, rooms: allowedRooms };
            }
            return allowedRooms;
        }
        /**
         * check how many rooms were included in a route returned by findRoute
         * @param origin
         * @param destination
         * @returns {number}
         */
    static routeDistance(origin, destination) {
            let linearDistance = Game.map.getRoomLinearDistance(origin, destination);
            if (linearDistance >= 32) {
                return linearDistance;
            }
            let allowedRooms = this.findRoute(origin, destination);
            if (allowedRooms) {
                return Object.keys(allowedRooms).length;
            }
        }
        /**
         * build a cost matrix based on structures in the room. Will be cached for more than one tick. Requires vision.
         * @param room
         * @param freshMatrix
         * @returns {any}
         */
    static getStructureMatrix(room) {
            // Per-tick cache for structure matrices
            if (Traveler._cacheTick !== Game.time) {
                Traveler._cacheTick = Game.time;
                Traveler._structureMatrixCache = {};
                Traveler._creepMatrixCache = {};
            }
            const key = room.name;
            if (Traveler._structureMatrixCache && Traveler._structureMatrixCache[key]) {
                return Traveler._structureMatrixCache[key];
            }
            // Validate topology every used tick; retain only matrices/signatures,
            // never last tick's structure objects. Hits/energy do not affect paths.
            const structures = runtimeCache.findShared(room, FIND_STRUCTURES);   // read only: no copy
            const sites = runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES);
            let entry = Traveler._topologyCache[key];
            let unchanged = entry && entry.structures.length === structures.length && entry.sites.length === sites.length;
            // Compare primitive records without allocating signatures every tick.
            if (unchanged) {
                for (let i = 0; i < structures.length; i++) {
                    const now = structures[i], previous = entry.structures[i];
                    if (now.pos.x !== previous.x || now.pos.y !== previous.y || now.structureType !== previous.type ||
                        !!now.my !== previous.my || !!now.isPublic !== previous.public) { unchanged = false; break; }
                }
            }
            if (unchanged) {
                for (let i = 0; i < sites.length; i++) {
                    const now = sites[i], previous = entry.sites[i];
                    if (now.pos.x !== previous.x || now.pos.y !== previous.y || now.structureType !== previous.type) { unchanged = false; break; }
                }
            }
            if (!unchanged) {
                entry = {
                    structures: structures.map(s => ({ x: s.pos.x, y: s.pos.y, type: s.structureType, my: !!s.my, public: !!s.isPublic })),
                    sites: sites.map(s => ({ x: s.pos.x, y: s.pos.y, type: s.structureType })),
                    matrix: Traveler.addStructuresToMatrix(room, new PathFinder.CostMatrix(), 1),
                };
                Traveler._topologyCache[key] = entry;
            }
            entry.lastUsed = Game.time;
            // Bound heap growth while scouting; expire unused rooms lazily.
            if (Game.time - Traveler._lastTopologyCleanup >= 100) {
                for (const name in Traveler._topologyCache) {
                    if (Game.time - Traveler._topologyCache[name].lastUsed > 100) delete Traveler._topologyCache[name];
                }
                for (const key in Traveler._routeCache) {
                    if (Game.time - Traveler._routeCache[key].tick >= ROUTE_CACHE_TTL) delete Traveler._routeCache[key];
                }
                for (const key in Traveler._searchMemo) {
                    if (Traveler._searchMemo[key].until <= Game.time) delete Traveler._searchMemo[key];
                }
                Traveler._lastTopologyCleanup = Game.time;
            }
            // Creeps parked on a work tile (miners, the tower supplier: atSpot/onPoint) never move
            // out of the way, so paths must not plan through them. Planning through the storage
            // miner's tile deadlocked a hauler queue at the storage.
            let matrix = entry.matrix;
            Traveler._bareMatrix[key] = matrix;
            const parked = Traveler.parkedCreeps(room);
            if (parked.length) {
                matrix = matrix.clone();
                for (const creep of parked) matrix.set(creep.pos.x, creep.pos.y, 0xff);
            }
            Traveler._structureMatrixCache[key] = matrix;
            return matrix;
        }
    /**
         * the portal tiles of a room (x * 50 + y): read in sight and remembered in
         * Memory.portalTiles, so rooms planned without vision avoid them too
         */
    static portalTiles(roomName) {
            if (Traveler._portalTick !== Game.time) {
                Traveler._portalTick = Game.time;
                Traveler._portalCache = Object.create(null);
            }
            if (Traveler._portalCache[roomName]) return Traveler._portalCache[roomName];
            const room = Game.rooms[roomName];
            const memory = Memory.portalTiles || (Memory.portalTiles = {});
            let tiles;
            if (room) {
                tiles = runtimeCache.find(room, FIND_STRUCTURES).filter(s => s.structureType === STRUCTURE_PORTAL).map(s => s.pos.x * 50 + s.pos.y);
                if (tiles.length) {
                    if ((memory[roomName] || []).join() !== tiles.join()) memory[roomName] = tiles;
                } else if (memory[roomName]) delete memory[roomName];
            } else tiles = memory[roomName] || [];
            return (Traveler._portalCache[roomName] = new Set(tiles));
        }
    /**
         * true when the path's step at index leads onto a portal that is not the destination
         */
    static portalAhead(creep, path, index, destination) {
            const direction = parseInt(path[index], 10);
            if (!direction) return false;
            const next = Traveler.positionAtDirection(creep.pos, direction);
            if (!next || (destination && Traveler.samePos(next, destination))) return false;
            return Traveler.portalTiles(next.roomName).has(next.x * 50 + next.y);
        }
    /**
         * true when the path from its step at index runs into something in the creep's room (a wall, a closed
         * rampart, the room's edge) before it leaves the room
         */
    static wallAhead(creep, path, index) {
            const room = Game.rooms[creep.pos.roomName];
            if (!room) return false;
            const matrix = Traveler.getStructureMatrix(room);
            let at = creep.pos;
            for (let i = index; i < path.length; i++) {
                const direction = parseInt(path[i], 10);
                if (!direction) return false;
                at = Traveler.positionAtDirection(at, direction);
                if (!at || matrix.get(at.x, at.y) === 0xff) return true;
                if (Traveler.isExit(at)) return false;
            }
            return false;
        }
    static parkedCreeps(room) {
            return runtimeCache.find(room, FIND_MY_CREEPS).filter(creep => creep.memory && (creep.memory.atSpot || creep.memory.onPoint) && Traveler.holdsTile(creep));
        }
    /**
         * a creep that works from a fixed, planned tile (miners, the tower supplier, mineral miners,
         * fighters on their posts): its tile is its own wherever it is
         */
    static fixedTile(creep) {
            const priority = (creep.memory && creep.memory.priority) || '';
            return PARKED_ROLES.has(priority) || FIGHTERS.has(priority);
        }
    /**
         * a parked creep (atSpot/onPoint) keeps its tile: always on a fixed tile; a worker that chose its
         * own tile only off the room's chokes (room.chokepoints), so it never walls a way through
         */
    static holdsTile(creep) {
            if (Traveler.fixedTile(creep)) return true;
            const room = creep.room;
            if (!room || !creep.pos) return true;
            return !require('room.chokepoints').isChoke(room, creep.pos.x, creep.pos.y);
        }
        /**
         * build a cost matrix based on creeps and structures in the room. Will be cached for one tick. Requires vision.
         * @param room
         * @returns {any}
         */
    static getCreepMatrix(room) {
            // Per-tick cache for creep+structure matrices
            if (Traveler._cacheTick !== Game.time) {
                Traveler._cacheTick = Game.time;
                Traveler._structureMatrixCache = {};
                Traveler._creepMatrixCache = {};
            }
            const key = room.name;
            if (Traveler._creepMatrixCache && Traveler._creepMatrixCache[key]) {
                return Traveler._creepMatrixCache[key];
            }
            const base = this.getStructureMatrix(room).clone();
            const withCreeps = Traveler.addCreepsToMatrix(room, base);
            Traveler._creepMatrixCache[key] = withCreeps;
            return withCreeps;
        }
        /**
         * add structures to matrix so that impassible structures can be avoided and roads given a lower cost
         * @param room
         * @param matrix
         * @param roadCost
         * @returns {CostMatrix}
         */
    static addStructuresToMatrix(room, matrix, roadCost) {
            let impassibleStructures = [];
            for (let structure of runtimeCache.findShared(room, FIND_STRUCTURES)) {
                if (structure instanceof StructureRampart) {
                    if (!structure.my && !structure.isPublic) {
                        impassibleStructures.push(structure);
                    }
                } else if (structure instanceof StructureRoad) {
                    matrix.set(structure.pos.x, structure.pos.y, roadCost);
                } else if (structure instanceof StructureContainer) {
                    matrix.set(structure.pos.x, structure.pos.y, 5);
                } else {
                    impassibleStructures.push(structure);
                }
            }
            for (let site of runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES)) {
                if (site.structureType === STRUCTURE_CONTAINER || site.structureType === STRUCTURE_ROAD || site.structureType === STRUCTURE_RAMPART) {
                    continue;
                }
                matrix.set(site.pos.x, site.pos.y, 0xff);
            }
            for (let structure of impassibleStructures) {
                matrix.set(structure.pos.x, structure.pos.y, 0xff);
            }
            return matrix;
        }
        /**
         * add creeps to matrix so that they will be avoided by other creeps
         * @param room
         * @param matrix
         * @returns {CostMatrix}
         */
    static addCreepsToMatrix(room, matrix) {
            runtimeCache.find(room, FIND_CREEPS).forEach((creep) => matrix.set(creep.pos.x, creep.pos.y, 0xff));
            return matrix;
        }
        /**
         * serialize a path, traveler style. Returns a string of directions.
         * @param startPos
         * @param path
         * @param color
         * @returns {string}
         */
    static serializePath(startPos, path, color = "orange") {
            let serializedPath = "";
            let lastPosition = startPos;
            const visualize = travelerVisualize();
            if (visualize) this.circle(startPos, color);
            for (let position of path) {
                if (position.roomName === lastPosition.roomName) {
                    if (visualize) {
                        new RoomVisual(position.roomName)
                            .line(position, lastPosition, {
                                color: color,
                                lineStyle: "dashed"
                            });
                    }
                    serializedPath += lastPosition.getDirectionTo(position);
                }
                lastPosition = position;
            }
            return serializedPath;
        }
        /**
         * returns a position at a direction relative to origin
         * @param origin
         * @param direction
         * @returns {RoomPosition}
         */
    static positionAtDirection(origin, direction) {
            let offsetX = [0, 0, 1, 1, 1, 0, -1, -1, -1];
            let offsetY = [0, -1, -1, 0, 1, 1, 1, 0, -1];
            let x = origin.x + offsetX[direction];
            let y = origin.y + offsetY[direction];
            if (x > 49 || x < 0 || y > 49 || y < 0) {
                return;
            }
            return new RoomPosition(x, y, origin.roomName);
        }
        /**
         * convert room avoidance memory from the old pattern to the one currently used
         * @param cleanup
         */
    static patchMemory(cleanup = false) {
        if (!Memory.empire) {
            return;
        }
        if (!Memory.empire.hostileRooms) {
            return;
        }
        let count = 0;
        for (let roomName in Memory.empire.hostileRooms) {
            if (Memory.empire.hostileRooms[roomName]) {
                if (!Memory.rooms[roomName]) {
                    Memory.rooms[roomName] = {};
                }
                Memory.rooms[roomName].avoid = 1;
                count++;
            }
            if (cleanup) {
                delete Memory.empire.hostileRooms[roomName];
            }
        }
        if (cleanup) {
            delete Memory.empire.hostileRooms;
        }
        console.log(`TRAVELER: room avoidance data patched for ${count} rooms`);
    }
    static deserializeState(travelData, destination) {
        let state = {};
        if (travelData.state) {
            state.lastCoord = {
                x: travelData.state[STATE_PREV_X],
                y: travelData.state[STATE_PREV_Y]
            };
            state.cpu = travelData.state[STATE_CPU];
            state.stuckCount = travelData.state[STATE_STUCK];
            state.destination = new RoomPosition(travelData.state[STATE_DEST_X], travelData.state[STATE_DEST_Y], travelData.state[STATE_DEST_ROOMNAME]);
        } else {
            state.cpu = 0;
            state.destination = destination;
        }
        return state;
    }
    static serializeState(creep, destination, state, travelData) {
        travelData.state = [creep.pos.x, creep.pos.y, state.stuckCount, state.cpu, destination.x, destination.y,
            destination.roomName
        ];
    }
    static isStuck(creep, state) {
        let stuck = false;
        if (state.lastCoord !== undefined) {
            if (this.sameCoord(creep.pos, state.lastCoord)) {
                // didn't move
                stuck = true;
            } else if (this.isExit(creep.pos) && this.isExit(state.lastCoord)) {
                // moved against exit
                stuck = true;
            }
        }
        return stuck;
    }
}
//Traveler.structureMatrixCache = {};
//Traveler.creepMatrixCache = {};
exports.Traveler = Traveler;
// Path/stuck visuals are off by default (they are drawn on every repath and every fatigued
// tick). Enable with Memory.settings.travelerVisuals = true; global.TRAVELER_VISUALIZE still overrides.
const { travelerVisualsEnabled } = require('runtime.config');
function travelerVisualize() {
    if (typeof global !== 'undefined' && typeof global.TRAVELER_VISUALIZE !== 'undefined') return !!global.TRAVELER_VISUALIZE;
    return travelerVisualsEnabled();
}
// this might be higher than you wish, setting it lower is a great way to diagnose creep behavior issues. When creeps
// need to repath to often or they aren't finding valid paths, it can sometimes point to problems elsewhere in your code
const REPORT_CPU_THRESHOLD = 1000;
const DEFAULT_MAXOPS = 20000;
const OPS_PER_ROOM = 2500;         // a route's search: this many ops a room on it (findTravelPath)
const MAX_ROUTE_OPS = 80000;
const EXIT_COST = 10;               // path cost of an exit tile (plain 2): see withExitCost
const DEFAULT_STUCK_VALUE = 5;
// Internal caches (reset each tick)
Traveler._topologyCache = Object.create(null);
Traveler._routeCache = Object.create(null);
const ROUTE_CACHE_TTL = 300;
Traveler._lastTopologyCleanup = 0;
Traveler._cacheTick = -1;
Traveler._movedTick = -1;
Traveler._pushed = Object.create(null);   // creep name -> tick it was swapped out of the way
Traveler._working = Object.create(null);  // creep name -> tick it last repaired from its tile (noteWork)
const PUSH_SETTLE = 3;
const SAY_TILE = /^(\d+);(\d+)$/;   // a stuck creep asking for a tile (travelTo): "x;y"
Traveler._askTick = -1;
Traveler._askers = Object.create(null);
Traveler._moved = Object.create(null);
// Creeps working from a fixed tile: never pushed out of the way.
const PARKED_ROLES = new Set(['supplier', 'supplierNearDeath', 'miner', 'minerNearDeath', 'mineralMiner',
    'mineralMinerNearDeath', 'farMiner', 'farMinerNearDeath']);
// travelTo: roles that work only inside their room; a trip to a target in their room never leaves it.
const ROOM_BOUND = new Set(['distributor', 'distributorNearDeath']);
const FIGHTERS = new Set(['defender', 'roomGuard', 'guardQuad', 'ranger', 'farGuard', 'PowerGuard', 'attackQuad', 'attackCamper', 'attackNodeGuard', 'nodeDefender']);   // pushBlocker: no danger check
// giveWay: workers that want the same work tiles; one gives way to another only when it stays in reach.
const WORK_PEERS = new Set(['builder', 'builderNearDeath', 'upgrader', 'upgraderNearDeath', 'repair', 'repairNearDeath', 'helper']);
const HAULERS = new Set(['mule', 'distributor', 'salvager']);
Traveler._structureMatrixCache = {};
Traveler._bareMatrix = {};          // the same without the parked creeps (passMatrix)
Traveler._edges = {};               // heap: room -> non-wall edge tiles (terrain never changes)
Traveler._exitTerrain = Object.create(null);   // heap: room -> edge-cost matrix of a room out of sight (terrain only)
Traveler._exitMemo = new WeakMap();            // base matrix -> its edge-cost copy (dies with the base matrix)
Traveler._searchMemo = Object.create(null);    // findTravelPath: which search reached a target last time
const SEARCH_MEMO_TTL = 500;        // a route that needed widening (or no route) stays so for a while
const SEARCH_FAIL_TTL = 100;        // every search came back incomplete: don't repeat the costly ones
const SEARCH_MEMO_TTL_CALLBACK = 20;   // searches with a roomCallback (danger zones move): shorter
Traveler._creepMatrixCache = {};
const STATE_PREV_X = 0;
const STATE_PREV_Y = 1;
const STATE_STUCK = 2;
const STATE_CPU = 3;
const STATE_DEST_X = 4;
const STATE_DEST_Y = 5;
const STATE_DEST_ROOMNAME = 6;
// assigns a function to Creep.prototype: creep.travelTo(destination)
Creep.prototype.travelTo = function(destination, options, doFlee) {
    return Traveler.travelTo(this, destination, options, doFlee);
    //return this.moveTo(destination, options);
};
// assigns a function to Creep.prototype: creep.travelTo(destination)
PowerCreep.prototype.travelTo = function(destination, options, doFlee) {
    return Traveler.travelTo(this, destination, options, doFlee);
    //return this.moveTo(destination, options);
};
