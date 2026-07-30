/**
 * Sage skill — Cinder Burst (Fire Sage).
 *
 * A ring of heat erupting from the caster: an instant, heavily-compressed
 * `brush()` mark (the closest the existing terrain channels get to a scorch —
 * there is no dedicated burn texture, so this leans on the same "packed and
 * dark" read compression already gives trodden snow), a burst of the shared
 * spray particles flung outward, and a strong orange point light — that
 * light is doing most of the work of reading as *fire* rather than as
 * another snow effect, since nothing here has its own material.
 */
const LIFE = 0.40;

export class CinderBurst {
    /** @param {import("./spellSystem.js").SpellContext} ctx */
    constructor(ctx) {
        this.ctx = ctx;
        /** Read by `combat/hitDetection.js` to pick the right check. */
        this.kind = "cinder";
        this.active = false;

        this.t = 0;
        this.x = 0;
        this.z = 0;
        /** Set true on trigger, cleared once `hitDetection.js` has applied the
         *  one-shot ring hit around the caster. */
        this.cinderPending = false;
    }

    /** @param {object} _params unused — self-targeted, same uniform `trigger` shape every skill gets. */
    trigger(_params) {
        const ctx = this.ctx;
        this.x = ctx.controller.position.x;
        this.z = ctx.controller.position.z;
        this.t = 0;
        this.cinderPending = true;
        this.active = true;

        // One instant stamp under the caster's feet — compression maxed for
        // the scorched-and-packed read, no berm (nothing is thrown up out of
        // the ground here, only the caster's own spray is).
        ctx.deform.brush(
            this.x, this.z,
            1.3,
            0.25, 0.0, 0.95, 0,
            0, 1.0, 1.0
        );

        this._burst();
    }

    _burst() {
        const ctx = this.ctx;
        const sp = ctx.spray;
        if (!sp) return;
        for (let i = 0; i < 90; i++) {
            const a = Math.random() * Math.PI * 2;
            const out = 2.0 + Math.random() * 4.5;
            const cs = Math.cos(a), sn = Math.sin(a);
            const y = ctx.terrain.heightAt(this.x, this.z);
            sp.emit(
                this.x + cs * 0.4, y + 0.2, this.z + sn * 0.4,
                cs * out, 2.5 + Math.random() * 3.5, sn * out,
                0.025 + Math.random() * 0.03, 0.35 + Math.random() * 0.4, 0, 0.9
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
        const env = 1 - this.t / LIFE;
        this.ctx.lights.add(
            this.x, this.ctx.terrain.heightAt(this.x, this.z) + 0.9, this.z,
            8.5, 1.0, 0.42, 0.08, 11.0 * env
        );
    }

    cancel() {
        this.active = false;
    }
}
