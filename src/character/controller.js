/**
 * Character locomotion + snow-surf physics.
 *
 * This owns motion only — the visual rig, cloth and fur read the state this
 * produces. Two modes share one integrator:
 *
 *  - WALK: camera-relative desired velocity, eased facing, distance-driven gait
 *    phase so footfalls land where the feet actually are (no sliding).
 *  - SURF: momentum-carrying. Thrust along facing, steering from mouse yaw,
 *    strong lateral grip that bleeds into a drift as you push the carve, and
 *    slope-driven acceleration so dropping down a dune face feels like a gain.
 *
 * A third variant, wading, only changes the accel/decel/top-speed constants
 * `_walkStep` reads — the water map is a shallow shoal, not open ocean, so
 * the character's feet always track the (shallow) wave height exactly the
 * way they track dry ground, just slowed by drag. There is no separate
 * vertical mode: nothing here ever goes underwater.
 *
 * Blending between them is eased in both directions; there is no snap.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scalar } from "@babylonjs/core/Maths/math.scalar";
import { input } from "../core/input.js";
import { expDamp } from "../core/camera.js";
import { S } from "../core/settings.js";
import { SAGE_CLASSES, canSurfTheme } from "./classes.js";

const _wish = new Vector3();
const _fwd = new Vector3();
const _right = new Vector3();
const _tmp = new Vector3();
const _n = new Vector3();

const WALK_SPEED = 2.5;
const RUN_SPEED = 5.4;
const WALK_ACCEL = 26;
const WALK_DECEL = 30;

const SURF_MAX = 19.5;
const SURF_THRUST = 11.0;
const SURF_DRAG = 0.42;
const SURF_TURN = 2.35; // rad/s at full steer
const SURF_GRIP = 7.5;

/** Wading drag: slower and mushier than dry-ground walking, no run bonus. */
const WADE_SPEED = 2.0;
const WADE_ACCEL = 14;
const WADE_DECEL = 16;

/** Vertical takeoff speed, m/s — gives about a metre of air at `GRAVITY` below. */
const JUMP_SPEED = 6.2;
const GRAVITY = 19;

/** Gait: metres of travel per full stride cycle, scaled by speed. */
const STRIDE_BASE = 1.55;

export class CharacterController {
    /**
     * @param {{ heightAt(x:number,z:number):number, normalAt(x:number,z:number,out:Vector3):Vector3 }} terrain
     * @param {{name: string, surf: string[]}} [sageClass] which surface themes
     *   this character is able to surf on — see `character/classes.js`.
     *   Defaults to Air Sage (surfs everywhere), the closest match to the
     *   demo's behaviour before classes existed.
     */
    constructor(terrain, sageClass) {
        this.terrain = terrain;
        this.sageClass = sageClass || SAGE_CLASSES[1];

        this.position = new Vector3(0, 0, 0);
        this.velocity = new Vector3(0, 0, 0);
        this.prevVelocity = new Vector3(0, 0, 0);
        this.acceleration = new Vector3(0, 0, 0);

        this.facing = 0; // yaw, radians
        this.speed = 0;
        this.speed01 = 0; // normalised against SURF_MAX, for FOV/wind

        /** 0 = walking, 1 = fully surfing. Eased. */
        this.surf = 0;
        this.surfActive = false;
        /** True while this character's class can ride the current map's surface. */
        this.canSurfHere = true;

        /** True while over open water on the water map (as opposed to an island). */
        this.inWater = false;

        /** True while both feet have ground under them — false for the
         *  duration of a jump's arc. */
        this.grounded = true;
        /** Vertical speed, m/s, positive up. Zero whenever `grounded` is true —
         *  see `_verticalStep`. Kept separate from `velocity.y`, which stays
         *  permanently zero by this class's own convention (see the ground
         *  snap below): every horizontal system here already treats speed as
         *  `hypot(velocity.x, velocity.z)`, and giving that vector a real Y
         *  would silently change what every one of those reads. */
        this.velocityY = 0;

        /**
         * True while combat has taken movement away — knocked out or frozen
         * by a hit. Set by `combat/health.js`; read here only. Knockback is
         * still an instant velocity change applied directly by that module,
         * so a character can still be seen sliding to a stop while frozen —
         * only the *steering* systems below are skipped.
         */
        this.frozen = false;

        /**
         * 0 = not casting, 1 = fully in the bending stance. Written by the spell
         * system, read by the figure.
         *
         * It lives here rather than on the spell system because the figure
         * already reads the controller for everything else it poses from, and a
         * second source of "what is this character doing" is how the arms and the
         * legs end up disagreeing about which frame it is.
         */
        this.cast = 0;
        this.castAimX = 0;
        this.castAimY = 0;
        this.castAimZ = 1;

        /** Signed lean, -1..1 (right positive), from lateral acceleration. */
        this.lean = 0;
        /** Signed carve amount for wake shaping. Positive = turning right. */
        this.carve = 0;
        /**
         * 0..1, how hard the screen-space speed streaks should read. Deadbanded
         * well above walking pace: streaks at a jog make the demo feel cheap.
         */
        this.streak01 = 0;

        // ------------------------------------------------------------- gait
        this.gaitPhase = 0;
        /**
         * True when the legs should be running a gait at all.
         *
         * One flag, read by the figure and by the contact system, because three
         * copies of "is this character walking" is three chances for the feet to
         * disagree with the footprints.
         */
        this.stepping = true;
        /** Set true for exactly one frame when a foot plants. */
        this.footfall = false;
        /** 0 = left foot, 1 = right foot — which foot just planted. */
        this.footIndex = 0;
        /** World position of the foot that just planted. */
        this.footPos = new Vector3();
        /** Impact strength 0..1, scales spray and deformation depth. */
        this.footImpact = 0;

        this.groundY = 0;
        this.groundNormal = new Vector3(0, 1, 0);

        this._prevSpeed = 0;
    }

