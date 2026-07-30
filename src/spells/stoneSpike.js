/**
 * Sage skill — Stone Spike (Earth Sage).
 *
 * A ground-targeted eruption: the terrain itself is the spike. Rather than
 * building new geometry, this writes one sharp, instantaneous `brush()` call
 * — strongly negative depth (surface rises rather than sinks, the same sign
 * Vortex's fading phase uses to put lifted snow back) plus a heavy raised
 * berm, so the deformation buffer's existing displacement pass draws the
 * spike as real geometry the same way every footprint and trench already is.
 * Anyone standing at the target point is caught in the throw.
 */

/** Seconds the VFX (light, spray) stay live after the instant brush/hit. */
const LIFE = 0.35;

export class StoneSpike {
    /** @param {import("./spellSystem.js").SpellContext} ctx */
    constructor(ctx) {
        this.ctx = ctx;
        /** Read by `combat/hitDetection.js` to pick the right check. */
        this.kind = "spike";
        this.active = false;

        this.t = 0;
        this.x = 0;
        this.y = 0;
        this.z = 0;
        /** Set true on trigger, cleared once `hitDetection.js` has applied the
         *  one-shot hit at the target point. */
        this.spikePending = false;
    }

    /**
     * @param {{tx: number, ty: number, tz: number}} params the ground target
     *   point — already resolved by `SpellSystem.cast()`'s own `aimPoint()`
     *   call, the same one Bloom/Crystallise use, so this never re-raycasts.
     */
    trigger(params) {
        const ctx = this.ctx;
        this.x = params.tx;
        this.y = params.ty;
        this.z = params.tz;
        this.t = 0;
        this.spikePending = true;
        this.active = true;

        // One sharp stamp, not accumulated over time — the spike erupts on
        // the frame it is cast, unlike Sweep's continuously-ploughed channel.
        ctx.deform.brush(
            this.x, this.z,
            1.05,
            -2.2,  // depth: strongly negative, the surface rises
            2.4,   // berm: a heavy raised, jagged mass
            0.7,   // compression: packed, rock-like rather than loose powder
            0,
            0, 1.0, 1.0
        );

        this._burst();
    }

    _burst() {
        const ctx = this.ctx;
        const sp = ctx.spray;
        if (!sp) return;
        for (let i = 0; i < 70; i++) {
            const a = Math.random() * Math.PI * 2;
            const out = 1.5 + Math.random() * 3.5;
            const cs = Math.cos(a), sn = Math.sin(a);
            const clod = Math.random() < 0.55 ? 1 : 0;
            sp.emit(
                this.x + cs * 0.3, this.y + 0.3, this.z + sn * 0.3,
                cs * out, 3.0 + Math.random() * 4.0, sn * out,
                clod ? 0.03 + Math.random() * 0.035 : 0.05 + Math.random() * 0.06,
                clod ? 0.7 + Math.random() * 0.5 : 0.5 + Math.random() * 0.5,
                clod, 1.2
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
            this.x, this.y + 0.8, this.z,
            8.0, 0.62, 0.48, 0.30, 9.0 * env
        );
    }

    cancel() {
        this.active = false;
    }
}
