/**
 * Wire message types and defensive validation for everything that crosses a
 * peer connection.
 *
 * Every value coming off the network is untrusted input the same way a form
 * field is: a misbehaving or buggy peer must not be able to push a brush
 * radius or a cast value the local systems were never built to receive.
 * These functions clamp to the same ranges the local single-player call
 * sites already produce, and return `null` on anything malformed so the
 * caller can drop the message outright.
 */

import { CHARACTER_VARIANTS } from "../character/variants.js";
import { CHAR_PALETTES } from "../character/palette.js";
import { SAGE_CLASSES } from "../character/classes.js";

export const MSG = {
    HELLO: "hello",
    BYE: "bye",
    MOTION: "motion",
    BRUSH: "brush",
    SPELL: "spell",
    PROFILE: "profile",
    HIT: "hit",
};

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteNum(v) {
    return typeof v === "number" && Number.isFinite(v);
}

/**
 * Validate and clamp a `DeformationField.brush(...)` argument list.
 * @param {any} args expected: [x, z, radius, depth, berm, compression, ice, yaw, elongation, edge]
 * @returns {number[]|null}
 */
export function clampBrush(args) {
    if (!Array.isArray(args) || args.length !== 10) return null;
    for (let i = 0; i < args.length; i++) {
        if (!isFiniteNum(args[i])) return null;
    }
    const [x, z, radius, depth, berm, compression, ice, yaw, elongation, edge] = args;
    return [
        x, z,
        clamp(radius, 0, 5),
        clamp(depth, -3, 3),
        clamp(berm, 0, 3),
        clamp(compression, 0, 1),
        clamp(ice, 0, 1),
        yaw,
        clamp(elongation, 0.3, 4),
        clamp(edge, 0, 1),
    ];
}

/** Field names carried by a motion snapshot, and their clamp ranges (null = unclamped). */
const MOTION_FIELDS = [
    "x", "y", "z", "vx", "vz", "ax", "az",
    "facing", "surf", "lean", "carve", "gaitPhase",
    "stepping", "speed", "cast", "cax", "cay", "caz",
];

/**
 * Validate and clamp a motion-state snapshot.
 * @param {any} state
 * @returns {object|null}
 */
export function clampMotion(state) {
    if (!state || typeof state !== "object") return null;
    for (let i = 0; i < MOTION_FIELDS.length; i++) {
        const k = MOTION_FIELDS[i];
        const v = state[k];
        if (k === "stepping") {
            if (typeof v !== "boolean") return null;
        } else if (!isFiniteNum(v)) {
            return null;
        }
    }
    let gaitPhase = state.gaitPhase % 1;
    if (gaitPhase < 0) gaitPhase += 1;
    return {
        x: state.x, y: state.y, z: state.z,
        vx: state.vx, vz: state.vz,
        ax: state.ax, az: state.az,
        facing: state.facing,
        surf: clamp(state.surf, 0, 1),
        lean: clamp(state.lean, -1, 1),
        carve: clamp(state.carve, -1, 1),
        gaitPhase,
        stepping: state.stepping,
        speed: clamp(state.speed, 0, 40),
        cast: clamp(state.cast, 0, 1),
        cax: state.cax, cay: state.cay, caz: state.caz,
    };
}

/**
 * Bound on Bloom/Crystallise world-space impact coordinates, metres from
 * origin. Generous relative to the ~870 m terrain radius, but not
 * unbounded — a remote peer's `x`/`y`/`z` land directly in a `.trigger()`
 * call otherwise (see `net/remotePlayers.js`), and an unbounded value there
 * is exactly the kind of input a spell trigger was never built to receive.
 */
const SPELL_RANGE = 1000;

/**
 * Validate and clamp a spell-cast relay payload — added when Task 7 found
 * that `onCast`'s params (world-space impact points, aim directions) were
 * the one remote-sourced input reaching a `.trigger()` call with no
 * validation at all, unlike brush calls and motion state.
 * @param {number} key 1..6
 * @param {any} payload
 * @returns {object|null}
 */
