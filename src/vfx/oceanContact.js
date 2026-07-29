/**
 * Splash particles for the water map — reuses the pooled `SprayField` the
 * same way `SnowContact`'s footfall kick does on the other two maps, just
 * throwing droplets instead of snow.
 *
 * Two triggers, both driven off state `controller.js` already produces:
 *
 *   footfall     one small burst per plant while wading (`character.footfall`
 *                fires only when `stepping` is true, which is already false
 *                while surfing — see `_gait` — so this never double-fires
 *                against the board's own wake spray).
 *   land/water   a bigger burst the frame the character crosses the shore
 *                line of an island, in either direction.
 */

export class OceanContact {
    /**
     * @param {import("../character/controller.js").CharacterController} character
     * @param {import("./particles.js").SprayField} [spray]
     */
    constructor(character, spray) {
        this.character = character;
        this.spray = spray || null;
        this._wasInWater = character.inWater;
    }

    /** @param {number} dt seconds */
    update(dt) {
        const c = this.character;
        const sp = this.spray;
        if (!sp) return;

        if (c.inWater !== this._wasInWater) {
            this._splash(c.position, c.inWater ? 14 : 8, 0.55, 1);
            this._wasInWater = c.inWater;
        }

        if (c.inWater && c.footfall) {
            this._splash(c.footPos, 2 + Math.round(c.footImpact * 3), 0.10, 0.4);
        }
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
