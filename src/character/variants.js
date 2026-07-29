/**
 * Character silhouette variants.
 *
 * Each variant is just a `{hasHood, hasMantle}` flag pair read by
 * `build.js` (hood mesh, face scarf, hood-rim fur) and `cloth.js`
 * (whether the mantle panel is simulated at all) — no new geometry code,
 * only conditionally skipping construction calls that already exist for the
 * one shape the game used to have.
 *
 * Index into this array is what crosses the wire (see `net/protocol.js`'s
 * `clampProfile`) and what's persisted from the lobby, so treat the order as
 * stable — appending is safe, reordering is not.
 */
export const CHARACTER_VARIANTS = [
    { name: "Cowl", hasHood: true, hasMantle: true },
    { name: "Bare", hasHood: false, hasMantle: true },
    { name: "Ranger", hasHood: true, hasMantle: false },
];
