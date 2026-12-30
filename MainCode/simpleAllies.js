"use strict";
// simpleAllies: requests and replies between allies over public memory segment 90.
// From https://github.com/screepers/simpleAllies (src/js/simpleAllies.js), MIT License, Copyright (c) 2023 screepers.
// What we ask for and how we answer is system.allies.
//
// Each tick initRun reads one ally's segment (in turn; the read asked for this tick is there the next) into
// allySegmentData, and clears our own requests; the request* methods add them; endRun publishes them.
//
// Changed from upstream:
//   - allies, allySegmentID and maxSegmentsOpen are read as they stand in this file: upstream reads exports.allies, which
//     is undefined once module.exports is replaced at the end, and throws on the first tick.
//   - allySegmentData is cleared each tick, or the last ally's would pass for the next one's.
//   - An unreadable or missing segment is no error (most names on the list publish nothing).
//   - Only the kinds in PUBLISHED go out, whatever is asked: anybody can read the segment.
//   - The segment is written when it changes, and now and then to be sure, not every tick.

// Everyone on Memory.whiteList (runtime.memory; tests/allies.test.js keeps the two the same).
const allies = [
    'DomNomNom',
    'Kotarou',
    'ICED_COFFEE',
    'demawi',
    'o4kapuk',
    'ben2',
    'Jibol',
    'szumi',
    'Xist',
    'Xolym',
    'SirFrump',
    'ART999',
    'ThyReaper',
    'Aundine',
    'Fritee',
    'Jumpp',
    'mute',
    'shadow_bird',
    'TiffanyTrump',
    'iceburg',
    'Robalian',
    'Digital',
    'Zifnab',
    'Bezoka',
    '0xDEADFEED',
];
// This is the conventional segment used for team communication
const allySegmentID = 90;
// This isn't in the docs for some reason, so we need to add it
const maxSegmentsOpen = 10;
const PUBLISHED = ['resource', 'defense'];
const REWRITE = 100;

const EFunnelGoalType = {
    GCL: 0,
    RCL7: 1,
    RCL8: 2
};

class SimpleAllies {
    constructor() {
        this.myRequests = {};
        this.written = undefined;
    }

    /**
     * To call before any requests are made or responded to. Configures some required values and gets ally requests
     */
    initRun() {
        this.myRequests = { resource: [], defense: [], attack: [], player: [], work: [], funnel: [], room: [] };
        this.readAllySegment();
    }

    /**
     * Try to get segment data from our current ally. If successful, assign to the instance
     */
    readAllySegment() {
        this.allySegmentData = undefined;
        if (!allies.length) return;
        this.currentAlly = allies[Game.time % allies.length];
        // Make a request to read the data of the next ally in the list, for next tick
        RawMemory.setActiveForeignSegment(allies[(Game.time + 1) % allies.length], allySegmentID);
        const foreign = RawMemory.foreignSegment;
        // Maybe the code didn't run last tick, so we didn't set a new read segment
        if (!foreign || foreign.username !== this.currentAlly || !foreign.data) return;
        try {
            this.allySegmentData = JSON.parse(foreign.data);
        } catch (err) {
            this.allySegmentData = undefined;
        }
    }

    /**
     * To call after requests have been made, to publish them. True if the segment was written.
     */
    endRun() {
        const requests = {};
        for (const kind of PUBLISHED) requests[kind] = this.myRequests[kind] || [];
        const text = JSON.stringify({ requests });
        if (text === this.written && Game.time % REWRITE) return false;
        // Make sure we don't have too many segments open
        if (RawMemory.segments[allySegmentID] === undefined && Object.keys(RawMemory.segments).length >= maxSegmentsOpen) return false;
        RawMemory.segments[allySegmentID] = text;
        RawMemory.setPublicSegments([allySegmentID]);
        RawMemory.setDefaultPublicSegment(allySegmentID);
        this.written = text;
        return true;
    }

    // Request methods
    /**
     * Request resource
     * @param {Object} args - a request object
     * @param {number} args.priority - 0-1 where 1 is highest consideration
     * @param {string} args.roomName
     * @param {ResourceConstant} args.resourceType
     * @param {number} args.amount - How much they want of the resource. If the responder sends only a portion of what you ask for, that's fine
     * @param {boolean} [args.terminal] - If the bot has no terminal, allies should instead haul the resources to us
     */
    requestResource(args) { this.myRequests.resource.push(args); }

    /**
     * Request help in defending a room
     * @param {Object} args - a request object
     * @param {number} args.priority - 0-1 where 1 is highest consideration
     * @param {string} args.roomName
     */
    requestDefense(args) { this.myRequests.defense.push(args); }

    /**
     * Request an attack on a specific room
     * @param {Object} args - a request object
     * @param {number} args.priority - 0-1 where 1 is highest consideration
     * @param {string} args.roomName
     */
    requestAttack(args) { this.myRequests.attack.push(args); }

    /**
     * Influence allies aggresion score towards a player
     * @param {Object} args - a request object
     * @param {number} args.hate - 0-1 where 1 is highest consideration. How much you think your team should hate the player
     * @param {number} args.lastAttackedBy - The last time this player has attacked you
     */
    requestPlayer(args) { this.myRequests.player.push(args); }

    /**
     * Request help in building/fortifying a room
     * @param {Object} args - a request object
     * @param {string} args.roomName
     * @param {number} args.priority - 0-1 where 1 is highest consideration
     * @param {'build' | 'repair'} args.workType
     */
    requestWork(args) { this.myRequests.work.push(args); }

    /**
     * Request energy to a room for a purpose of making upgrading faster.
     * @param {Object} args - a request object
     * @param {number} args.maxAmount - Energy that needs to be put into the controller for achieving the goal
     * @param {number} args.goalType - EFunnelGoalType: what the energy will be spent on
     * @param {string} [args.roomName] - Room to which energy should be sent; any of the player's rooms if undefined
     */
    requestFunnel(args) { this.myRequests.funnel.push(args); }

    /**
     * Share how your bot is doing economically
     * @param {Object} args - { credits, sharableEnergy, [energyIncome], [mineralNodes] }
     */
    requestEcon(args) { this.myRequests.econ = args; }

    /**
     * Share scouting data about hostile owned rooms
     * @param {Object} args - { roomName, playerName, lastScout, rcl, energy, towers, avgRamprtHits, terminal }
     */
    requestRoom(args) { this.myRequests.room.push(args); }
}

module.exports = { allies, allySegmentID, maxSegmentsOpen, EFunnelGoalType, PUBLISHED, SimpleAllies, simpleAllies: new SimpleAllies() };
