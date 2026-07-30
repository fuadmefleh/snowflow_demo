/**
 * Sage classes — which surface themes a character can surf on, and which
 * signature skill (key 6) they cast.
 *
 * A class changes no silhouette, and gates two things: surf permission (see
 * `CharacterController.canSurfHere`) and which one of the four `spells/`
 * signature-skill classes `SpellSystem` builds for this character (see
 * `SKILL_CLASSES` there). Everything else — walking, the shared 1-5 kit,
 * combat — works identically for every class on every map.
 *
 * Index into this array crosses into the lobby's persisted pick the same way
 * `CHARACTER_VARIANTS` does — append-only, don't reorder. `skill` also
 * crosses the wire as part of the lobby profile (see `net/protocol.js`'s
 * `clampProfile`), so a remote peer's replay picks the same one; it is a
 * lookup key into `spellSystem.js`'s `SKILL_CLASSES`, not free text.
 */
export const SAGE_CLASSES = [
    { name: "Water Sage", surf: ["water", "snow"], skill: "ward" },
    // Air rides everything — there is no surface an air sage can't ride.
    { name: "Air Sage", surf: ["snow", "sand", "water", "lava"], skill: "dash" },
    { name: "Earth Sage", surf: ["sand"], skill: "spike" },
    { name: "Fire Sage", surf: ["lava"], skill: "cinder" },
];

/** @param {{surf: string[]}} sageClass @param {string} theme @returns {boolean} */
export function canSurfTheme(sageClass, theme) {
    return sageClass.surf.indexOf(theme) !== -1;
}