export function clampSpellPayload(key, payload) {
    if (typeof key !== "number" || key < 1 || key > 6 || !Number.isInteger(key)) return null;
    if (!payload || typeof payload !== "object") return null;

    if (key === 1) {
        // Sweep: {ax, az} — a flat aim direction, renormalised rather than
        // trusted, since a spoofed non-unit vector changes the spell's speed.
        if (!isFiniteNum(payload.ax) || !isFiniteNum(payload.az)) return null;
        const len = Math.hypot(payload.ax, payload.az) || 1;
        return { ax: payload.ax / len, az: payload.az / len };
    }
    if (key === 2) {
        // Ribbon: {event: "hold_start" | "release"}, nothing else valid.
        if (payload.event !== "hold_start" && payload.event !== "release") return null;
        return { event: payload.event };
    }
    if (key === 3 || key === 4) {
        // Bloom / Crystallise: {x, y, z} world-space impact point.
        if (!isFiniteNum(payload.x) || !isFiniteNum(payload.y) || !isFiniteNum(payload.z)) return null;
        return {
            x: clamp(payload.x, -SPELL_RANGE, SPELL_RANGE),
            y: clamp(payload.y, -SPELL_RANGE, SPELL_RANGE),
            z: clamp(payload.z, -SPELL_RANGE, SPELL_RANGE),
        };
    }
    if (key === 6) {
        // The class signature skill: {ax, az, tx, ty, tz} — SpellSystem always
        // computes both the flat aim direction (Gale Dash) and a ground target
        // point (Stone Spike) uniformly, and lets whichever skill is actually
        // active use only the half it needs.
        if (!isFiniteNum(payload.ax) || !isFiniteNum(payload.az)) return null;
        if (!isFiniteNum(payload.tx) || !isFiniteNum(payload.ty) || !isFiniteNum(payload.tz)) return null;
        const len = Math.hypot(payload.ax, payload.az) || 1;
        return {
            ax: payload.ax / len, az: payload.az / len,
            tx: clamp(payload.tx, -SPELL_RANGE, SPELL_RANGE),
            ty: clamp(payload.ty, -SPELL_RANGE, SPELL_RANGE),
            tz: clamp(payload.tz, -SPELL_RANGE, SPELL_RANGE),
        };
    }
    // key === 5, Vortex: no params; the caster's own synced position drives it.
    return {};
}

/** Bounds on an `MSG.HIT` payload's numeric fields — generous relative to the
 *  Combat settings sliders' own max ends, but not unbounded. */
const HIT_DAMAGE_MAX = 100;
const HIT_KNOCK_MAX = 40;
const HIT_FREEZE_MAX = 10;

/**
 * Validate and clamp a combat-hit relay payload — the caster's client detects
 * a hit locally and broadcasts this; every peer trusts it the same way brush
 * and spell events already are, but only the peer whose id matches `targetId`
 * ever applies it (see `net/sync.js` and `main.js`'s `net.onHit`).
 * @param {any} payload expected: {targetId, key, damage, knock, freeze}
 * @returns {{targetId: string, key: number, damage: number, knock: {x:number,z:number}|null, freeze: number}|null}
 */
export function clampHitPayload(payload) {
    if (!payload || typeof payload !== "object") return null;
    const { targetId, key, damage, knock, freeze } = payload;
    if (typeof targetId !== "string" || !targetId) return null;
    if (typeof key !== "number" || key < 1 || key > 6 || !Number.isInteger(key)) return null;
    if (!isFiniteNum(damage)) return null;

    let k = null;
    if (knock !== null && knock !== undefined) {
        if (typeof knock !== "object" || !isFiniteNum(knock.x) || !isFiniteNum(knock.z)) return null;
        k = {
            x: clamp(knock.x, -HIT_KNOCK_MAX, HIT_KNOCK_MAX),
            z: clamp(knock.z, -HIT_KNOCK_MAX, HIT_KNOCK_MAX),
        };
    }

    return {
        targetId,
        key,
        damage: clamp(damage, 0, HIT_DAMAGE_MAX),
        knock: k,
        freeze: clamp(isFiniteNum(freeze) ? freeze : 0, 0, HIT_FREEZE_MAX),
    };
}

/**
 * Validate a lobby-chosen look, relayed on connect so a remote peer's
 * `Character`/`SpellSystem` are built with the right silhouette/palette/class
 * signature skill from the start — all three affect construction (mesh,
 * garment panels, and which of the four `SKILL_CLASSES` gets built), so none
 * of them can be swapped after the fact the way a plain colour tint could.
 * @param {any} payload expected: {variant, paletteIndex, sageClass}
 * @returns {{variant: number, paletteIndex: number, sageClass: number}|null}
 */
export function clampProfile(payload) {
    if (!payload || typeof payload !== "object") return null;
    const { variant, paletteIndex, sageClass } = payload;
    if (!Number.isInteger(variant) || variant < 0 || variant >= CHARACTER_VARIANTS.length) return null;
    if (!Number.isInteger(paletteIndex) || paletteIndex < 0 || paletteIndex >= CHAR_PALETTES.length) return null;
    if (!Number.isInteger(sageClass) || sageClass < 0 || sageClass >= SAGE_CLASSES.length) return null;
    return { variant, paletteIndex, sageClass };
}
