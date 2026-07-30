/**
 * The water map's world object — same public shape as `Terrain`
 * (`heightAt`, `normalAt`, `isLand`, `mesh`, `material`, `update`,
 * `makePrepassMaterial`, `dispose`) so everything downstream that was
 * written against `Terrain` (the character controller, the camera rig's
 * ground probe) works against this unchanged.
 */
import { Vector2, Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { buildClipmapMesh, BASE_SPACING, GRID_HALF_N } from "./clipmapMesh.js";
import { OceanField } from "./oceanField.js";
import { DeformationField } from "./deformation.js";
import { IcePatches } from "../spells/icePatches.js";
import { S } from "../core/settings.js";
import { CASCADE_COUNT } from "../render/shadows.js";
import { SPELL_LIGHT_UNIFORMS } from "../spells/spellLights.js";
import { whenReady, bindMatrixArray } from "../core/gpuUtil.js";

const _lod = new Vector2();
const _splits = new Vector4();

export class Ocean {
    /**
     * @param {import("@babylonjs/core/scene").Scene} scene
     * @param {import("../render/sky.js").Sky} sky
     * @param {import("../render/shadows.js").ShadowSystem} shadows
     */
    constructor(scene, sky, shadows) {
        this.scene = scene;
        this.sky = sky;
        this.shadows = shadows;

        this.field = new OceanField();
        this.icePatches = new IcePatches();
        this.mesh = buildClipmapMesh(scene);
        this.material = this._makeMaterial();
        this.mesh.material = this.material;

        // The same state buffer land uses. Sweep, Ribbon, Bloom, and Vortex
        // (src/spells/*.js) already call `ctx.deform.brush(...)`
        // unconditionally as a secondary "disturb the ground" detail
        // alongside their main WaterBody-bending effect, so a real field here
        // gets their marks on the shallow bed for free. `OceanContact`
        // (vfx/oceanContact.js) is this map's footfall/wake writer, the
        // equivalent of `SnowContact` on land. No geometry displacement:
        // unlike the land clipmap, this mesh has no baked height texture to
        // add a depression into, so the buffer only feeds the fragment
        // shader's shading normal and albedo (see `deformState` in
        // lib/deform.wgsl) — marks, not depth.
        this.deform = new DeformationField(scene);
        this._boundDeform = null;

        shadows.registerCaster(this.mesh, (c) => this._makeDepthMaterial(c));
        this.setDeformTexture(this.deform.texture);
    }

    _makeMaterial() {
        const mat = new ShaderMaterial(
            "ocean", this.scene, { vertex: "ocean", fragment: "ocean" },
            {
                attributes: ["position"],
                uniforms: [
                    "viewProjection", "cameraPos", "lodCenter", "baseSpacing", "gridHalfN",
                    "time", "windAngle", "waveAmp", "waveSpeed", "waveChoppiness",
                    "sunDir", "sunRadiance", "shR",
                    "cascadeMatrices", "cascadeSplits", "cascadeParams",
                    "shadowTexel", "shadowSoftness", "shadowBias",
                    "fogDensity", "fogHeightFalloff", "fogStart", "aerialStrength",
                    "ambientIntensity", "glintIntensity", "glintGrazing", "icePatchData",
                    "deformCenter", "deformSize", "deformTexel", "deformDepthScale",
                    ...SPELL_LIGHT_UNIFORMS,
                ],
                samplers: ["skyLUT", "cascade0", "cascade1", "cascade2", "deformTex"],
                shaderLanguage: ShaderLanguage.WGSL,
            }
        );
        mat.backFaceCulling = true;
        mat.setTexture("skyLUT", this.sky.lut);
        for (let i = 0; i < CASCADE_COUNT; i++) {
            mat.setTexture("cascade" + i, this.shadows.maps[i]);
        }
        return mat;
    }

    /**
     * Point the beauty material at a deformation target. Called once per
     * ping-pong flip. Only the beauty material needs it — unlike land, the
     * depth prepass and shadow casters describe geometry that never moves
     * here, so they have nothing to rebind.
     * @param {import("@babylonjs/core/Materials/Textures/texture").Texture} tex
     */
    setDeformTexture(tex) {
        this._boundDeform = tex;
        this.material.setTexture("deformTex", tex);
    }

    /**
     * The camera-space depth prepass material. See `Terrain.makePrepassMaterial`
     * for why this is registered with the prepass rather than the shadow
     * system: it takes `viewProjection`, which Babylon binds from the active
     * camera and which by then carries this frame's temporal jitter.
     */
    makePrepassMaterial() {
        const mat = new ShaderMaterial(
            "oceanPrepass", this.scene, { vertex: "oceanPrepass", fragment: "oceanPrepass" },
            {
                attributes: ["position"],
                uniforms: [
                    "viewProjection", "lodCenter", "baseSpacing", "gridHalfN",
                    "time", "windAngle", "waveAmp", "waveSpeed",
                ],
                shaderLanguage: ShaderLanguage.WGSL,
            }
        );
        mat.backFaceCulling = false;
        this.prepassMat = mat;
        return mat;
    }

    _makeDepthMaterial(cascade) {
        const mat = new ShaderMaterial(
            "oceanDepth" + cascade, this.scene, { vertex: "oceanDepth", fragment: "oceanDepth" },
            {
                attributes: ["position"],
                uniforms: [
                    "lightViewProjection", "lodCenter", "baseSpacing", "gridHalfN",
                    "time", "windAngle", "waveAmp", "waveSpeed",
                ],
                shaderLanguage: ShaderLanguage.WGSL,
                // Forces a distinct Effect per cascade, so each can carry its
                // own light matrix without mid-frame uniform swapping — same
                // reasoning as `Terrain._makeDepthMaterial`'s `SNOW_CASCADE`.
                defines: ["OCEAN_CASCADE " + cascade],
            }
        );
        mat.backFaceCulling = false;
        if (!this._depthMats) this._depthMats = [];
        this._depthMats.push(mat);
        return mat;
    }

    /**
     * Force every ocean pipeline to compile. Called behind the loading screen
     * so the first rendered frame never pays a compile.
     */
    async warmUp() {
        await this.deform.warmUp();
        this.setDeformTexture(this.deform.texture);
        await whenReady(this.material, "ocean material", [this.mesh, false]);
        if (this.prepassMat) await whenReady(this.prepassMat, "ocean prepass", [this.mesh, false]);
        if (this._depthMats) {
            for (let i = 0; i < this._depthMats.length; i++) {
                await whenReady(this._depthMats[i], "oceanDepth" + i, [this.mesh, false]);
            }
        }
    }

    /** @param {number} x @param {number} z */
    heightAt(x, z) {
        const iceWeight = this.icePatches.weightAt(x, z);
        if (iceWeight > 0.001) {
            // Flat: a frozen patch doesn't carry the open water's chop.
            const waveY = this.field.heightAt(x, z);
            return waveY * (1 - iceWeight) + this._iceLevel(x, z) * iceWeight;
        }
        return this.field.heightAt(x, z);
    }

    /** The still-water level under a patch, ignoring chop (islands aside). */
    _iceLevel(x, z) {
        return this.field.isLand(x, z) ? this.field.heightAt(x, z) : 0;
    }

    /** @param {number} x @param {number} z @param {Vector3} out */
    normalAt(x, z, out) {
        if (this.icePatches.weightAt(x, z) > 0.001) {
            out.set(0, 1, 0); // flat and standable
            return out;
        }
        return this.field.normalAt(x, z, out);
    }

    /** @param {number} x @param {number} z */
    isLand(x, z) {
        return this.field.isLand(x, z) || this.icePatches.weightAt(x, z) > 0.5;
    }

    /**
     * Advance the wave clock and push this frame's uniforms.
     * @param {Vector3} cameraPos
     * @param {{x:number, z:number}} focus world position the clipmap follows
     * @param {number} dt seconds
     */
    update(cameraPos, focus, dt) {
        const windAngle = (S.windDirection * Math.PI) / 180;
        this.field.update(dt, windAngle, S.waveHeight, S.waveSpeed);
        this.icePatches.update(dt);

        // Simulate before binding, same as `Terrain.update` — the material
        // must sample the target written *this* frame, not last frame's.
        const deformTex = this.deform.update(dt, focus);
        if (deformTex !== this._boundDeform) {
            this.setDeformTexture(deformTex);
        }

        const m = this.material;
        _lod.set(focus.x, focus.z);
        m.setVector3("cameraPos", cameraPos);
        m.setVector2("lodCenter", _lod);
        m.setFloat("baseSpacing", BASE_SPACING);
        m.setFloat("gridHalfN", GRID_HALF_N);
        m.setFloat("time", this.field.time);
        m.setFloat("windAngle", windAngle);
        m.setFloat("waveAmp", S.waveHeight);
        m.setFloat("waveSpeed", S.waveSpeed);
        m.setFloat("waveChoppiness", S.waveChoppiness);

        m.setVector3("sunDir", this.sky.sunDir);
        m.setColor3("sunRadiance", this.sky.sunRadiance);
        m.setArray4("shR", this.sky.sh);

        bindMatrixArray(m, "cascadeMatrices", this.shadows.matrixData);
        _splits.set(
            this.shadows.splits[0], this.shadows.splits[1],
            this.shadows.splits[2], this.shadows.splits[3]
        );
        m.setVector4("cascadeSplits", _splits);
        m.setArray4("cascadeParams", this.shadows.paramData);
        m.setFloat("shadowTexel", this.shadows.texelSize);
        m.setFloat("shadowSoftness", 1.6);
        m.setFloat("shadowBias", 0.03);

        m.setFloat("fogDensity", S.fogDensity);
        m.setFloat("fogHeightFalloff", S.fogHeightFalloff);
        m.setFloat("fogStart", S.fogStart);
        m.setFloat("aerialStrength", S.aerialStrength);
        m.setFloat("ambientIntensity", S.ambientIntensity);
        m.setFloat("glintIntensity", S.glintIntensity);
        m.setFloat("glintGrazing", S.glintGrazing);

        m.setVector2("deformCenter", this.deform.center);
        m.setFloat("deformSize", this.deform.size);
        m.setFloat("deformTexel", this.deform.texel);
        m.setFloat("deformDepthScale", S.deformDepth);

        const ip = this.icePatches;
        const iceArr = [];
        for (let i = 0; i < 4; i++) {
            const alive = ip.age[i] < ip.life[i];
            iceArr.push(ip.x[i], ip.z[i], ip.radius[i], alive ? 1 - ip.age[i] / ip.life[i] : 0);
        }
        m.setArray4("icePatchData", iceArr);

        const pm = this.prepassMat;
        if (pm) {
            pm.setVector3("cameraPos", cameraPos);
            pm.setVector2("lodCenter", _lod);
            pm.setFloat("baseSpacing", BASE_SPACING);
            pm.setFloat("gridHalfN", GRID_HALF_N);
            pm.setFloat("time", this.field.time);
            pm.setFloat("windAngle", windAngle);
            pm.setFloat("waveAmp", S.waveHeight);
            pm.setFloat("waveSpeed", S.waveSpeed);
        }
        if (this._depthMats) {
            for (let i = 0; i < this._depthMats.length; i++) {
                const d = this._depthMats[i];
                d.setVector2("lodCenter", _lod);
                d.setFloat("baseSpacing", BASE_SPACING);
                d.setFloat("gridHalfN", GRID_HALF_N);
                d.setFloat("time", this.field.time);
                d.setFloat("windAngle", windAngle);
                d.setFloat("waveAmp", S.waveHeight);
                d.setFloat("waveSpeed", S.waveSpeed);
            }
        }
    }

    dispose() {
        this.mesh.dispose();
        this.material.dispose();
        this.deform.dispose();
    }
}
