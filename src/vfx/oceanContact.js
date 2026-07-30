/**
 * Where the character meets the shoal — this map's equivalent of
 * `SnowContact`. Two jobs:
 *
 *   splashes   reuses the pooled `SprayField` the same way `SnowContact`'s
 *              footfall kick does on the other two maps, just throwing
 *              droplets instead of snow. Two triggers: a small burst per
 *              footfall while wading, and a bigger one crossing an island's
 *              shore line in either direction.
 *   marks      writes into `character.terrain.deform` — the same
 *              `DeformationField` the land maps use — so wading and the
 *              surf carve actually disturb the sandy bed (shading only, no
 *              geometry: see the note on `Ocean.deform`). Sweep/Ribbon/
 *              Bloom/Vortex already write here too, unconditionally.
 *
 * Both read state `controller.js` already produces; `footfall` fires only
 * when `stepping` is true, which is already false while surfing (see
 * `_gait`), so the footfall writers never double up against the surf ones.
 */

/** Boot geometry, metres — same footprint shape as `SnowContact`'s. */
const BOOT_WIDTH = 0.10;
const BOOT_ELONG = 1.7;
/** Surf groove geometry, metres — same shape, shallower cut (see `_surf`). */
const SURF_WIDTH = 0.30;
const SURF_ELONG = 2.6;

export class OceanContact {
    /**
     * @param {import("../character/controller.js").CharacterController} character
     * @param {import("./particles.js").SprayField} [spray]
     */
    constructor(character, spray) {
        this.character = character;
        this.spray = spray || null;
        this._wasInWater = character.inWater;
        this._prevX = character.position.x;
        this._prevZ = character.position.z;
    }

    /** @param {number} dt seconds */
    update(dt) {
        const c = this.character;
        const sp = this.spray;

        const dx = c.position.x - this._prevX;
        const dz = c.position.z - this._prevZ;
        const moved = Math.hypot(dx, dz);
        this._prevX = c.position.x;
        this._prevZ = c.position.z;

        if (c.inWater) {
            if (c.surf > 0.02) this._surfMark(moved);
            if (c.surf < 0.98) this._wadeMark(moved);
        }

        if (!sp) return;

        if (c.inWater !== this._wasInWater) {
            this._splash(c.position, c.inWater ? 14 : 8, 0.55, 1);
            this._wasInWater = c.inWater;
        }

        if (c.inWater && c.footfall) {
            this._splash(c.footPos, 2 + Math.round(c.footImpact * 3), 0.10, 0.4);
            this._footMark();
        }
    }

    /**
     * One boot print per plant — same shape `SnowContact`'s does, cut much
     * shallower: a print in a few centimetres of water over sand is a dimple
     * in wet grains, not a 13-27cm boot-shaped pit in unpacked snow.
     */
    _footMark() {
        const c = this.character;
        const f = c.terrain.deform;
        const impact = Math.min(1.3, 0.35 + c.speed / 5.4);
        f.brush(
            c.footPos.x, c.footPos.z,
            BOOT_WIDTH,
            0.045 + 0.035 * impact, // depth
            0.03 + 0.025 * impact,  // berm
            0.9,                    // compression: trodden wet sand is dense
            0,                      // no ice — Freeze uses its own IcePatches
            c.facing,
            BOOT_ELONG,
            1.0
        );
    }

    /** Shallow continuous scuff under a wading character, linking footprints
     *  into a trail the same way `SnowContact._walk` does on land. */
    _wadeMark(moved) {
        const c = this.character;
        if (c.speed < 0.25) return;
        const f = c.terrain.deform;
        const k = Math.min(moved, 0.35);
        f.brush(
            c.position.x, c.position.z,
            0.22,
            0.06 * k, 0.07 * k, 0.8 * k,
            0,
            c.facing, 1.5, 0.85
        );
    }

    /**
     * The surf wake's mark on the bed: the groove the board cuts plus two
     * berms weighted by the carve, mirroring `SnowContact._surf` exactly
     * except the depth/compression terms are cut to ~70% — sand packs
     * differently than snow, and this is meant to read as a scoured trail in
     * a shallow bed, not the deep trench a snow run leaves.
     */
    _surfMark(moved) {
        const c = this.character;
        const f = c.terrain.deform;
        const s = c.surf;

        const speedK = Math.min(1, c.speed / 6);
        if (speedK < 0.05) return;

        const k = Math.min(moved, 0.6) * s * speedK;
        if (k <= 0) return;

        const fast = Math.min(1, Math.max(0, c.speed - 6) / 12);
        const yaw = c.facing;
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);

        const lean = c.carve;
        const gx = c.position.x + rx * lean * 0.12;
        const gz = c.position.z + rz * lean * 0.12;

        f.brush(
            gx, gz,
            SURF_WIDTH * (1 + 0.35 * fast),
            0.85 * k, 0.21 * k, 2.8 * k,
            0,
            yaw, SURF_ELONG, 0.55
        );

        const outside = Math.min(1, Math.abs(lean));
        const sideL = 0.5 + lean * 0.5;
        const sideR = 0.5 - lean * 0.5;
        const off = SURF_WIDTH * (1.5 + 0.5 * fast);
        const throwK = 0.75 * k * (0.55 + 0.9 * outside) * (1 + 0.5 * fast) * 0.7;

        f.brush(
            c.position.x - rx * off, c.position.z - rz * off,
            SURF_WIDTH * 0.95,
            0, throwK * sideL * 2.0, 0, 0,
            yaw, SURF_ELONG * 0.8, 1.0
        );
        f.brush(
            c.position.x + rx * off, c.position.z + rz * off,
            SURF_WIDTH * 0.95,
            0, throwK * sideR * 2.0, 0, 0,
            yaw, SURF_ELONG * 0.8, 1.0
        );
    }

    /**
     * A burst of droplets kicked outward and up from `origin`, then falling
     * back under gravity like any other thrown grain.
     * @param {{x:number,y:number,z:number}} origin
     * @param {number} count
     * @param {number} spread metres, radius droplets are seeded within
     * @param {number} kick velocity scale, 1 = full entry-splash strength
     */
    _splash(origin, count, spread, kick) {
        const c = this.character;
        for (let i = 0; i < count; i++) {
            const a = Math.random() * Math.PI * 2;
            const r = Math.random() * spread;
            this.spray.emit(
                origin.x + Math.cos(a) * r,
                c.groundY + 0.03,
                origin.z + Math.sin(a) * r,
                Math.cos(a) * (0.6 + Math.random() * 1.2) * kick,
                (1.0 + Math.random() * 1.6) * kick,
                Math.sin(a) * (0.6 + Math.random() * 1.2) * kick,
                0.015 + Math.random() * 0.025,
                0.4 + Math.random() * 0.4,
                1,
                2.6
            );
        }
    }
}
