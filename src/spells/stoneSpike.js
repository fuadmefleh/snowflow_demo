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
const LIFE = 0.55;

/**
 * Satellite spikes around the main one, `[angle turns, outward metres, scale
 * of the main spike's depth/berm]` — a single stamp reads as a bump; a small
 * jagged cluster reads as an eruption.
 */
const SATELLITES = [
    [0.10, 0.85, 0.55],
    [0.32, 0.95, 0.42],
    [0.58, 0.80, 0.50],
    [0.81, 1.05, 0.38],
];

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
        ctx.rig.addTrauma(0.20);

        // One sharp stamp at the target, not accumulated over time — the
        // spike erupts on the frame it is cast, unlike Sweep's continuously-
        // ploughed channel. Depth/berm pushed to near the clamp's own ceiling
        // (`clampBrush` caps depth at -3/3, berm at 3) for the tallest single
        // eruption the terrain buffer can actually draw.
        ctx.deform.brush(
            this.x, this.z,
            1.3,
            -2.8,  // depth: strongly negative, the surface rises
            2.9,   // berm: a heavy raised, jagged mass
            0.75,  // compression: packed, rock-like rather than loose powder
            0,
            0, 1.0, 1.0
        );

        // A small ring of smaller satellite spikes around the main one — a
        // single stamp reads as a bump in the snow; a jagged cluster reads
        // as ground genuinely breaking open.
        for (const [turn, out, scale] of SATELLITES) {
            const a = turn * Math.PI * 2;
            const sx = this.x + Math.cos(a) * out;
            const sz = this.z + Math.sin(a) * out;
            ctx.deform.brush(
                sx, sz,
                0.7 * scale + 0.3,
                -2.8 * scale, 2.9 * scale, 0.7,
                0, a, 1.0, 1.0
            );
        }

        this._burst();
    }

    _burst() {
        const ctx = this.ctx;
        const sp = ctx.spray;
        if (!sp) return;
        for (let i = 0; i < 150; i++) {
            const a = Math.random() * Math.PI * 2;
            const out = 2.0 + Math.random() * 5.0;
            const cs = Math.cos(a), sn = Math.sin(a);
            const clod = Math.random() < 0.7 ? 1 : 0;
            sp.emit(
                this.x + cs * 0.3, this.y + 0.3, this.z + sn * 0.3,
                cs * out, 4.5 + Math.random() * 5.5, sn * out,
                clod ? 0.035 + Math.random() * 0.04 : 0.05 + Math.random() * 0.06,
                clod ? 0.8 + Math.random() * 0.6 : 0.5 + Math.random() * 0.5,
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
            this.x, this.y + 1.0, this.z,
            10.0, 0.65, 0.46, 0.26, 16.0 * env
        );
    }

    cancel() {
        this.active = false;
    }
}
