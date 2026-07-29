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

export const MSG = {
    HELLO: "hello",
    BYE: "bye",
    MOTION: "motion",
    BRUSH: "brush",
    SPELL: "spell",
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
