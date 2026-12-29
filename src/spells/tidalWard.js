/**
 * Sage skill — Tidal Ward (Water Sage).
 *
 * A ring of water rises out of the ground around the caster and washes
 * outward in every direction at once. It is Sweep's crescent closed into a
 * full circle instead of an arc — the same swept-sheet profile, the same
 * `water` strand machinery, just a spine that loops back on itself rather
 * than one that opens up as it travels. Anyone the ring passes is shoved
 * clear; the caster draws a little strength back from it as it goes out.
 */
import { PROFILE_SHEET } from "./waterBody.js";
import { clamp01, smooth01 } from "./bending.js";

/** Spine samples around the ring — more than Sweep's arc gets, since a full
 *  turn covers 2*PI at the same sample density and needs it to stay smooth. */
const COLS = 56;
/** Seconds from cast to fully faded. */
const LIFE = 1.1;
/** How far the ring travels before the wave has fully dissipated, metres. */
const RING_MAX = 5.0;
/** Peak wave height at the ring, metres — comparable to Sweep's 2.15 m crest;
 *  this is a wall washing outward in every direction, not a shallow ripple. */
const PEAK = 1.8;

export class TidalWard {
    /** @param {import("./spellSystem.js").SpellContext} ctx */
    constructor(ctx) {
        this.ctx = ctx;
        /** Read by `combat/hitDetection.js` to pick the right check. */
        this.kind = "ward";
        this.active = false;
        this.strand = -1;

        this.t = 0;
        this.x = 0;
        this.z = 0;
        /** Current radius of the outgoing wave, metres. */
        this.ring = 0;
        /** Set true on trigger, cleared once `hitDetection.js` has applied the
         *  self-heal — the same one-shot-consumption shape `dashPending` and
         *  the others use, so the heal happens exactly once per cast. */
        this.healPending = false;
    }

    /** @param {object} _params unused — self-targeted, same uniform `trigger` shape every skill gets. */
    trigger(_params) {
        const ctx = this.ctx;
        if (this.strand < 0) this.strand = ctx.water.acquire();
        if (this.strand < 0) return;

        this.x = ctx.controller.position.x;
        this.z = ctx.controller.position.z;
        this.t = 0;
        this.ring = 0.4;
        this.healPending = true;
        this.active = true;
        ctx.rig.addTrauma(0.16);
    }

    /** @param {number} dt */
    update(dt) {
        if (!this.active) return;
        const ctx = this.ctx;
        const water = ctx.water;
        const s = this.strand;
        if (s < 0) {
            this.active = false;
            return;
        }

        this.t += dt;
        const life01 = this.t / LIFE;
        if (life01 >= 1) {
            this._end();
            return;
        }

        this.ring = Math.min(RING_MAX, this.ring + dt * (RING_MAX / (LIFE * 0.7)));

        const rise = smooth01(this.t / 0.18);
        const fall = 1 - clamp01((life01 - 0.45) / 0.55);
        const env = rise * fall;
        const height = PEAK * env;

        const terrain = ctx.terrain;
        for (let c = 0; c < COLS; c++) {
            // Full turn rather than an arc — column 0 and column COLS-1 land on
            // the same angle, which closes the loop without a seam to hide.
            const u = c / (COLS - 1);
            const a = u * Math.PI * 2;
            const cs = Math.cos(a), sn = Math.sin(a);
            const x = this.x + cs * this.ring;
            const z = this.z + sn * this.ring;
            const y = terrain.heightAt(x, z) + 0.02;

            water.column(
                s, c, x, y, z, height,
                cs, 0, sn, 0.62,
                this.ring, life01, 0.58, 1
            );
        }
        // Brighter and more opaque than the base spells' 0.4-0.6 range — this
        // has to read clearly at a glance as a defensive pulse, not blend
        // into the snow the way a subtler wash would.
        water.setParams(s, PROFILE_SHEET, 0.72, clamp01(env * 1.4), COLS);

        ctx.lights.add(
            this.x, terrain.heightAt(this.x, this.z) + 0.8, this.z,
            11.0, 0.35, 0.85, 1.15, 18.0 * env
        );
    }

    _end() {
        this.active = false;
        if (this.strand >= 0) {
            this.ctx.water.release(this.strand);
            this.strand = -1;
        }
    }

    cancel() {
        this._end();
    }
}
