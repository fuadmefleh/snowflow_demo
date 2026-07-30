// Mirrors `sectorIndex`/`LAKE_CENTER`/`LAKE_RADIUS` in src/terrain/biome.js
// line for line — the elemental map's three land sectors are laid out once,
// there, and this only adds the cosmetic seam-softening a pixel shader wants
// on top of the same boundary. See the doc comment in biome.js for why the
// boundary itself carries no noise: the surf-class gate (evaluated in JS)
// and the material blend (evaluated here) would otherwise disagree about
// where the line is.

const BIOME_LAKE_X: f32 = 0.0;
const BIOME_LAKE_Z: f32 = 0.0;
const BIOME_LAKE_RADIUS: f32 = 85.0;

/// (snowWeight, sandWeight, lavaWeight), softly blended across a fixed
/// margin at each 120° seam. Ignores the lake — callers that also draw the
/// lakebed (the terrain under the water) still want a land colour there.
fn biomeWeights(xz: vec2f) -> vec3f {
    var deg = degrees(atan2(xz.y, xz.x));
    deg = deg - 360.0 * floor(deg / 360.0); // 0..360
    let sector = deg / 120.0; // 0..3
    let i0 = i32(floor(sector)) % 3;
    let frac = fract(sector);

    const MARGIN: f32 = 0.16;
    var w = vec3f(0.0);
    w[i0] = 1.0;
    if (frac < MARGIN) {
        let prev = (i0 + 2) % 3;
        let t = 0.5 * (1.0 - frac / MARGIN);
        w[i0] = 1.0 - t;
        w[prev] = t;
    } else if (frac > 1.0 - MARGIN) {
        let next = (i0 + 1) % 3;
        let t = 0.5 * (1.0 - (1.0 - frac) / MARGIN);
        w[i0] = 1.0 - t;
        w[next] = t;
    }
    return w;
}

/// Distance from the lake's centre, in the XZ plane — for the lake mesh's
/// own circular cutoff and shoreline foam.
fn biomeLakeDist(xz: vec2f) -> f32 {
    return distance(xz, vec2f(BIOME_LAKE_X, BIOME_LAKE_Z));
}
