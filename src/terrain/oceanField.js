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

// Shallow-shoal chop, not open-ocean swell: short wavelength, modest
// amplitude, so the water reads as a thin skin over the (implied) sand/snow
// bed rather than something with a basin to fall away into.
const BASE_WAVELENGTH = 10; // metres
const BASE_AMPLITUDE = 0.05; // metres, the leading term's amplitude at ampScale=1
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
    BASE_AMPLITUDE * (WAVE_AMP_FRAC[0] + WAVE_AMP_FRAC[1] + WAVE_AMP_FRAC[2] + WAVE_AMP_FRAC[3]);

/** @returns {number} metres, the wave surface's height above y=0 at (x,z,t). */
export function waveHeight(x, z, t, windAngleRad, ampScale, speedScale) {
    let h = 0;
    for (let i = 0; i < 4; i++) {
        const ang = windAngleRad + (WAVE_DIR_DEG[i] * Math.PI) / 180;
        const dx = Math.sin(ang);
        const dz = Math.cos(ang);
        const wavelength = BASE_WAVELENGTH * WAVE_WL_FRAC[i];
        const k = TWO_PI / wavelength;
        const amp = BASE_AMPLITUDE * WAVE_AMP_FRAC[i] * ampScale;
        const omega = k * WAVE_SPD_FRAC[i] * speedScale;
        h += amp * Math.sin(k * (dx * x + dz * z) + omega * t + WAVE_SEED[i]);
    }
    return h;
}

export function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * A handful of fixed islands, not a full alternate heightfield — see the
 * design spec's explicit scope cut. Keep these four rows numerically
 * identical to the `OCEAN_ISLAND_*` const arrays in oceanSurface.wgsl.
 */
export const ISLANDS = [
    { x: 120, z: 60, radius: 28, height: 9 },
    { x: -180, z: -40, radius: 22, height: 6.5 },
    { x: 40, z: -220, radius: 34, height: 12 },
    { x: -90, z: 190, radius: 18, height: 5 },
];

/** Metres of shoreline blend band outside each island's `radius`. */
export const ISLAND_FALLOFF = 14;

/** @returns {number} metres, how much this island (if any) raises the surface. */
export function islandBump(x, z) {
    let best = 0;
    for (let i = 0; i < ISLANDS.length; i++) {
        const isl = ISLANDS[i];
        const d = Math.hypot(x - isl.x, z - isl.z);
        const t = 1 - clamp01((d - isl.radius) / ISLAND_FALLOFF);
        const s = t * t * (3 - 2 * t); // smoothstep, so the shoreline eases in
        const bump = s * isl.height;
        if (bump > best) best = bump;
    }
    return best;
}

/** @returns {boolean} true when (x,z) is inside an island's solid footprint. */
export function isLand(x, z) {
    for (let i = 0; i < ISLANDS.length; i++) {
        const isl = ISLANDS[i];
        if (Math.hypot(x - isl.x, z - isl.z) <= isl.radius) return true;
    }
    return false;
}

const _e = 0.5; // central-difference step for normalAt, metres

export class OceanField {
    constructor() {
        this.time = 0;
        this.minHeight = -MAX_WAVE_AMPLITUDE;
        this.maxHeight = Math.max(...ISLANDS.map((i) => i.height)) + MAX_WAVE_AMPLITUDE;
        this._windAngle = 0;
        this._ampScale = 1;
        this._speedScale = 1;
    }

    /** Advance the surface's own clock and cache this frame's wind/amp/speed. */
    update(dt, windAngleRad, ampScale, speedScale) {
        this.time += dt;
        this._windAngle = windAngleRad;
        this._ampScale = ampScale;
        this._speedScale = speedScale;
    }

    /**
     * Islands displace the water surface upward and damp the chop as the
     * bump approaches full island height, so waves don't run up over rock —
     * mirrored exactly in `oceanSurfaceHeight` (oceanSurface.wgsl).
     */
    heightAt(x, z) {
        const bump = islandBump(x, z);
        const wave = waveHeight(x, z, this.time, this._windAngle, this._ampScale, this._speedScale);
        const calm = clamp01(1 - bump / 4);
        return wave * calm + bump;
    }

    normalAt(x, z, out) {
        const hx = this.heightAt(x + _e, z) - this.heightAt(x - _e, z);
        const hz = this.heightAt(x, z + _e) - this.heightAt(x, z - _e);
        out.set(-hx / (2 * _e), 1, -hz / (2 * _e));
        out.normalize();
        return out;
    }

    isLand(x, z) {
        return isLand(x, z);
    }
}
