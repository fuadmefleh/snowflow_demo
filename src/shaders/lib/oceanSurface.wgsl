// Mirrors `waveHeight`/`islandBump`/`OceanField.heightAt` in
// src/terrain/oceanField.js line for line — see the comment there for why
// this is evaluated live on both sides instead of baked. Height only for the
// CPU-shared part; the horizontal choppiness displacement in `oceanSample`
// below is a further, purely visual step the CPU side never needs.

// Shallow-shoal chop, not open-ocean swell — see the matching comment in
// oceanField.js. Keep both numerically identical to that file's
// BASE_WAVELENGTH / BASE_AMPLITUDE.
const OCEAN_BASE_WAVELENGTH: f32 = 10.0;
const OCEAN_BASE_AMPLITUDE: f32 = 0.05;
const OCEAN_TWO_PI: f32 = 6.28318530718;

struct OceanSample {
    h: f32,
    dx: f32,
    dz: f32,
};

/// Wave height only — matches `waveHeight` in oceanField.js exactly (same
/// four degree offsets: 0, 34, -27, 61; same fractions and seeds).
fn oceanWaveHeight(x: f32, z: f32, t: f32, windAngle: f32, ampScale: f32, speedScale: f32) -> f32 {
    var h = 0.0;
    {
        let ang = windAngle + 0.0;
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 1.00);
        let amp = OCEAN_BASE_AMPLITUDE * 1.00 * ampScale;
        let omega = k * 1.00 * speedScale;
        h += amp * sin(k * (dirX * x + dirZ * z) + omega * t + 0.0);
    }
    {
        let ang = windAngle + 0.5934119; // 34 degrees
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 0.62);
        let amp = OCEAN_BASE_AMPLITUDE * 0.55 * ampScale;
        let omega = k * 1.30 * speedScale;
        h += amp * sin(k * (dirX * x + dirZ * z) + omega * t + 1.7);
    }
    {
        let ang = windAngle - 0.4712389; // 27 degrees
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 0.35);
        let amp = OCEAN_BASE_AMPLITUDE * 0.30 * ampScale;
        let omega = k * 1.70 * speedScale;
        h += amp * sin(k * (dirX * x + dirZ * z) + omega * t + 3.1);
    }
    {
        let ang = windAngle + 1.0646508; // 61 degrees
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 0.18);
        let amp = OCEAN_BASE_AMPLITUDE * 0.15 * ampScale;
        let omega = k * 2.30 * speedScale;
        h += amp * sin(k * (dirX * x + dirZ * z) + omega * t + 4.6);
    }
    return h;
}

const OCEAN_ISLAND_COUNT: i32 = 4;
// Keep numerically identical to ISLANDS in src/terrain/oceanField.js.
const OCEAN_ISLAND_X: array<f32, 4> = array<f32, 4>(120.0, -180.0, 40.0, -90.0);
const OCEAN_ISLAND_Z: array<f32, 4> = array<f32, 4>(60.0, -40.0, -220.0, 190.0);
const OCEAN_ISLAND_R: array<f32, 4> = array<f32, 4>(28.0, 22.0, 34.0, 18.0);
const OCEAN_ISLAND_H: array<f32, 4> = array<f32, 4>(9.0, 6.5, 12.0, 5.0);
const OCEAN_ISLAND_FALLOFF: f32 = 14.0;

fn oceanIslandBump(x: f32, z: f32) -> f32 {
    var best = 0.0;
    for (var i = 0; i < OCEAN_ISLAND_COUNT; i++) {
        let d = distance(vec2f(x, z), vec2f(OCEAN_ISLAND_X[i], OCEAN_ISLAND_Z[i]));
        let t = clamp(1.0 - (d - OCEAN_ISLAND_R[i]) / OCEAN_ISLAND_FALLOFF, 0.0, 1.0);
        let sCurve = t * t * (3.0 - 2.0 * t);
        best = max(best, sCurve * OCEAN_ISLAND_H[i]);
    }
    return best;
}

/// Waves + islands composited exactly as `OceanField.heightAt` does.
fn oceanSurfaceHeight(x: f32, z: f32, t: f32, windAngle: f32, ampScale: f32, speedScale: f32) -> f32 {
    let bump = oceanIslandBump(x, z);
    let wave = oceanWaveHeight(x, z, t, windAngle, ampScale, speedScale);
    let calm = clamp(1.0 - bump / 4.0, 0.0, 1.0);
    return wave * calm + bump;
}

/// Adds Gerstner-style horizontal choppiness on top of the height above — a
/// purely visual displacement of a few tens of centimetres at most, which is
/// why the CPU side (buoyancy, camera probes) never needs this term.
fn oceanSample(x: f32, z: f32, t: f32, windAngle: f32, ampScale: f32, speedScale: f32, choppiness: f32) -> OceanSample {
    let bump = oceanIslandBump(x, z);
    let calm = clamp(1.0 - bump / 4.0, 0.0, 1.0);

    var h = 0.0;
    var ox = 0.0;
    var oz = 0.0;
    {
        let ang = windAngle + 0.0;
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 1.00);
        let amp = OCEAN_BASE_AMPLITUDE * 1.00 * ampScale;
        let omega = k * 1.00 * speedScale;
        let phase = k * (dirX * x + dirZ * z) + omega * t + 0.0;
        h += amp * sin(phase);
        let steep = 0.35 * choppiness;
        ox += steep * amp * dirX * cos(phase);
        oz += steep * amp * dirZ * cos(phase);
    }
    {
        let ang = windAngle + 0.5934119;
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 0.62);
        let amp = OCEAN_BASE_AMPLITUDE * 0.55 * ampScale;
        let omega = k * 1.30 * speedScale;
        let phase = k * (dirX * x + dirZ * z) + omega * t + 1.7;
        h += amp * sin(phase);
        let steep = 0.30 * choppiness;
        ox += steep * amp * dirX * cos(phase);
        oz += steep * amp * dirZ * cos(phase);
    }
    {
        let ang = windAngle - 0.4712389;
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 0.35);
        let amp = OCEAN_BASE_AMPLITUDE * 0.30 * ampScale;
        let omega = k * 1.70 * speedScale;
        let phase = k * (dirX * x + dirZ * z) + omega * t + 3.1;
        h += amp * sin(phase);
        let steep = 0.25 * choppiness;
        ox += steep * amp * dirX * cos(phase);
        oz += steep * amp * dirZ * cos(phase);
    }
    {
        let ang = windAngle + 1.0646508;
        let dirX = sin(ang); let dirZ = cos(ang);
        let k = OCEAN_TWO_PI / (OCEAN_BASE_WAVELENGTH * 0.18);
        let amp = OCEAN_BASE_AMPLITUDE * 0.15 * ampScale;
        let omega = k * 2.30 * speedScale;
        let phase = k * (dirX * x + dirZ * z) + omega * t + 4.6;
        h += amp * sin(phase);
        let steep = 0.18 * choppiness;
        ox += steep * amp * dirX * cos(phase);
        oz += steep * amp * dirZ * cos(phase);
    }

    let bumped = h * calm + bump;
    return OceanSample(bumped, ox * calm, oz * calm);
}
