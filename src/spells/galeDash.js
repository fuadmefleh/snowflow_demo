/**
 * Sage skill — Gale Dash (Air Sage).
 *
 * An instant burst of wind: a forward velocity kick for the caster, and a
 * short-lived gust of the same airborne grains the surf plume and every
 * other spell's spray already use, flung along the dash direction. There is
 * no new strand and no new material here — nothing about this ability needs
 * a swept surface, so unlike the other three it never reaches for `water`.
 * The "wind" reads entirely through motion and a pale flash of light.
 */
import { clamp01 } from "./bending.js";

/** Seconds the gust VFX and its one hit-check window stay live. */
const LIFE = 0.45;
/** Forward velocity added to the caster, m/s — a hard kick, not a walk-off. */
const DASH_SPEED = 16.0;
const GUST_COUNT = 240;
/** When the trailing second wave of the gust fires, as a fraction of `LIFE`. */
const TRAIL_AT = 0.35;

export class GaleDash {
    /** @param {import("./spellSystem.js").SpellContext} ctx */
    constructor(ctx) {
        this.ctx = ctx;
        /** Read by `combat/hitDetection.js` to pick the right check. */
        this.kind = "dash";
        this.active = false;

        this.t = 0;
        this.x = 0;
        this.z = 0;
        this.dx = 0;
        this.dz = 1;
        /** Set true on trigger, cleared once `hitDetection.js` has applied the
         *  one-shot knockback in front of the caster. */
        this.dashPending = false;
        /** True once the trailing second gust wave has fired for this cast. */
        this._trailFired = false;
    }

    /** @param {{ax: number, az: number}} params flat aim direction */
    trigger(params) {
        const ctx = this.ctx;
        const fl = Math.hypot(params.ax, params.az) || 1;
        this.dx = params.ax / fl;
        this.dz = params.az / fl;
        this.x = ctx.controller.position.x;
        this.z = ctx.controller.position.z;
        this.t = 0;
        this.dashPending = true;
        this.active = true;
        this._trailFired = false;

        // The kick itself, applied once, here — not something `update` needs
        // to keep doing. For a remote replica this mutates a shadow
        // controller's velocity that gets overwritten by the next synced
        // snapshot anyway, so it is a harmless no-op there and a real dash
        // only for the local player's own controller.
        ctx.controller.velocity.x += this.dx * DASH_SPEED;
        ctx.controller.velocity.z += this.dz * DASH_SPEED;

        // On top of the generic key-6 trauma `SpellSystem.cast()` already
        // applies — a dash is the most kinetic of the four skills and reads
        // as weightless without a harder camera kick than the others get.
        ctx.rig.addTrauma(0.24);

        this._gust(1.0);
    }

    /** @param {number} scale intensity multiplier — the trailing wave is softer than the launch. */
    _gust(scale) {
        const ctx = this.ctx;
        const sp = ctx.spray;
        if (!sp) return;
        const perpX = -this.dz, perpZ = this.dx;
        const count = Math.round(GUST_COUNT * scale);

        for (let i = 0; i < count; i++) {
            const spread = (Math.random() - 0.5) * 2.6;
            const speed = (10 + Math.random() * 10) * scale;
            const x = this.x + this.dx * (0.4 + Math.random() * 1.8) + perpX * spread * 0.35;
            const z = this.z + this.dz * (0.4 + Math.random() * 1.8) + perpZ * spread * 0.35;
            const y = ctx.terrain.heightAt(x, z) + 0.3 + Math.random() * 1.8;
            sp.emit(
                x, y, z,
                this.dx * speed + perpX * spread, 1.0 + Math.random() * 2.2, this.dz * speed + perpZ * spread,
                0.03 + Math.random() * 0.035, 0.45 + Math.random() * 0.4, 0, 0.7
            );
        }
    }

    /** @param {number} dt */
    update(dt) {
        if (!this.active) return;
        this.t += dt;
        if (this.t >= LIFE) {
            this.active = false;
            return;
        }
        // A second, softer wave partway through — a single burst at t=0 reads
        // as one puff and is gone; this stretches the gust into something
        // that visibly keeps moving with the caster for the life of the dash.
        if (!this._trailFired && this.t >= LIFE * TRAIL_AT) {
            this._trailFired = true;
            this._gust(0.45);
        }
        const env = 1 - clamp01(this.t / LIFE);
        const ctx = this.ctx;
        ctx.lights.add(
            this.x + this.dx * 1.2, ctx.terrain.heightAt(this.x, this.z) + 1.1, this.z + this.dz * 1.2,
            10.0, 0.55, 0.82, 1.15, 12.0 * env
        );
    }

    cancel() {
        this.active = false;
    }
}
