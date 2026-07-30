/**
 * Central tuning + toggle store.
 *
 * `S` is a flat plain object read directly by systems every frame — no getters,
 * no proxies, no allocation. `SCHEMA` is metadata the settings overlay builds
 * its widgets from, and `onChange` lets systems react to edits that need work
 * (rebuilding a render target, re-freezing a material) rather than just being
 * sampled next frame.
 */

function loadSurfaceTheme() {
    try {
        const v = localStorage.getItem("snowflow.surfaceTheme");
        return v === "sand" || v === "water" || v === "lava" || v === "elemental" ? v : "snow";
    } catch {
        return "snow";
    }
}

/** @type {Record<string, number|boolean|string>} */
export const S = {
    // --------------------------------------------------------------- surface
    /** Which map is loaded. Drives the terrain/spell/particle material branch
     *  plus a bundle of atmosphere defaults — see `SURFACE_THEMES` below. */
    surfaceTheme: loadSurfaceTheme(), // "snow" | "sand" | "water" | "lava" | "elemental"

    // ---------------------------------------------------------------- quality
    preset: "ultra",
    resolutionScale: 1.0,

    // ------------------------------------------------------------------- sun
    sunAzimuth: 118, // degrees, compass bearing of the sun
    // Low enough for long raking shadows, high enough that the beam still
    // carries real energy — below ~10 degrees the air mass eats so much of it
    // that the scene goes flat and sky-lit.
    sunElevation: 13.0,
    sunIntensity: 4.2,
    sunTempWarm: 1.0, // 0 = neutral white, 1 = full warm low-sun tint
    ambientIntensity: 1.0,
    ambientBlue: 1.0, // strength of the cool shadow shift

    // ------------------------------------------------------------- atmosphere
    fogDensity: 0.0072,
    fogHeightFalloff: 0.045,
    fogStart: 24,
    aerialStrength: 1.0,
    // Degrees. Drives sastrugi shear and dune orientation. Held 70-80 degrees
    // away from `sunAzimuth`: sastrugi ridges run along the wind, so when the
    // two align the sun rakes down every ridge, lights both flanks identically
    // and the fine structure reads as flat ground.
    windDirection: 42,
    windStrength: 1.0,
    /** Far-field mountain range on the skybox. */
    showMountains: true,
    /** Peak height of that range, metres. */
    mountainHeight: 2150,
    /** Strength of the volumetric shafts spilling past dune crests. */
    shaftStrength: 0.30,

    // ------------------------------------------------------------------- snow
    glintIntensity: 0.55,
    glintGrazing: 0.72, // how hard the grazing-angle gate bites
    sssStrength: 1.0,
    sssRadius: 1.0,
    detailNormalStrength: 1.0,
    macroHeightScale: 1.0,
    sastrugiStrength: 1.0,

    // ----------------------------------------------------------- deformation
    deformDepth: 1.0,
    deformBerm: 1.0,
    refillRate: 1.0,
    deformResolution: 2048,

    // ------------------------------------------------------------- snow-surf
    /** Height of the breaking wall thrown by a carve, as a multiple of 1.45 m. */
    wakeHeight: 1.0,
    /** Density of the plume shed off the wake's lip. */
    wakeSpray: 1.0,
    /** Screen-space speed streaks while surfing. */
    windStreaks: true,
    streakStrength: 1.0,

    // ---------------------------------------------------------------- spells
    /** Master toggle. Off cancels everything in flight and hides both meshes. */
    showSpells: true,
    /** Brightness of the dynamic lights the spells emit. */
    spellLight: 1.0,
    /** Density of the spray every spell throws. */
    spellSpray: 1.0,
    /**
     * Artistic scale on the water's absorption path — glacial melt at one end,
     * tap water at the other. The right value depends on the sun elevation, so
     * it is a slider rather than a constant.
     */
    waterDepthTint: 1.0,

    // ------------------------------------------------------------------ ocean
    waveHeight: 1.0,
    waveChoppiness: 1.0,
    waveSpeed: 1.0,

    // ------------------------------------------------------------------ post
    taa: true,
    ssr: true,
    dof: true,
    bloom: true,
    grain: true,
    sharpen: true,
    tonemap: "agx", // "agx" | "aces" | "none"
    // Measured, not guessed: sunlit snow here sits around 12 in linear, and at
    // this exposure it lands near AgX normalised 0.79, where the curve's slope
    // is 0.09 per stop. Higher exposures push it into the shoulder, where the
    // slope collapses and every lit slope resolves to the same flat white.
    exposure: 0.105,
    contrast: 1.14,
    bloomStrength: 0.22,
    grainStrength: 0.022,
    sharpenStrength: 0.55,

    // ------------------------------------------------------------ combat
    /** Local player's max health. Restored to this on respawn. */
    combatHpMax: 100,
    /** Seconds a knockout disables movement/casting before respawn. */
    combatKoDuration: 4.0,
    /** Metres of random offset applied to the origin respawn point, so
     *  several players respawning together don't stack. */
    combatRespawnRadius: 3.0,
    /** Sweep — damage and knockback speed (m/s) along the wave's travel direction. */
    combatSweepDamage: 12,
    combatSweepKnockback: 9,
    /** Ribbon — continuous damage per second of contact, plus a knockback burst on release. */
    combatRibbonDamagePerSec: 18,
    combatRibbonKnockback: 6,
    /** Bloom — a single high-damage hit with a strong launch. */
    combatBloomDamage: 34,
    combatBloomKnockback: 14,
    /** Crystallise — a single hit that freezes instead of knocking back. */
    combatCrystallizeDamage: 10,
    combatFreezeDuration: 2.5,
    /** Vortex — damage per second while caught in the column, plus a fling when it ends. */
    combatVortexDamagePerSec: 22,
    combatVortexFlingKnockback: 16,
    /** Tidal Ward (Water Sage) — no damage; knocks back and heals the caster. */
    combatWardKnockback: 10,
    combatWardHeal: 20,
    /** Gale Dash (Air Sage) — no damage; knockback only, in front of the caster. */
    combatDashKnockback: 8,
    /** Stone Spike (Earth Sage) — a single hit at the target point. */
    combatSpikeDamage: 26,
    combatSpikeKnockback: 12,
    /** Cinder Burst (Fire Sage) — a single hit in a ring around the caster. */
    combatCinderDamage: 20,
    combatCinderKnockback: 10,

    // --------------------------------------------------------------- systems
    showTerrain: true,
    showCharacter: true,
    showWake: true,
    showLightShafts: true,
    wireframe: false,
    freezeTime: false,

    // ----------------------------------------------------------------- debug
    debugView: "beauty", // beauty | deform | normals | depth | cascades | footprint | fineNormals
};

