/**
 * Curated character colour variants.
 *
 * Same mechanism the old per-peer tint hack used — hue-rotating the garment
 * colour slots (robe, mantle, trim) while leaving roughness/param channels
 * alone — but with a short list of hand-picked angles rather than an
 * arbitrary continuous rotation, so every option actually looks good instead
 * of occasionally landing on a muddy or garish hue.
 *
 * Index into this array is what crosses the wire and what's persisted from
 * the lobby (see `net/protocol.js`'s `clampProfile` and `net/palette.js`'s
 * peer-id fallback) — append, don't reorder.
 */

import { PALETTE, PARAMS } from "./character.js";

export const CHAR_PALETTES = [
    { name: "Indigo", angle: 0 },
    { name: "Ember", angle: 48 },
    { name: "Verdigris", angle: 132 },
    { name: "Slate", angle: 189 },
    { name: "Violet", angle: 300 },
];

/** Slots that carry garment colour, hue-rotated for distinction. */
const TINTED_SLOTS = [0, 1, 5];

/** Rotate an RGB triple around the hue wheel by `angle` radians. */
function rotateHue(r, g, b, angle) {
    // Standard RGB hue-rotation matrix, built from a 1/3-turn rotation in the
    // luminance-preserving plane.
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const oneMinusCos = 1 - cosA;
    const k = oneMinusCos / 3;
    const m00 = cosA + k, m01 = k - sinA / Math.sqrt(3), m02 = k + sinA / Math.sqrt(3);
    const m10 = k + sinA / Math.sqrt(3), m11 = cosA + k, m12 = k - sinA / Math.sqrt(3);
    const m20 = k - sinA / Math.sqrt(3), m21 = k + sinA / Math.sqrt(3), m22 = cosA + k;
    return [
        Math.max(0, m00 * r + m01 * g + m02 * b),
        Math.max(0, m10 * r + m11 * g + m12 * b),
        Math.max(0, m20 * r + m21 * g + m22 * b),
    ];
}

/**
 * @param {number} index index into `CHAR_PALETTES`, wrapped if out of range
 * @returns {{albedo: Float32Array, params: Float32Array}}
 */
export function paletteForIndex(index) {
    const n = CHAR_PALETTES.length;
    const idx = ((index % n) + n) % n;
    const angle = (CHAR_PALETTES[idx].angle * Math.PI) / 180;

    const albedo = new Float32Array(32);
    const params = new Float32Array(32);

    for (let i = 0; i < 8; i++) {
        const src = PALETTE[i];
        if (TINTED_SLOTS.includes(i)) {
            const [r, g, b] = rotateHue(src[0], src[1], src[2], angle);
            albedo[i * 4] = r;
            albedo[i * 4 + 1] = g;
            albedo[i * 4 + 2] = b;
        } else {
            albedo[i * 4] = src[0];
            albedo[i * 4 + 1] = src[1];
            albedo[i * 4 + 2] = src[2];
        }
        albedo[i * 4 + 3] = src[3];

        const p = PARAMS[i];
        for (let k = 0; k < 4; k++) params[i * 4 + k] = p[k];
    }

    return { albedo, params };
}