    /**
     * @param {number} dt
     * @param {import("../core/camera.js").CameraRig} rig
     */
    update(dt, rig) {
        const h = Math.min(dt, 1 / 30);

        this.prevVelocity.copyFrom(this.velocity);
        this.surfActive = input.surf;
        // A sage can only ride the surface types their class rides — an Earth
        // Sage holding the surf input on the snow map just walks, the same
        // way holding it while stationary does nothing. `terrain.themeAt`
        // resolves to `S.surfaceTheme` on every map except the elemental one,
        // where snow/sand/lava/water genuinely coexist in different places
        // (see `terrain/biome.js`) and the theme underfoot has to be looked
        // up rather than read off one map-wide setting.
        const localTheme = this.terrain.themeAt
            ? this.terrain.themeAt(this.position.x, this.position.z)
            : S.surfaceTheme;
        this.canSurfHere = canSurfTheme(this.sageClass, localTheme);
        // Can't drop into a surf stance mid-air — the board mode has its own
        // velocity model with no notion of a vertical arc.
        const surfWant = this.surfActive && this.canSurfHere && this.grounded;

        // Ease the surf blend — entering and exiting are transitions, not switches.
        this.surf = expDamp(this.surf, surfWant ? 1 : 0, surfWant ? 2.6 : 3.4, h);

        rig.getFlatForward(_fwd);
        rig.getFlatRight(_right);

        this.inWater =
            (S.surfaceTheme === "water" || S.surfaceTheme === "elemental") &&
            !this.terrain.isLand(this.position.x, this.position.z);

        if (this.frozen) this._decelStep(h);
        else if (this.surf > 0.5) this._surfStep(h, rig);
        else this._walkStep(h);

        // ---------------------------------------------------- integrate + snap
        this.position.x += this.velocity.x * h;
        this.position.z += this.velocity.z * h;

        this.groundY = this.terrain.heightAt(this.position.x, this.position.z);
        this.terrain.normalAt(this.position.x, this.position.z, this.groundNormal);

        this._verticalStep(h);
        this.velocity.y = 0;

        // --------------------------------------------------------- bookkeeping
        this.speed = Math.hypot(this.velocity.x, this.velocity.z);
        this.speed01 = Scalar.Clamp(this.speed / SURF_MAX, 0, 1);

        this.acceleration.x = (this.velocity.x - this.prevVelocity.x) / h;
        this.acceleration.z = (this.velocity.z - this.prevVelocity.z) / h;

        // Lateral acceleration → lean. Project accel onto the character's right.
        const rx = Math.cos(this.facing);
        const rz = -Math.sin(this.facing);
        const latAcc = this.acceleration.x * rx + this.acceleration.z * rz;
        const leanWant = Scalar.Clamp(latAcc / 26, -1, 1) * (0.35 + 0.65 * this.surf);
        this.lean = expDamp(this.lean, leanWant, 6.5, h);
        this.carve = expDamp(this.carve, leanWant, 9, h);

        this.streak01 = this.surf * Scalar.Clamp((this.speed - 7) / 11, 0, 1);

        this._gait(h);
    }

