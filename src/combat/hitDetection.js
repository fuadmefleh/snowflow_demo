/**
 * Turns the local player's own active spells into weapons.
 *
 * Runs once per frame, only against the fields the five spell classes
 * already expose for their own VFX (`sweep.ox/oz/dx/dz/reach`, `bloom.x/y/z`,
 * `ribbon.tipX/Y/Z`, `crystallize.x/y/z`, `vortex.x/z`) — no new geometry or
 * collision system, just a radius check against data that already exists.
 *
 * Deliberately never runs against a `RemotePlayer`'s replayed spell copies
 * (see `net/remotePlayers.js`) — those are pure VFX, and if they also ran
 * hit detection, a receiving peer's own replica of a caster's spell would
 * independently decide it hit someone, duplicating every hit.
 *
 * A hit is only ever *detected* here and handed to `sendHit`; it is never
 * applied locally. `RemotePlayerManager.players` never contains the local
 * player, so self-hits are excluded structurally rather than by a check.
 */

import { S } from "../core/settings.js";

const SWEEP_HIT_RADIUS = 3.0;

const BLOOM_HIT_RADIUS = 2.0;
/** Matches `bloom.js`'s own burst timing — the crater/throw fire at this `t`. */
const BLOOM_BURST_T = 0.10;

const CRYSTALLIZE_HIT_RADIUS = 2.3;

const RIBBON_HIT_RADIUS = 1.0;
const VORTEX_HIT_RADIUS = 3.1;

/** Seconds between continuous-damage `MSG.HIT` sends per target, so a body
 *  standing in a Ribbon/Vortex effect doesn't flood the reliable channel
 *  with one message a frame — the same "owed" accumulator pattern the
 *  spells themselves use for spray and scoring. */
const CONTINUOUS_TICK = 0.15;

export class HitDetection {
    /**
     * @param {import("../spells/spellSystem.js").SpellSystem} spells
     * @param {import("../net/remotePlayers.js").RemotePlayerManager} remotePlayers
     * @param {(targetId: string, key: number, damage: number, knock: {x:number,z:number}|null, freeze: number) => void} sendHit
     */
    constructor(spells, remotePlayers, sendHit) {
        this.spells = spells;
        this.remotePlayers = remotePlayers;
        this.sendHit = sendHit;

        /** @type {Set<string>} peers already hit by the current Sweep cast. */
        this._sweepHit = new Set();
        /** @type {Set<string>} peers already hit by the current Bloom cast. */
        this._bloomHit = new Set();
        /** @type {Set<string>} peers already hit by the current Crystallise cast. */
        this._crystallizeHit = new Set();
        /** True once the current Ribbon throw's one knockback burst has fired. */
        this._ribbonKnockDone = false;
        /** @type {Map<string, number>} seconds owed toward each peer's next Ribbon damage tick. */
        this._ribbonTick = new Map();
        /** @type {Map<string, number>} seconds owed toward each peer's next Vortex damage tick. */
        this._vortexTick = new Map();

        this._prevActive = { sweep: false, bloom: false, ribbon: false, crystallize: false, vortex: false };
    }

    /** @param {number} dt */
    update(dt) {
        const { sweep, bloom, ribbon, crystallize, vortex } = this.spells;
        const prev = this._prevActive;

        // Rising edges: a fresh cast starts, so per-cast bookkeeping resets.
        if (sweep.active && !prev.sweep) this._sweepHit.clear();
        if (bloom.active && !prev.bloom) this._bloomHit.clear();
        if (crystallize.active && !prev.crystallize) this._crystallizeHit.clear();
        if (ribbon.active && !prev.ribbon) {
            this._ribbonKnockDone = false;
            this._ribbonTick.clear();
        }
        if (vortex.active && !prev.vortex) this._vortexTick.clear();

        if (sweep.active) this._checkSweep(sweep);
        if (bloom.active) this._checkBloom(bloom);
        if (ribbon.active) this._checkRibbon(ribbon, dt);
        if (crystallize.active) this._checkCrystallize(crystallize);
        if (vortex.active) this._checkVortex(vortex, dt);
        // Falling edge: the vortex just ended — the fling happens exactly here.
        if (prev.vortex && !vortex.active) this._flingVortex(vortex);

        prev.sweep = sweep.active;
        prev.bloom = bloom.active;
        prev.ribbon = ribbon.active;
        prev.crystallize = crystallize.active;
        prev.vortex = vortex.active;
    }

    _players() {
        return this.remotePlayers.players;
    }

    /** Sweep — one knockback hit per target, along the wave's travel direction. */
    _checkSweep(sweep) {
        const len = Math.hypot(sweep.dx, sweep.dz) || 1;
        const x = sweep.ox + sweep.dx * sweep.reach;
        const z = sweep.oz + sweep.dz * sweep.reach;

        for (const [peerId, rp] of this._players()) {
            if (this._sweepHit.has(peerId)) continue;
            const p = rp.controller.position;
            const dx = p.x - x, dz = p.z - z;
            if (dx * dx + dz * dz > SWEEP_HIT_RADIUS * SWEEP_HIT_RADIUS) continue;

            this._sweepHit.add(peerId);
            this.sendHit(peerId, 1, S.combatSweepDamage, {
                x: (sweep.dx / len) * S.combatSweepKnockback,
                z: (sweep.dz / len) * S.combatSweepKnockback,
            }, 0);
        }
    }

