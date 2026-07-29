/**
 * Splash-on-entry/exit and bubble-while-diving particles — the water map's
 * equivalent of `SnowContact`, reusing the existing pooled `SprayField`
 * for both effects.
 *
 * A note on the bubble's vertical motion, because it looks like it should be
 * a one-line "give it upward velocity and low drag" and is not quite.
 * `SprayField`'s default per-particle integrator (`update()` in
 * `particles.js`) is:
 *
 *   vy += (-9.81 - drag * (vy + TERMINAL)) * h        // TERMINAL = 1.9
 *
 * That is drag pulling the grain toward a *falling* equilibrium at
 * `-TERMINAL - 9.81/drag`, which is negative for every `drag > 0` — there is
 * no positive-drag configuration of that ODE that produces a sustained rise,
 * because the gravity term is a flat `-9.81` offset the drag term can only
 * add to (for any `vy > -TERMINAL`, `-drag*(vy+TERMINAL)` is itself negative,
 * so positive drag makes a rising grain decelerate *faster* than gravity
 * alone, not slower). A negative `drag`, which is what would be needed to
 * counteract that offset, is worse: the ODE becomes
 * `vy' = 9.81 + drag*(vy+TERMINAL)` essentially (i.e. `vy' = |drag|*vy + b`)
 * — a positive feedback coefficient, so it has an *unstable* equilibrium. A
 * numeric check (`drag = -0.6`, `vy0 = 0.7`) confirms the particle doesn't
 * rise indefinitely; it decelerates, crosses zero within ~0.1s, and then
 * free-falls with *increasing* downward acceleration.
 *
 * So a bubble can't be given genuine buoyancy through the default fall ODE
 * at any drag setting — it needs a different integration branch, not just
 * different tuning constants. `SprayField` grains carry a `noSettle` flag
 * (see `emit()`/`update()` in `particles.js`) for exactly this: a `noSettle`
 * grain skips the default `vy' = ...` fall entirely and instead eases toward
 * a small steady rise speed (`BUBBLE_RISE_SPEED`, currently 0.75 m/s) each
 * tick, so it actually ascends for its whole life rather than arcing over.
 * `noSettle` also skips the settle-on-ground clamp (which would otherwise
 * treat the bubble reaching the wave surface *from below* as "landed" and
 * teleport/freeze it there — the bug this flag was added to fix) and instead
 * ends the grain's life the moment it reaches the surface, since a bubble
 * arriving there has nothing left to do. `_bubble()` below passes `noSettle`
 * on every emit; `_splash()`'s droplets do not, and correctly fall under
 * gravity like any other thrown grain.
 */

/**
 * Depth (metres below the local wave surface) at which `OceanContact`
 * considers a dive to have started/ended, for its own splash-burst
 * hysteresis. Straddles `character.diving`'s bare 0.3 threshold with a
 * deadband so wave bobbing near that line doesn't retrigger a splash.
 *
 * The gap is wide on purpose, not a token deadband. `oceanField.js`'s wave
 * surface sums four sine components (`0.9 * [1, 0.55, 0.3, 0.15]`, up to
 * `MAX_WAVE_AMPLITUDE` = 1.8m of possible constructive overlap), and the
 * character's own buoyancy response (see `_swimStep` in `controller.js`)
 * lags well behind the fast components, so an idly floating character's
 * depth-below-surface tracks close to the raw wave height itself — a
 * forward simulation of an idle float against the real wave formula shows
 * that depth alone commonly swings +/-1.5 to 1.8m with no input at all.
 * A deadband of a few tenths of a metre (i.e. barely past the raw 0.3)
 * gets crossed just as often as the raw threshold did — verified
 * numerically, it barely moves the spurious-burst count. Only a deadband
 * comfortably past the swell's typical range actually suppresses it, hence
 * these wider numbers; a genuine player-driven dive still clears
 * `DIVE_ENTER_DEPTH` in well under a second (swim acceleration reaches it
 * in ~0.6s), so this costs a brief, acceptable delay on the entry splash in
 * exchange for not firing on ambient bobbing.
 */