    _walkStep(h) {
        // Wading through the shoal is the same camera-relative motion as
        // dry-ground walking, just slower and mushier — no run bonus, since
        // there is no dry ground to sprint on once you're in the water.
        const maxSpeed = this.inWater ? WADE_SPEED : input.sprint ? RUN_SPEED : WALK_SPEED;
        const accel = this.inWater ? WADE_ACCEL : WALK_ACCEL;
        const decel = this.inWater ? WADE_DECEL : WALK_DECEL;

        _wish.set(
            _fwd.x * input.moveZ + _right.x * input.moveX,
            0,
            _fwd.z * input.moveZ + _right.z * input.moveX
        );

        const wishLen = Math.hypot(_wish.x, _wish.z);
        if (wishLen > 0.001) {
            _wish.x = (_wish.x / wishLen) * maxSpeed;
            _wish.z = (_wish.z / wishLen) * maxSpeed;

            const a = accel * h;
            this.velocity.x += Scalar.Clamp(_wish.x - this.velocity.x, -a, a);
            this.velocity.z += Scalar.Clamp(_wish.z - this.velocity.z, -a, a);

            // Face the direction of travel, eased.
            const want = Math.atan2(_wish.x, _wish.z);
            this.facing = angleDamp(this.facing, want, 11, h);
        } else {
            const d = decel * h;
            const s = Math.hypot(this.velocity.x, this.velocity.z);
            if (s > 0.0001) {
                const k = Math.max(0, s - d) / s;
                this.velocity.x *= k;
                this.velocity.z *= k;
            }
        }
    }

    /** No steering input accepted — just bleed off whatever velocity there is. */
    _decelStep(h) {
        const d = (this.inWater ? WADE_DECEL : WALK_DECEL) * h;
        const s = Math.hypot(this.velocity.x, this.velocity.z);
        if (s > 0.0001) {
            const k = Math.max(0, s - d) / s;
            this.velocity.x *= k;
            this.velocity.z *= k;
        }
    }

    /**
     * Jump takeoff, gravity and the ground snap, all in one place — a jump is
     * just the ground snap below not firing for a while.
     *
     * `this.groundY` (this frame's height under the character) is already
     * current by the time this runs — see the call site in `update`.
     */
    _verticalStep(h) {
        // A fresh press only — holding Space must not re-fire every frame the
        // character happens to touch down. Surfing has its own board physics
        // with no vertical arc, and a knockout takes steering away entirely.
        if (input.jumpPressed && this.grounded && this.surf < 0.5 && !this.frozen) {
            this.velocityY = JUMP_SPEED;
            this.grounded = false;
        }

        if (this.grounded) {
            // Snap with a little softness so micro-ripples (or the shoal's
            // wave chop) don't jitter the rig. There is no separate
            // underwater branch: the water map is a shallow shoal, so the
            // feet always track the (shallow) wave height exactly the way
            // they track dry ground.
            this.position.y = expDamp(this.position.y, this.groundY, 26, h);
            return;
        }

        this.velocityY -= GRAVITY * h;
        this.position.y += this.velocityY * h;
        if (this.position.y <= this.groundY) {
            this.position.y = this.groundY;
            this.velocityY = 0;
            this.grounded = true;
        }
    }

