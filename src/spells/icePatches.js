/**
 * A small fixed-size pool of standable "Freeze" ice patches on the water
 * map — the water map's equivalent of the ice/glaze channel the land maps'
 * deformation buffer carries, but as a tiny CPU-side list rather than a
 * texture, since there is no deformation buffer over open water.
 */
export const MAX_PATCHES = 4;

export class IcePatches {
    constructor() {
        this.x = new Float32Array(MAX_PATCHES);
        this.z = new Float32Array(MAX_PATCHES);
        this.radius = new Float32Array(MAX_PATCHES);
        this.life = new Float32Array(MAX_PATCHES);
        this.age = new Float32Array(MAX_PATCHES).fill(Infinity); // start all expired
        this._next = 0;
    }

    /** Plant (or replace the oldest) patch. */
    add(x, z, radius, life) {
        const i = this._next;
        this._next = (this._next + 1) % MAX_PATCHES;
        this.x[i] = x;
        this.z[i] = z;
        this.radius[i] = radius;
        this.life[i] = life;
        this.age[i] = 0;
    }

    update(dt) {
        for (let i = 0; i < MAX_PATCHES; i++) this.age[i] += dt;
    }

    /** @returns {number} 0..1 — 1 well inside a live patch, 0 outside all of them. */
    weightAt(x, z) {
        let w = 0;
        for (let i = 0; i < MAX_PATCHES; i++) {
            if (this.age[i] >= this.life[i]) continue;
            const d = Math.hypot(x - this.x[i], z - this.z[i]);
            const edge = Math.max(this.radius[i] * 0.25, 0.05);
            const t = 1 - Math.min(1, Math.max(0, (d - (this.radius[i] - edge)) / edge));
            // Fade the physical footing in step with the GPU-side visual fade
            // (`1 - age/life` in Ocean.update()'s icePatchData upload), so a
            // patch never goes invisible while still standing solid underfoot.
            const ageFalloff = 1 - this.age[i] / this.life[i];
            const wi = t * ageFalloff;
            if (wi > w) w = wi;
        }
        return w;
    }
}
