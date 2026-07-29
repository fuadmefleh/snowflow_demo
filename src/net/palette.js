/**
 * Deterministic per-peer palette fallback.
 *
 * The normal path is explicit: a player picks a palette in the lobby and it
 * arrives over the wire as part of their `PROFILE` message (see
 * `protocol.js`/`sync.js`). This hash is only reached when a peer has to be
 * (re)spawned with no profile on hand yet — see `remotePlayers.js`'s
 * `_ensureSpawned` — so that peer still renders as *something* distinct
 * rather than falling back to everyone's default indigo.
 */

import { CHAR_PALETTES, paletteForIndex } from "../character/palette.js";

/** Cheap 32-bit string hash (FNV-1a), stable across runs and platforms. */
function hashString(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** @param {string} peerId @returns {number} index into `CHAR_PALETTES` */
export function paletteIndexForPeer(peerId) {
    return hashString(String(peerId)) % CHAR_PALETTES.length;
}

/**
 * @param {string} peerId
 * @returns {{albedo: Float32Array, params: Float32Array}}
 */
export function paletteForPeer(peerId) {
    return paletteForIndex(paletteIndexForPeer(peerId));
}
