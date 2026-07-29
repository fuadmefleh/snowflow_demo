/**
 * Interpolation between two received motion snapshots.
 *
 * Remote motion arrives at ~15-20 Hz over an unreliable channel; rendering it
 * directly would show up as a stutter every render frame between packets.
 * Renderers instead sample a point on the segment between the last two
 * snapshots, `interp` seconds behind "now" — this module is the sampling
 * math, independent of where the snapshots came from or how old they are.
 */

/** Shortest-path interpolation between two angles, radians. */
export function lerpAngle(a, b, t) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
}

/** Shortest-path interpolation between two gait phases, wrapped to [0, 1). */
export function lerpGaitPhase(a, b, t) {
    let d = b - a;
    while (d > 0.5) d -= 1;
    while (d < -0.5) d += 1;
    let out = a + d * t;
    out %= 1;
    if (out < 0) out += 1;
    return out;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

/**
 * @param {object} snapA earlier snapshot (clampMotion shape)
 * @param {object} snapB later snapshot (clampMotion shape)
 * @param {number} t 0..1
 */
export function lerpSnapshot(snapA, snapB, t) {
    return {
        x: lerp(snapA.x, snapB.x, t),
        y: lerp(snapA.y, snapB.y, t),
        z: lerp(snapA.z, snapB.z, t),
        vx: lerp(snapA.vx, snapB.vx, t),
        vz: lerp(snapA.vz, snapB.vz, t),
        ax: lerp(snapA.ax, snapB.ax, t),
        az: lerp(snapA.az, snapB.az, t),
        facing: lerpAngle(snapA.facing, snapB.facing, t),
        surf: lerp(snapA.surf, snapB.surf, t),
        lean: lerp(snapA.lean, snapB.lean, t),
        carve: lerp(snapA.carve, snapB.carve, t),
        gaitPhase: lerpGaitPhase(snapA.gaitPhase, snapB.gaitPhase, t),
        // Discrete/boolean fields aren't meaningfully interpolatable — the
        // later snapshot is always the more current truth.
        stepping: snapB.stepping,
        speed: lerp(snapA.speed, snapB.speed, t),
        cast: lerp(snapA.cast, snapB.cast, t),
        cax: lerp(snapA.cax, snapB.cax, t),
        cay: lerp(snapA.cay, snapB.cay, t),
        caz: lerp(snapA.caz, snapB.caz, t),
    };
}