const DIVE_ENTER_DEPTH = 1.6;
const DIVE_EXIT_DEPTH = -0.3;
/** Minimum gap between splash bursts, as a second line of defence against
 *  rapid re-triggering — belt and suspenders alongside the deadband above. */
const SPLASH_RETRIGGER_SECONDS = 1.0;

export class OceanContact {
    /**
     * @param {import("../character/controller.js").CharacterController} character
     * @param {import("./particles.js").SprayField} [spray]
     */
    constructor(character, spray) {
        this.character = character;
        this.spray = spray || null;
        /**
         * Our own hysteretic dive/surface state, deliberately separate from
         * `character.diving`. `diving` is a bare threshold (`groundY - 0.3`)
         * with no deadband, and other systems (breath depletion, camera
         * tint, wake gating) correctly want that raw, instantly-responsive
         * signal. A splash burst does not: idle wave bobbing alone crosses
         * a bare threshold repeatedly, which without a deadband here fires
         * a dozen-odd spurious splash bursts over a couple of minutes of
         * doing nothing. So `_wasDiving` tracks *our* enter/leave state,
         * flipped only at the wider `DIVE_ENTER_DEPTH`/`DIVE_EXIT_DEPTH`
         * depths above, not at every `character.diving` transition.
         */
        this._wasDiving = false;
        this._bubbleAcc = 0;
        /** Seconds since the last splash burst; gates `SPLASH_RETRIGGER_SECONDS`. */
        this._sinceSplash = SPLASH_RETRIGGER_SECONDS;
    }

    /** @param {number} dt seconds */
    update(dt) {
        const c = this.character;
        const sp = this.spray;
        if (!sp) return;

        this._sinceSplash += dt;

        // Depth below the local wave surface; positive when submerged. Same
        // quantity `character.diving` thresholds at 0.3, but with a deadband
        // around it so wave bobbing near the boundary can't retrigger us.
        const depth = c.groundY - c.position.y;
        const canFire = this._sinceSplash >= SPLASH_RETRIGGER_SECONDS;
        if (!this._wasDiving && depth > DIVE_ENTER_DEPTH && canFire) {
            this._splash(18);
            this._wasDiving = true;
            this._sinceSplash = 0;
        } else if (this._wasDiving && depth < DIVE_EXIT_DEPTH && canFire) {
            this._splash(12);
            this._wasDiving = false;
            this._sinceSplash = 0;
        }

        if (c.diving) {
            this._bubbleAcc += dt;
            const interval = 0.09;
            while (this._bubbleAcc > interval) {
                this._bubbleAcc -= interval;
                this._bubble();
            }
        }
    }

    /**
     * A burst of droplets at the water surface, fired on both the dive-in and
     * surface-out transitions. Thrown outward and up like any other kicked
     * grain — this half needs no special handling, since droplets falling
     * back under gravity is exactly the correct behaviour.
     */
    _splash(count) {
        const c = this.character;
        for (let i = 0; i < count; i++) {
            const a = Math.random() * Math.PI * 2;
            const r = Math.random() * 0.5;
            this.spray.emit(
                c.position.x + Math.cos(a) * r,
                c.groundY + 0.05,
                c.position.z + Math.sin(a) * r,
                Math.cos(a) * (0.8 + Math.random() * 1.6),
                1.4 + Math.random() * 2.2,
                Math.sin(a) * (0.8 + Math.random() * 1.6),
                0.02 + Math.random() * 0.03,
                0.5 + Math.random() * 0.5,
                1,
                2.6
            );
        }
    }

    /**
     * A single rising bubble grain. Spawned with `noSettle` set, so it uses
     * `SprayField`'s buoyant rise branch instead of the default fall — see
     * the class doc above for why that's needed at all.
     */
    _bubble() {
        const c = this.character;
        this.spray.emit(
            c.position.x + (Math.random() - 0.5) * 0.3,
            c.position.y + 0.1,
            c.position.z + (Math.random() - 0.5) * 0.3,
            (Math.random() - 0.5) * 0.15,
            0.9 + Math.random() * 0.6,
            (Math.random() - 0.5) * 0.15,
            0.01 + Math.random() * 0.015,
            0.5 + Math.random() * 0.3,
            0,
            1.1,
            1 // noSettle: rise and pop at the surface, don't settle on it
        );
    }
}
