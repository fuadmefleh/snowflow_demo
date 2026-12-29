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
const LIFE = 0.70;
/** Where the initial flash gives way to a longer, dimmer ember glow, as a fraction of `LIFE`. */
const FLASH_END = 0.22;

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
        ctx.rig.addTrauma(0.20);

        // One instant stamp under the caster's feet — compression maxed for
        // the scorched-and-packed read, no berm (nothing is thrown up out of
        // the ground here, only the caster's own spray is). Radius pushed out
        // to match `CINDER_HIT_RADIUS` in `hitDetection.js`, so the mark on
        // the ground actually covers the area the ability hits.
        ctx.deform.brush(
            this.x, this.z,
            2.0,
            0.30, 0.0, 0.97, 0,
            0, 1.0, 1.0
        );

        this._burst();
    }

    _burst() {
        const ctx = this.ctx;
        const sp = ctx.spray;
        if (!sp) return;
        // A flame licks upward as much as it flings outward, so the vertical
        // component gets real weight rather than being an afterthought on a
        // flat radial burst — that vertical bias is most of what separates
        // this from "an explosion of snow" and reads as fire instead.
        for (let i = 0; i < 170; i++) {
            const a = Math.random() * Math.PI * 2;
            const out = 2.5 + Math.random() * 6.0;
            const cs = Math.cos(a), sn = Math.sin(a);
            const y = ctx.terrain.heightAt(this.x, this.z);
            sp.emit(
                this.x + cs * 0.4, y + 0.2, this.z + sn * 0.4,
                cs * out, 4.5 + Math.random() * 6.5, sn * out,
                0.025 + Math.random() * 0.032, 0.45 + Math.random() * 0.5, 0, 0.85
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
        const life01 = this.t / LIFE;
        // Two-stage: a hard bright flash on the burst itself, then a longer,
        // dimmer ember glow — a single linear fade over 0.4 s (the original
        // duration) was gone almost before it registered.
        const env = life01 < FLASH_END
            ? 1.0
            : 1 - (life01 - FLASH_END) / (1 - FLASH_END);
        const peak = life01 < FLASH_END ? 22.0 : 13.0;
        this.ctx.lights.add(
            this.x, this.ctx.terrain.heightAt(this.x, this.z) + 0.9, this.z,
            11.0, 1.0, 0.40, 0.06, peak * env
        );
    }

    cancel() {
        this.active = false;
    }
}
