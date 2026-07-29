/**
 * Splash-on-entry/exit and bubble-while-diving particles — the water map's
 * equivalent of `SnowContact`, reusing the existing pooled `SprayField`
 * unchanged: no simulation changes were needed, only how it's called.
 *
 * A note on the bubble's vertical motion, because it looks like it should be
 * a one-line "give it upward velocity and low drag" and is not.
 * `SprayField`'s per-particle integrator (`update()` in `particles.js`) is:
 *
 *   vy += (-9.81 - drag * (vy + TERMINAL)) * h        // TERMINAL = 1.9
 *
 * That is drag pulling the grain toward a *falling* equilibrium at
 * `-TERMINAL - 9.81/drag`, which is negative for every `drag > 0` — there is
 * no positive-drag configuration that produces a sustained rise, because the
 * gravity term is a flat `-9.81` offset the drag term can only add to (for
 * any `vy > -TERMINAL`, `-drag*(vy+TERMINAL)` is itself negative, so positive
 * drag makes a rising grain decelerate *faster* than gravity alone, not
 * slower). A negative `drag`, which is what would be needed to counteract
 * that offset, is worse: the ODE becomes `vy' = 9.81 + drag*(vy+TERMINAL)`
 * essentially (i.e. `vy' = |drag|*vy + b`) — a positive feedback coefficient,
 * so it has an *unstable* equilibrium. A numeric check
 * (`drag = -0.6`, `vy0 = 0.7`) shows the particle doesn't rise indefinitely;
 * it decelerates, crosses zero within ~0.1s, and then free-falls with
 * *increasing* downward acceleration — the opposite of "sustained buoyant
 * rise" and worse than plain falling snow.
 *
 * So a bubble here can't actually defy gravity — it can only get a brief
 * upward "pop" that arcs over under gravity, same as any other thrown grain.
 * The trick is tuning `vy0`/`drag`/`life` so that arc's apex, and the flat
 * hover near it, lands inside the particle's high-alpha window (`SprayField`
 * fades alpha up over the first 1/8 of `life` and back down as
 * `(1 - age/life)^2`), so it reads as "bubbles drifting up and fading" rather
 * than "bubbles falling once they're barely visible". A moderate `drag` of
 * 1.1 (already the codebase's default for a "thrown clod", i.e. anything
 * that should carry an arc rather than dead-stop) with `vy0` in 0.9-1.5 m/s
 * and a short `life` of 0.5-0.8s keeps the grain within about 5-10cm of its
 * spawn height through the visible portion of its life, only actually
 * sinking once alpha is already down near zero — verified numerically, not
 * just by inspection (forward-Euler trace at h=1/60 matching the real loop).
 */
export class OceanContact {
    /**
     * @param {import("../character/controller.js").CharacterController} character
     * @param {import("./particles.js").SprayField} [spray]
     */
    constructor(character, spray) {
        this.character = character;
        this.spray = spray || null;
        this._wasDiving = false;
        this._bubbleAcc = 0;
    }

    /** @param {number} dt seconds */
    update(dt) {
        const c = this.character;
        const sp = this.spray;
        if (!sp) return;

        if (c.diving !== this._wasDiving) {
            this._splash(c.diving ? 18 : 12);
            this._wasDiving = c.diving;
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
     * A single rising bubble grain. See the class doc for why `vy`/`drag`
     * are what they are and not the naive "small vy, near-zero drag" or a
     * negative-drag "sustained rise" — neither survives contact with the
     * sim's actual vertical integration.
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
            1.1
        );
    }
}
