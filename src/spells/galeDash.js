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
const LIFE = 0.30;
/** Forward velocity added to the caster, m/s — a hard kick, not a walk-off. */
const DASH_SPEED = 11.0;
const GUST_COUNT = 90;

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

        // The kick itself, applied once, here — not something `update` needs
        // to keep doing. For a remote replica this mutates a shadow
        // controller's velocity that gets overwritten by the next synced
        // snapshot anyway, so it is a harmless no-op there and a real dash
        // only for the local player's own controller.
        ctx.controller.velocity.x += this.dx * DASH_SPEED;
        ctx.controller.velocity.z += this.dz * DASH_SPEED;

        this._gust();
    }

    _gust() {
        const ctx = this.ctx;
        const sp = ctx.spray;
        if (!sp) return;
        const perpX = -this.dz, perpZ = this.dx;

        for (let i = 0; i < GUST_COUNT; i++) {
            const spread = (Math.random() - 0.5) * 2.2;
            const speed = 6 + Math.random() * 7;
            const x = this.x + this.dx * (0.4 + Math.random() * 1.2) + perpX * spread * 0.3;
            const z = this.z + this.dz * (0.4 + Math.random() * 1.2) + perpZ * spread * 0.3;
            const y = ctx.terrain.heightAt(x, z) + 0.3 + Math.random() * 1.4;
            sp.emit(
                x, y, z,
                this.dx * speed + perpX * spread, 0.8 + Math.random() * 1.6, this.dz * speed + perpZ * spread,
                0.03 + Math.random() * 0.03, 0.4 + Math.random() * 0.35, 0, 0.7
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
        const env = 1 - clamp01(this.t / LIFE);
        const ctx = this.ctx;
        ctx.lights.add(
            this.x + this.dx * 1.2, ctx.terrain.heightAt(this.x, this.z) + 1.1, this.z + this.dz * 1.2,
            7.0, 0.75, 0.85, 0.95, 6.0 * env
        );
    }

    cancel() {
        this.active = false;
    }
}
