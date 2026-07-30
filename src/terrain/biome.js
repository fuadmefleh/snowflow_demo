/**
 * Biome layout for the "elemental" map — the one map where snow, sand, lava
 * and a shoal all exist together, in different places, instead of one theme
 * covering the whole field.
 *
 * A lake sits at the map's centre — spawn — and three land biomes fill the
 * rest of the field as equal 120° pie sectors around it. This file is the
 * single source of truth for where those boundaries fall: `terrain.js` calls
 * it for grounding/gameplay (`themeAt`, used by the sage-class surf gate),
 * and `lib/biome.wgsl` mirrors the same sector math for the material blend a
 * pixel shader paints. Keeping the boundary itself free of noise (see
 * `sectorIndex`) is what lets the two agree exactly — only the cosmetic
 * blend *width* at a seam is allowed to soften in the shader, never where
 * the seam actually falls.
 */

export const LAKE_CENTER = { x: 0, z: 0 };
export const LAKE_RADIUS = 85;

/** Sector index → the surf-class theme name that sector counts as. */
export const SECTORS = ["snow", "sand", "lava"];

/** @returns {number} 0/1/2 — which of `SECTORS` (x, z) falls in, ignoring the lake. */
export function sectorIndex(x, z) {
    let deg = (Math.atan2(z, x) * 180) / Math.PI; // -180..180
    deg = ((deg % 360) + 360) % 360; // 0..360
    return Math.floor(deg / 120) % 3;
}

/** @returns {boolean} true when (x, z) falls within the lake's footprint. */
export function inLake(x, z) {
    return Math.hypot(x - LAKE_CENTER.x, z - LAKE_CENTER.z) <= LAKE_RADIUS;
}

/**
 * The surf-class theme at a position: "water" inside the lake, else whichever
 * land sector it falls in. Doesn't know about the lake's actual water level —
 * callers that need "is this point *really* wet" (grounding, `isLand`)
 * combine this with a height check of their own; this is the plan-view
 * layout only.
 * @returns {"snow"|"sand"|"lava"|"water"}
 */
export function themeAt(x, z) {
    if (inLake(x, z)) return "water";
    return SECTORS[sectorIndex(x, z)];
}
