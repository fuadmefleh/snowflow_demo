/**
 * Deterministic per-peer character tint.
 *
 * Every remote player renders through the same `Character` pipeline, so the
 * only way to tell two people apart at a glance is colour. Hue-rotating the
 * three garment colour slots (robe, mantle, trim) by an angle hashed from the
 * peer id gives each player a stable, distinct tint without touching the
 * shader or the roughness/param channels the lighting model depends on.
 */

import { PALETTE, PARAMS } from "../character/character.js";

/** Slots that carry garment colour, hue-rotated for distinction. */
const TINTED_SLOTS = [0, 1, 5];

/** Cheap 32-bit string hash (FNV-1a), stable across runs and platforms. */
function hashString(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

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
 * @param {string} peerId
 * @returns {{albedo: Float32Array, params: Float32Array}}
 */
export function paletteForPeer(peerId) {
    const hash = hashString(String(peerId));
    const angle = (hash % 360) * (Math.PI / 180);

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