    _surfStep(h, rig) {
        // Steer from the mouse (camera yaw drift) plus explicit A/D.
        const steer = Scalar.Clamp(
            input.moveX * 0.85 + angleDelta(this.facing, rig.yaw) * 1.25,
            -1,
            1
        );
        this.facing += steer * SURF_TURN * h;

        // Camera shake, and only from the one thing that earns it: an edge
        // loaded up at speed. Added as a rate rather than as an impulse, so it
        // reaches an equilibrium against the rig's own decay — hard carve at top
        // speed settles around 0.4 trauma, which is a couple of centimetres of
        // rig movement. Anything you can consciously see here is too much.
        const load = Math.abs(steer) * (this.speed / SURF_MAX);
        if (load > 0.25) rig.addTrauma((load - 0.25) * 1.35 * h);

        const fx = Math.sin(this.facing);
        const fz = Math.cos(this.facing);

        // Slope: heading downhill adds speed, uphill scrubs it.
        this.terrain.normalAt(this.position.x, this.position.z, _n);
        const slopeAssist = -(_n.x * fx + _n.z * fz) * 26;

        let thrust = SURF_THRUST + slopeAssist;
        if (input.moveZ < 0) thrust -= 14; // pull back to scrub speed

        this.velocity.x += fx * thrust * h;
        this.velocity.z += fz * thrust * h;

        // Lateral grip: kill sideways velocity, but not entirely — the residual
        // is what reads as a drift when you overcook the turn.
        const rx = Math.cos(this.facing);
        const rz = -Math.sin(this.facing);
        const lat = this.velocity.x * rx + this.velocity.z * rz;
        const grip = Math.min(1, SURF_GRIP * h);
        this.velocity.x -= rx * lat * grip;
        this.velocity.z -= rz * lat * grip;

        // Quadratic drag → a natural terminal speed.
        const s = Math.hypot(this.velocity.x, this.velocity.z);
        if (s > 0.0001) {
            const drag = SURF_DRAG * s * s * 0.02 + 0.9;
            const k = Math.max(0, s - drag * h) / s;
            this.velocity.x *= k;
            this.velocity.z *= k;
        }
        if (s > SURF_MAX) {
            const k = SURF_MAX / s;
            this.velocity.x *= k;
            this.velocity.z *= k;
        }
    }

    /**
     * Distance-driven gait. Phase advances with ground travelled, not with time,
     * which is what keeps feet planted instead of sliding.
     */
    _gait(h) {
        this.footfall = false;

        // Feet stay on the board while surfing — and for the run-out afterwards.
        //
        // The surf blend eases to zero in a fifth of a second, but the momentum
        // takes two thirds of one to bleed off, and in between the character is
        // travelling at nineteen metres a second. The gait is distance-driven, so
        // it answered that with a twelve-hertz cadence and the legs blurred. A
        // sprint is the fastest thing anyone walks at; above it, glide.
        //
        // Airborne also holds the phase rather than advancing it — a jump
        // shouldn't plant a footfall (and stamp a footprint) until it lands.
        this.stepping = this.grounded && this.surf <= 0.5 && this.speed <= RUN_SPEED * 1.2;
        if (!this.stepping) {
            this.gaitPhase = 0;
            return;
        }

        const dist = this.speed * h;
        const stride = STRIDE_BASE * (0.72 + 0.28 * Math.min(1, this.speed / RUN_SPEED));
        const prev = this.gaitPhase;
        this.gaitPhase = (this.gaitPhase + dist / stride) % 1;

        if (this.speed < 0.15) return;

        // Two plants per cycle, at phase 0.0 and 0.5.
        const crossed =
            (prev < 0.5 && this.gaitPhase >= 0.5) || this.gaitPhase < prev;
        if (!crossed) return;

        this.footfall = true;
        this.footIndex = this.gaitPhase < 0.5 ? 0 : 1;
        this.footImpact = Scalar.Clamp(0.35 + this.speed / RUN_SPEED, 0, 1.3);

        // Offset the plant to the correct side of the body.
        const side = this.footIndex === 0 ? -0.17 : 0.17;
        const rx = Math.cos(this.facing);
        const rz = -Math.sin(this.facing);
        this.footPos.set(
            this.position.x + rx * side,
            this.position.y,
            this.position.z + rz * side
        );
    }
}

// ------------------------------------------------------------------ helpers

/** Shortest signed delta from a to b, wrapped to [-PI, PI]. */
export function angleDelta(a, b) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
}

/** Framerate-independent easing across the shortest arc. */
export function angleDamp(cur, target, rate, dt) {
    return cur + angleDelta(cur, target) * (1 - Math.exp(-rate * dt));
}
