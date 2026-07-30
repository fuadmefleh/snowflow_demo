/**
 * The elemental map's lake — rendering only. Grounding/wading queries for it
 * live on `Terrain` itself (see `terrain.js`'s lake-aware `heightAt` etc.),
 * mirroring the same split `Ocean`/`OceanField` use, just without a second
 * class: this patch is small and fixed, so there is no LOD or camera-follow
 * math to separate out.
 *
 * A small fixed square mesh, not a clipmap: the lake never moves and never
 * needs to reach past its own shoreline, so — unlike the whole-map ocean —
 * there is nothing here that has to follow the camera.
 */
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Vector4 } from "@babylonjs/core/Maths/math.vector";
import { S } from "../core/settings.js";
import { CASCADE_COUNT } from "../render/shadows.js";
import { LAKE_CENTER, LAKE_RADIUS } from "./biome.js";
import { whenReady, bindMatrixArray } from "../core/gpuUtil.js";

/** Metres of mesh beyond the lake's own radius, so the shore foam and the
 *  circular discard both have real geometry to land on. */
const MARGIN = 15;
/** Quads per side. Cheap: undersamples the finest (~1.8 m, ~7 mm) wave term,
 *  which is too small to see the aliasing in anyway. */
const SEGMENTS = 64;

const _splits = new Vector4();

export class LakePatch {
    /**
     * @param {import("@babylonjs/core/scene").Scene} scene
     * @param {import("../render/sky.js").Sky} sky
     * @param {import("../render/shadows.js").ShadowSystem} shadows
     * @param {number} waterLevel world-space Y the still surface sits at
     */
    constructor(scene, sky, shadows, waterLevel) {
        this.scene = scene;
        this.sky = sky;
        this.shadows = shadows;
        this.waterLevel = waterLevel;
        this.time = 0;

        this.mesh = this._buildMesh(scene);
        this.mesh.renderingGroupId = 1;
        this.material = this._makeMaterial();
        this.mesh.material = this.material;
    }

    _buildMesh(scene) {
        const half = LAKE_RADIUS + MARGIN;
        const seg = SEGMENTS;
        const stride = seg + 1;
        const pos = new Float32Array(stride * stride * 3);
        for (let j = 0; j <= seg; j++) {
            const z = LAKE_CENTER.z + (j / seg - 0.5) * half * 2;
            for (let i = 0; i <= seg; i++) {
                const x = LAKE_CENTER.x + (i / seg - 0.5) * half * 2;
                const o = (j * stride + i) * 3;
                pos[o] = x;
                pos[o + 1] = 0; // the vertex shader displaces every Y itself
                pos[o + 2] = z;
            }
        }
        const idx = [];
        for (let j = 0; j < seg; j++) {
            for (let i = 0; i < seg; i++) {
                const a = j * stride + i;
                const b = a + 1;
                const c = a + stride;
                const d = c + 1;
                idx.push(a, b, d, a, d, c);
            }
        }

        const mesh = new Mesh("lake", scene);
        const vd = new VertexData();
        vd.positions = pos;
        vd.indices = new Uint32Array(idx);
        vd.applyToMesh(mesh, false);

        // The vertex shader moves every position by a live wave height and by
        // `waterLevel` (set once at construction, itself well outside
        // whatever bounding box these raw Y=0 positions imply) — same
        // reasoning as the clipmap meshes for disabling frustum culling by
        // real bounds.
        mesh.alwaysSelectAsActiveMesh = true;
        mesh.isPickable = false;
        mesh.freezeWorldMatrix();
        mesh.doNotSyncBoundingInfo = true;
        return mesh;
    }

    _makeMaterial() {
        const mat = new ShaderMaterial(
            "lake", this.scene, { vertex: "lake", fragment: "lake" },
            {
                attributes: ["position"],
                uniforms: [
                    "viewProjection", "cameraPos",
                    "time", "windAngle", "waveAmp", "waveSpeed", "waveChoppiness", "waterLevel",
                    "sunDir", "sunRadiance", "shR",
                    "cascadeMatrices", "cascadeSplits", "cascadeParams",
                    "shadowTexel", "shadowSoftness", "shadowBias",
                    "fogDensity", "fogHeightFalloff", "fogStart", "aerialStrength",
                    "ambientIntensity",
                ],
                samplers: ["skyLUT", "cascade0", "cascade1", "cascade2"],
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
     * @param {import("@babylonjs/core/Maths/math.vector").Vector3} cameraPos
     * @param {number} dt
     */
    update(cameraPos, dt) {
        this.time += dt;
        const windAngle = (S.windDirection * Math.PI) / 180;
        const sh = this.shadows;

        const m = this.material;
        m.setVector3("cameraPos", cameraPos);
        m.setFloat("time", this.time);
        m.setFloat("windAngle", windAngle);
        m.setFloat("waveAmp", S.waveHeight);
        m.setFloat("waveSpeed", S.waveSpeed);
        m.setFloat("waveChoppiness", S.waveChoppiness);
        m.setFloat("waterLevel", this.waterLevel);

        m.setVector3("sunDir", this.sky.sunDir);
        m.setColor3("sunRadiance", this.sky.sunRadiance);
        m.setArray4("shR", this.sky.sh);

        bindMatrixArray(m, "cascadeMatrices", sh.matrixData);
        _splits.set(sh.splits[0], sh.splits[1], sh.splits[2], sh.splits[3]);
        m.setVector4("cascadeSplits", _splits);
        m.setArray4("cascadeParams", sh.paramData);
        m.setFloat("shadowTexel", sh.texelSize);
        m.setFloat("shadowSoftness", 1.6);
        m.setFloat("shadowBias", 0.03);

        m.setFloat("fogDensity", S.fogDensity);
        m.setFloat("fogHeightFalloff", S.fogHeightFalloff);
        m.setFloat("fogStart", S.fogStart);
        m.setFloat("aerialStrength", S.aerialStrength);
        m.setFloat("ambientIntensity", S.ambientIntensity);
    }

    async warmUp() {
        await whenReady(this.material, "lake material", [this.mesh, false]);
    }

    dispose() {
        this.mesh.dispose();
        this.material.dispose();
    }
}