    /** Bloom — one high-damage hit per target, launched outward from the crater. */
    _checkBloom(bloom) {
        if (bloom.t < BLOOM_BURST_T) return;

        for (const [peerId, rp] of this._players()) {
            if (this._bloomHit.has(peerId)) continue;
            const p = rp.controller.position;
            const dx = p.x - bloom.x, dz = p.z - bloom.z;
            const distSq = dx * dx + dz * dz;
            if (distSq > BLOOM_HIT_RADIUS * BLOOM_HIT_RADIUS) continue;

            this._bloomHit.add(peerId);
            const d = Math.sqrt(distSq) || 1;
            this.sendHit(peerId, 3, S.combatBloomDamage, {
                x: (dx / d) * S.combatBloomKnockback,
                z: (dz / d) * S.combatBloomKnockback,
            }, 0);
        }
    }

    /** Crystallise — one hit per target that freezes instead of knocking back. */
    _checkCrystallize(crystallize) {
        for (const [peerId, rp] of this._players()) {
            if (this._crystallizeHit.has(peerId)) continue;
            const p = rp.controller.position;
            const dx = p.x - crystallize.x, dz = p.z - crystallize.z;
            if (dx * dx + dz * dz > CRYSTALLIZE_HIT_RADIUS * CRYSTALLIZE_HIT_RADIUS) continue;

            this._crystallizeHit.add(peerId);
            this.sendHit(peerId, 4, S.combatCrystallizeDamage, null, S.combatFreezeDuration);
        }
    }

    /** Ribbon — continuous low damage from the live tip, plus one knockback burst on release. */
    _checkRibbon(ribbon, dt) {
        for (const [peerId, rp] of this._players()) {
            const p = rp.controller.position;
            const dx = p.x - ribbon.tipX, dy = p.y - ribbon.tipY, dz = p.z - ribbon.tipZ;
            if (dx * dx + dy * dy + dz * dz > RIBBON_HIT_RADIUS * RIBBON_HIT_RADIUS) continue;

            const owed = (this._ribbonTick.get(peerId) || 0) + dt;
            if (owed >= CONTINUOUS_TICK) {
                this._ribbonTick.set(peerId, owed - CONTINUOUS_TICK);
                this.sendHit(peerId, 2, S.combatRibbonDamagePerSec * CONTINUOUS_TICK, null, 0);
            } else {
                this._ribbonTick.set(peerId, owed);
            }
        }

        if (ribbon.thrown && !this._ribbonKnockDone) {
            this._ribbonKnockDone = true;
            for (const [peerId, rp] of this._players()) {
                const p = rp.controller.position;
                const dx = p.x - ribbon.tipX, dz = p.z - ribbon.tipZ;
                if (dx * dx + dz * dz > RIBBON_HIT_RADIUS * RIBBON_HIT_RADIUS) continue;
                const d = Math.hypot(dx, dz) || 1;
                this.sendHit(peerId, 2, 0, {
                    x: (dx / d) * S.combatRibbonKnockback,
                    z: (dz / d) * S.combatRibbonKnockback,
                }, 0);
            }
        }
    }

    /** Vortex — continuous damage from anyone caught in the column. */
    _checkVortex(vortex, dt) {
        for (const [peerId, rp] of this._players()) {
            const p = rp.controller.position;
            const dx = p.x - vortex.x, dz = p.z - vortex.z;
            if (dx * dx + dz * dz > VORTEX_HIT_RADIUS * VORTEX_HIT_RADIUS) continue;

            const owed = (this._vortexTick.get(peerId) || 0) + dt;
            if (owed >= CONTINUOUS_TICK) {
                this._vortexTick.set(peerId, owed - CONTINUOUS_TICK);
                this.sendHit(peerId, 5, S.combatVortexDamagePerSec * CONTINUOUS_TICK, null, 0);
            } else {
                this._vortexTick.set(peerId, owed);
            }
        }
    }

    /** Vortex's end-of-life fling — everyone still caught in the column when it dies. */
    _flingVortex(vortex) {
        for (const [peerId, rp] of this._players()) {
            const p = rp.controller.position;
            const dx = p.x - vortex.x, dz = p.z - vortex.z;
            const distSq = dx * dx + dz * dz;
            if (distSq > VORTEX_HIT_RADIUS * VORTEX_HIT_RADIUS) continue;

            const d = Math.sqrt(distSq) || 1;
            this.sendHit(peerId, 5, 0, {
                x: (dx / d) * S.combatVortexFlingKnockback,
                z: (dz / d) * S.combatVortexFlingKnockback,
            }, 0);
        }
    }
}
