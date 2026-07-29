/**
 * The ocean surface: a small sum of directional sine waves plus a handful of
 * island bumps (added in Task 2), evaluated live every frame rather than
 * baked — the surface moves, so a bake would be stale the instant it
 * finished. `waveHeight` here and `oceanWaveHeight` in
 * `src/shaders/lib/oceanSurface.wgsl` must stay numerically identical: this
 * is what the character's buoyancy and the drawn mesh agree on. Height only,
 * not full Gerstner horizontal displacement — the vertex shader adds a
 * further, purely visual horizontal shift on top (Task 3) that the CPU side
 * never needs to know about, unlike the terrain heightfield's baked-texture
 * case where CPU/GPU disagreement makes the character visibly float or sink.
 */
import { Vector2 } from "@babylonjs/core/Maths/math.vector.js";

const BASE_WAVELENGTH = 38; // metres
const TWO_PI = Math.PI * 2;

// Keep these four rows numerically identical to the four unrolled blocks in
// `oceanWaveHeight` (oceanSurface.wgsl) — same degrees (0, 34, -27, 61),
// same fractions, same seeds.
const WAVE_DIR_DEG = [0, 34, -27, 61];
const WAVE_WL_FRAC = [1.0, 0.62, 0.35, 0.18];
const WAVE_AMP_FRAC = [1.0, 0.55, 0.3, 0.15];
const WAVE_SPD_FRAC = [1.0, 1.3, 1.7, 2.3];
const WAVE_SEED = [0.0, 1.7, 3.1, 4.6];

export const MAX_WAVE_AMPLITUDE =
    0.9 * (WAVE_AMP_FRAC[0] + WAVE_AMP_FRAC[1] + WAVE_AMP_FRAC[2] + WAVE_AMP_FRAC[3]);

/** @returns {number} metres, the wave surface's height above y=0 at (x,z,t). */
export function waveHeight(x, z, t, windAngleRad, ampScale, speedScale) {
    let h = 0;
    for (let i = 0; i < 4; i++) {
        const ang = windAngleRad + (WAVE_DIR_DEG[i] * Math.PI) / 180;
        const dx = Math.sin(ang);
        const dz = Math.cos(ang);
        const wavelength = BASE_WAVELENGTH * WAVE_WL_FRAC[i];
        const k = TWO_PI / wavelength;
        const amp = 0.9 * WAVE_AMP_FRAC[i] * ampScale;
        const omega = k * WAVE_SPD_FRAC[i] * speedScale;
        h += amp * Math.sin(k * (dx * x + dz * z) + omega * t + WAVE_SEED[i]);
    }
    return h;
}

export function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