/**
 * Widget metadata. `t`: "f" float slider, "b" bool toggle, "e" enum.
 * @type {{group:string, items:Array<{k:string,l:string,t:string,min?:number,max?:number,step?:number,opts?:string[]}>}[]}
 */
export const SCHEMA = [
    {
        group: "Sun & Sky",
        items: [
            { k: "sunAzimuth", l: "Azimuth", t: "f", min: 0, max: 360, step: 1 },
            { k: "sunElevation", l: "Elevation", t: "f", min: 0.5, max: 45, step: 0.1 },
            { k: "sunIntensity", l: "Intensity", t: "f", min: 0, max: 10, step: 0.05 },
            { k: "sunTempWarm", l: "Warmth", t: "f", min: 0, max: 1, step: 0.01 },
            { k: "ambientIntensity", l: "Ambient", t: "f", min: 0, max: 3, step: 0.01 },
            { k: "ambientBlue", l: "Ambient blue", t: "f", min: 0, max: 2, step: 0.01 },
        ],
    },
    {
        group: "Atmosphere",
        items: [
            { k: "fogDensity", l: "Fog density", t: "f", min: 0, max: 0.03, step: 0.0001 },
            { k: "fogHeightFalloff", l: "Height falloff", t: "f", min: 0, max: 0.3, step: 0.001 },
            { k: "aerialStrength", l: "Aerial persp.", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "windDirection", l: "Wind dir", t: "f", min: 0, max: 360, step: 1 },
            { k: "windStrength", l: "Wind strength", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "showMountains", l: "Far range", t: "b" },
            { k: "mountainHeight", l: "Range height", t: "f", min: 0, max: 2500, step: 10 },
            { k: "showLightShafts", l: "Light shafts", t: "b" },
            { k: "shaftStrength", l: "Shaft amt", t: "f", min: 0, max: 2, step: 0.01 },
        ],
    },
    {
        group: "Surface",
        items: [
            { k: "glintIntensity", l: "Glint", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "glintGrazing", l: "Glint gate", t: "f", min: 0, max: 1, step: 0.01 },
            { k: "sssStrength", l: "SSS strength", t: "f", min: 0, max: 3, step: 0.01 },
            { k: "sssRadius", l: "SSS radius", t: "f", min: 0.1, max: 3, step: 0.01 },
            { k: "detailNormalStrength", l: "Detail normals", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "macroHeightScale", l: "Dune height", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "sastrugiStrength", l: "Ripples", t: "f", min: 0, max: 2, step: 0.01 },
        ],
    },
    {
        group: "Deformation",
        items: [
            { k: "deformDepth", l: "Depth", t: "f", min: 0, max: 3, step: 0.01 },
            { k: "deformBerm", l: "Berm mass", t: "f", min: 0, max: 3, step: 0.01 },
            { k: "refillRate", l: "Refill rate", t: "f", min: 0, max: 4, step: 0.01 },
        ],
    },
    {
        group: "Surface carve",
        items: [
            { k: "wakeHeight", l: "Wake height", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "wakeSpray", l: "Plume density", t: "f", min: 0, max: 2.5, step: 0.01 },
            { k: "windStreaks", l: "Speed streaks", t: "b" },
            { k: "streakStrength", l: "Streak amt", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "showWake", l: "Wake mesh", t: "b" },
        ],
    },
    {
        group: "Spells",
        items: [
            { k: "showSpells", l: "Spells", t: "b" },
            { k: "spellLight", l: "Spell light", t: "f", min: 0, max: 3, step: 0.01 },
            { k: "spellSpray", l: "Spell spray", t: "f", min: 0, max: 2.5, step: 0.01 },
            { k: "waterDepthTint", l: "Water depth", t: "f", min: 0, max: 3, step: 0.01 },
        ],
    },
    {
        group: "Ocean",
        items: [
            { k: "waveHeight", l: "Wave height", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "waveChoppiness", l: "Choppiness", t: "f", min: 0, max: 2, step: 0.01 },
            { k: "waveSpeed", l: "Wave speed", t: "f", min: 0, max: 2, step: 0.01 },
        ],
    },
    {
        group: "Post",
        items: [
            { k: "taa", l: "TAA", t: "b" },
            { k: "ssr", l: "SSR (reflect.)", t: "b" },
            { k: "dof", l: "Depth of field", t: "b" },
            { k: "bloom", l: "Bloom", t: "b" },
            { k: "grain", l: "Film grain", t: "b" },
            { k: "sharpen", l: "Sharpen", t: "b" },
            { k: "tonemap", l: "Tonemap", t: "e", opts: ["agx", "aces", "none"] },
            { k: "exposure", l: "Exposure", t: "f", min: 0.01, max: 0.6, step: 0.005 },
            { k: "contrast", l: "Contrast", t: "f", min: 0.5, max: 2, step: 0.01 },
            { k: "bloomStrength", l: "Bloom amt", t: "f", min: 0, max: 1, step: 0.005 },
            { k: "grainStrength", l: "Grain amt", t: "f", min: 0, max: 0.1, step: 0.001 },
            { k: "sharpenStrength", l: "Sharpen amt", t: "f", min: 0, max: 1, step: 0.01 },
        ],
    },
    {
        group: "Combat",
        items: [
            { k: "combatHpMax", l: "Max HP", t: "f", min: 20, max: 300, step: 5 },
            { k: "combatKoDuration", l: "KO duration", t: "f", min: 1, max: 10, step: 0.5 },
            { k: "combatRespawnRadius", l: "Respawn spread", t: "f", min: 0, max: 10, step: 0.5 },
            { k: "combatSweepDamage", l: "Sweep dmg", t: "f", min: 0, max: 60, step: 1 },
            { k: "combatSweepKnockback", l: "Sweep knock", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatRibbonDamagePerSec", l: "Ribbon dmg/s", t: "f", min: 0, max: 60, step: 1 },
            { k: "combatRibbonKnockback", l: "Ribbon knock", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatBloomDamage", l: "Bloom dmg", t: "f", min: 0, max: 100, step: 1 },
            { k: "combatBloomKnockback", l: "Bloom knock", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatCrystallizeDamage", l: "Crystallise dmg", t: "f", min: 0, max: 60, step: 1 },
            { k: "combatFreezeDuration", l: "Freeze duration", t: "f", min: 0, max: 8, step: 0.5 },
            { k: "combatVortexDamagePerSec", l: "Vortex dmg/s", t: "f", min: 0, max: 60, step: 1 },
            { k: "combatVortexFlingKnockback", l: "Vortex fling", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatWardKnockback", l: "Ward knock", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatWardHeal", l: "Ward heal", t: "f", min: 0, max: 60, step: 1 },
            { k: "combatDashKnockback", l: "Dash knock", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatSpikeDamage", l: "Spike dmg", t: "f", min: 0, max: 100, step: 1 },
            { k: "combatSpikeKnockback", l: "Spike knock", t: "f", min: 0, max: 30, step: 0.5 },
            { k: "combatCinderDamage", l: "Cinder dmg", t: "f", min: 0, max: 100, step: 1 },
            { k: "combatCinderKnockback", l: "Cinder knock", t: "f", min: 0, max: 30, step: 0.5 },
        ],
    },
    {
        group: "Systems",
        items: [
            { k: "showTerrain", l: "Terrain", t: "b" },
            { k: "showCharacter", l: "Character", t: "b" },
            { k: "wireframe", l: "Wireframe", t: "b" },
            { k: "freezeTime", l: "Freeze time", t: "b" },
            { k: "resolutionScale", l: "Resolution", t: "f", min: 0.5, max: 1.5, step: 0.05 },
            {
                k: "debugView", l: "Debug view", t: "e",
                opts: ["beauty", "deform", "normals", "depth", "cascades", "footprint",
                       "fineNormals", "shadow", "ndotl", "shadowMap", "albedo"],
            },
        ],
    },
];

/** Quality presets. Only the keys that differ from `ultra` need listing. */
export const PRESETS = {
    ultra: {},
    high: { deformResolution: 2048, resolutionScale: 1.0, ssr: true, dof: true },
    balanced: {
        deformResolution: 1024, resolutionScale: 0.85,
        ssr: false, dof: false,
    },
};

/**
 * Per-map defaults, applied on top of whatever is already set — the same
 * mechanism `PRESETS` uses for quality tiers. Only the keys a theme actually
 * wants to move need listing; everything else carries over from snow's
 * defaults above.
 */
export const SURFACE_THEMES = {
    snow: {},
    sand: {
        // Golden Sahara: high, warm sun rather than snow's low raking one.
        sunElevation: 32, sunIntensity: 5.4, sunTempWarm: 0.5,
        // Sand throws almost none of snow's cool blue shadow cast.
        ambientBlue: 0.25,
        // A low, dense heat-haze layer rather than clean cold air.
        fogDensity: 0.011, fogHeightFalloff: 0.02,
        // Distant sandstone mesas, not a 2 km alpine range.
        mountainHeight: 900,
        // Sparse mica sparkle rather than snow's ice-crystal glints, and
        // sand has none of snow's millimetre-scale subsurface scatter.
        glintIntensity: 0.28, glintGrazing: 0.6, sssStrength: 0.08,
        // Flatter macro dunes, finer wind-rippled micro-relief.
        macroHeightScale: 0.85, sastrugiStrength: 1.3,
        // A dust plume carries far less mass than thrown powder.
        wakeSpray: 0.65,
        // Sand's albedo sits well below snow's near-white, so it needs more
        // exposure and less contrast to read at the same mid-tone.
        exposure: 0.14, contrast: 1.05, bloomStrength: 0.10,
    },
    water: {
        sunElevation: 38, sunIntensity: 4.6, sunTempWarm: 0.15,
        ambientBlue: 1.3,
        fogDensity: 0.004, fogHeightFalloff: 0.03,
        showMountains: false,
        glintIntensity: 1.1, glintGrazing: 0.5, sssStrength: 0.15,
        exposure: 0.11, contrast: 1.1, bloomStrength: 0.16,
    },
    lava: {
        // A low, ember-warm sun competing with airborne ash rather than
        // clean daylight — nothing here throws snow's cool blue shadow.
        sunElevation: 22, sunIntensity: 3.6, sunTempWarm: 1.0,
        ambientBlue: 0.05,
        // A thick, low haze layer, denser than sand's.
        fogDensity: 0.014, fogHeightFalloff: 0.028,
        // Volcanic peaks, lower than snow's alpine range.
        mountainHeight: 1400,
        // No ice-crystal glint and no subsurface scatter — the ground is
        // scorched rock, not anything translucent.
        glintIntensity: 0.18, glintGrazing: 0.55, sssStrength: 0.0,
        macroHeightScale: 0.9, sastrugiStrength: 1.1,
        // Ash carries more visible mass than sand's dust.
        wakeSpray: 0.8,
        // Dark basalt sits well below even sand's albedo, and the embers in
        // it want a hotter bloom.
        exposure: 0.10, contrast: 1.2, bloomStrength: 0.30,
    },
    // The one map that isn't a single material — snow, sand and lava sit
    // side by side around a lake at the centre (see `terrain/biome.js`), so
    // the atmosphere is a deliberately temperate middle ground rather than
    // any one biome's extreme, and every other biome still reads as itself
    // under it.
    elemental: {
        sunElevation: 26, sunIntensity: 4.4, sunTempWarm: 0.55,
        ambientBlue: 0.7,
        fogDensity: 0.007, fogHeightFalloff: 0.035,
        mountainHeight: 1700,
        glintIntensity: 0.5, glintGrazing: 0.65, sssStrength: 0.4,
        macroHeightScale: 1.0, sastrugiStrength: 1.0,
        wakeSpray: 0.85,
        exposure: 0.115, contrast: 1.1, bloomStrength: 0.18,
    },
};

/** @type {Map<string, Set<(v:any, k:string) => void>>} */
const listeners = new Map();

/**
 * Subscribe to a settings key. Returns an unsubscribe function.
 * @param {string|string[]} keys
 * @param {(v:any, k:string) => void} fn
 */
export function onChange(keys, fn) {
    const list = typeof keys === "string" ? [keys] : keys;
    for (let i = 0; i < list.length; i++) {
        let set = listeners.get(list[i]);
        if (!set) {
            set = new Set();
            listeners.set(list[i], set);
        }
        set.add(fn);
    }
    return () => {
        for (let i = 0; i < list.length; i++) listeners.get(list[i])?.delete(fn);
    };
}

/**
 * Write a settings value and notify subscribers. Never called from the render
 * loop — only from the overlay and preset application.
 * @param {string} k
 * @param {number|boolean|string} v
 */
export function set(k, v) {
    if (S[k] === v) return;
    S[k] = v;
    const set_ = listeners.get(k);
    if (set_) for (const fn of set_) fn(v, k);
}

/** @param {keyof typeof PRESETS} name */
export function applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    S.preset = name;
    for (const k in p) set(k, p[k]);
}

/** @param {keyof typeof SURFACE_THEMES} name */
export function applyTheme(name) {
    const p = SURFACE_THEMES[name];
    if (!p) return;
    S.surfaceTheme = name;
    for (const k in p) set(k, p[k]);
}
