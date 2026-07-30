// A shallow shoal, not open ocean: what's underfoot reads as a sunlit
// sand/snow bed seen through a thin, moving skin of water, Fresnel-mixed
// against the sky, with sun glitter reusing the same `snowGlints` the land
// maps use for ice/mica sparkle and a foam band at wave crests and island
// shorelines. No seafloor mesh exists, so the floor's colour is blended in
// through a small fixed "apparent depth" via Beer-Lambert absorption rather
// than a true refracted seabed — the same simplification the crystal/wake
// shaders make about the surfaces behind them, aimed at a much shallower
// number than open water would use.
//
// The floor's palette is the real thing, though, not an approximation of it:
// `terrainMaterial` (lib/shading.wgsl) is the same function `snow.fragment.wgsl`
// calls for the land maps, and `deformState` (lib/deform.wgsl) is the same
// terrain-state-buffer read — `Ocean.deform` is a real `DeformationField` now,
// not the no-op stub it used to be, so wading and the surf carve leave the
// same compression/loose-mass marks in this bed that they leave in snow.

#include<snowNoise>
#include<snowDeform>
#include<snowShading>
#include<snowSpellLights>
#include<snowAtmosphere>
#include<snowOceanSurface>

varying vWorld: vec3f;
varying vViewDist: f32;

var skyLUT: texture_2d<f32>;
var skyLUTSampler: sampler;
var cascade0: texture_2d<f32>;
var cascade0Sampler: sampler;
var cascade1: texture_2d<f32>;
var cascade1Sampler: sampler;
var cascade2: texture_2d<f32>;
var cascade2Sampler: sampler;
var deformTex: texture_2d<f32>;
var deformTexSampler: sampler;

uniform cameraPos: vec3f;
uniform sunDir: vec3f;
uniform sunRadiance: vec3f;
uniform shR: array<vec4f, 9>;

uniform cascadeMatrices: array<mat4x4f, 3>;
uniform cascadeSplits: vec4f;
uniform cascadeParams: array<vec4f, 3>;
uniform shadowTexel: f32;
uniform shadowSoftness: f32;
uniform shadowBias: f32;

uniform fogDensity: f32;
uniform fogHeightFalloff: f32;
uniform fogStart: f32;
uniform aerialStrength: f32;
uniform ambientIntensity: f32;
uniform glintIntensity: f32;
uniform glintGrazing: f32;
uniform icePatchData: array<vec4f, 4>; // xyz = (x, z, radius), w = weight (0 = inactive)

uniform deformCenter: vec2f;
uniform deformSize: f32;
uniform deformTexel: f32;
uniform deformDepthScale: f32;

uniform time: f32;
uniform windAngle: f32;
uniform waveAmp: f32;
uniform waveSpeed: f32;

uniform spellLightPos: array<vec4f, 4>;
uniform spellLightCol: array<vec4f, 4>;
uniform spellLightCount: f32;

#include<snowShadowLookup>

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    let world = input.vWorld;
    let V = normalize(uniforms.cameraPos - world);
    let L = uniforms.sunDir;

    // World-space pixel footprint, taken unconditionally in uniform control
    // flow. `snowGlints` below sits behind an `if`, and WGSL forbids
    // `dpdx`/`dpdy` under non-uniform control flow — see the same note in
    // snow.fragment.wgsl, where the footprint is taken up front for exactly
    // this reason.
    let ddxW = dpdx(world);
    let ddyW = dpdy(world);
    let footprint = max(length(vec2f(length(ddxW.xz), length(ddyW.xz))), 1e-4);
    // The narrow axis, for the same reason `snow.fragment.wgsl` takes it: a
    // footprint or wake mark keyed off the averaged footprint changes shape
    // when the camera tilts, not just when the player moves.
    let footprintMin = max(min(length(ddxW.xz), length(ddyW.xz)), 1e-4);

    // Normal from a central difference of the same height function the mesh
    // is displaced by — same reconstruction, so shading agrees with geometry.
    let e = 0.6;
    let hx = oceanSurfaceHeight(world.x + e, world.z, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed)
           - oceanSurfaceHeight(world.x - e, world.z, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed);
    let hz = oceanSurfaceHeight(world.x, world.z + e, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed)
           - oceanSurfaceHeight(world.x, world.z - e, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed);
    // The wave slope, plus whatever the terrain state buffer adds — footfalls
    // and the surf carve leave a dimple in the shading normal here exactly the
    // way they leave one in the snow, via the same shared read
    // (`deformState`, lib/deform.wgsl). No geometry displacement: this mesh
    // has no baked height texture for a mark to actually sink into, so the
    // buffer only ever perturbs shading, never the silhouette.
    var slope = vec2f(hx / (2.0 * e), hz / (2.0 * e));
    let ds = deformState(
        deformTex, deformTexSampler, world.xz,
        uniforms.deformCenter, uniforms.deformSize, uniforms.deformTexel,
        uniforms.deformDepthScale, footprintMin
    );
    slope += vec2f(ds.gradX, ds.gradZ);
    let N = normalFromGradient(slope);

    let bump = oceanIslandBump(world.x, world.z);
    // `smoothstep` is spec-undefined when edge0 > edge1 (see the note in
    // lib/atmosphere.wgsl), so this is built as the complement of an
    // ascending edge rather than a descending one.
    let land = 1.0 - smoothstep(0.5, 3.0, bump); // 1 = open water, 0 = solid island

    var iceWeight = 0.0;
    for (var i = 0; i < 4; i++) {
        let p = uniforms.icePatchData[i];
        if (p.w > 0.001) {
            let d = distance(world.xz, p.xy);
            let edge = max(p.z * 0.25, 0.05);
            let t = clamp(1.0 - (d - (p.z - edge)) / edge, 0.0, 1.0);
            iceWeight = max(iceWeight, t * p.w);
        }
    }

    let NdotL = dot(N, L);
    let NdotV = clamp(dot(N, V), 1e-4, 1.0);
    let noiseRot = ign(input.position.xy) * 6.28318530718;
    let shadow = sunShadow(world, N, input.vViewDist, noiseRot);

    let sun = uniforms.sunRadiance;
    const INV_PI: f32 = 0.31830988618;

    // ---- island rock -------------------------------------------------------
    // Reuses the land maps' sandstone-ish palette rather than a third rock
    // material — islands are small and mostly seen from a distance or while
    // standing on them, not a focal surface the way the beach/ground is.
    let rockGrain = noise2(world.xz * 2.1) * 0.5 + 0.5;
    let rockCol = mix(vec3f(0.28, 0.24, 0.18), vec3f(0.42, 0.36, 0.26), rockGrain);
    let rockDiff = wrapDiffuse(NdotL, 0.2);
    var rockColor = rockCol * INV_PI * sun * rockDiff * shadow;
    rockColor += rockCol * INV_PI * shIrradiance(N, uniforms.shR) * uniforms.ambientIntensity;

    // ---- shallow floor -------------------------------------------------------
    // No seafloor mesh exists (see the file header), so "depth" here is a
    // small, mostly-fixed number rather than a sampled bed height — this map
    // is shallow everywhere by construction, not just close to an island.
    // A slow noise gives it channels-and-flats variety instead of reading as
    // a single uniform pool, and the last stretch before a shoreline shoals
    // out further still, same as a real sandbar does.
    //
    // The palette itself is `terrainMaterial` (lib/shading.wgsl) forced to
    // the sand look — the same reskinned material the land maps show, not a
    // third hand-tuned one, so wading, the surf carve and every spell that
    // already writes here (Sweep/Ribbon/Bloom/Vortex) leave the same
    // compression/loose-mass response in the bed that they leave in snow.
    // `iceAmount` and `rockExposed` are both forced to 0: Freeze uses its own
    // `IcePatches` system (folded in separately below), and there is no rock
    // to expose on the open floor away from an island.
    let floorGrain = noise2(world.xz * 3.2) * 0.5 + 0.5;
    let floorGrain2 = noise2(world.xz * 12.0) * 0.5 + 0.5;
    let grainMul = mix(0.92, 1.06, floorGrain * floorGrain2);
    let floorMat = terrainMaterial(world, 1.0, ds.compression, 0.0, 0.0, ds.berm, 0.0);
    let floorAlbedo = floorMat.albedo * grainMul;

    // Ankle-deep, not knee-deep: the whole point of a shoal over an ocean.
    // Even the "deepest" channel here is a wet-sand few centimetres, so the
    // absorption below barely gets a chance to bite before the floor shows.
    let depthNoise = noise2(world.xz * 0.008) * 0.5 + 0.5;
    let shoreShallow = smoothstep(0.0, 10.0, bump);
    let apparentDepth = mix(0.04, 0.16, depthNoise) * mix(1.0, 0.3, shoreShallow);
    let waterAbsorb = vec3f(0.6, 0.20, 0.10); // per-metre; red goes first, as ever
    let transmit = exp(-waterAbsorb * apparentDepth);

    // Where the sand doesn't show through: the water's own colour, a pale
    // lagoon teal rather than the near-black an open-ocean column resolves
    // to — there is no basin here for it to go dark in.
    let deepTint = vec3f(0.05, 0.16, 0.17);
    let waterAlbedo = mix(deepTint, floorAlbedo, transmit);

    let diff = wrapDiffuse(NdotL, 0.35);
    var waterColor = waterAlbedo * INV_PI * sun * diff * shadow;
    waterColor += waterAlbedo * INV_PI * shIrradiance(N, uniforms.shR) * uniforms.ambientIntensity;

    // A little of the transmitted-light glow the ice/wake materials use, so
    // the water isn't flat where the sun sits behind a wave crest. Scaled by
    // `transmit` so it only shows where the water is actually reading as
    // water rather than as bare sand.
    let through = backScatter(N, L, V, 0.4, 2.0, 1.0);
    waterColor += sun * INV_PI * vec3f(0.1, 0.5, 0.55) * through * mix(0.3, 1.0, shadow) * transmit;

    let R = reflect(-V, N);
    let skyRefl = textureSampleLevel(skyLUT, skyLUTSampler, dirToLatLong(R), 0.0).rgb;
    let Fr = fresnelSchlickRough(NdotV, vec3f(0.02), 0.05);
    waterColor += skyRefl * Fr * uniforms.ambientIntensity;

    if (NdotL > 0.0) {
        let H = normalize(V + L);
        let D = distributionGGX(clamp(dot(N, H), 0.0, 1.0), 0.05);
        let Vis = visSmithGGXCorrelated(NdotV, NdotL, 0.05);
        let F = fresnelSchlick(clamp(dot(V, H), 0.0, 1.0), vec3f(0.02));
        waterColor += sun * D * Vis * F * NdotL * shadow;
    }

    // ---- foam: wave crests and island shoreline -----------------------------
    // Thresholds retuned for the shoal's shorter, shallower chop — the
    // steepness range a wave slope actually reaches here is a fraction of
    // open-ocean swell's.
    let crestFoam = smoothstep(0.0032, 0.0068, hx * hx + hz * hz);
    let shoreFoam = smoothstep(0.5, 3.0, bump) * (1.0 - smoothstep(3.0, 5.5, bump));
    let foam = clamp(crestFoam * 0.5 + shoreFoam, 0.0, 1.0);
    let foamCol = vec3f(0.85, 0.90, 0.92) * INV_PI * sun * wrapDiffuse(NdotL, 0.5) * shadow
                + vec3f(0.85, 0.90, 0.92) * INV_PI * shIrradiance(N, uniforms.shR) * uniforms.ambientIntensity;
    waterColor = mix(waterColor, foamCol, foam);

    // Right before the final land/water mix, fold ice in: bright, smooth,
    // faintly blue — the land maps' refrozen-ice read, reused rather than
    // reinvented.
    let iceCol = vec3f(0.55, 0.68, 0.78) * INV_PI * sun * wrapDiffuse(NdotL, 0.2) * shadow
               + vec3f(0.55, 0.68, 0.78) * INV_PI * shIrradiance(N, uniforms.shR) * uniforms.ambientIntensity;
    waterColor = mix(waterColor, iceCol, iceWeight);

    var color = mix(rockColor, waterColor, land);

    if (uniforms.spellLightCount > 0.5) {
        // Water and rock are both non-snow surfaces, so this uses the same
        // helper the water/ice materials do — diffuse plus a GGX lobe, no
        // snow-tuned subsurface tint — rather than `spellLighting`, which is
        // for snow (see the doc comment in lib/spellLights.wgsl).
        color += spellLightingSurface(
            world, N, V, mix(rockCol, waterAlbedo, land),
            vec3f(0.02), 0.05, 0.35,
            uniforms.spellLightPos, uniforms.spellLightCol, uniforms.spellLightCount
        );
    }

    if (uniforms.glintIntensity > 0.001 && land > 0.5) {
        let g = snowGlints(world.xz, N, V, L, footprint, uniforms.glintIntensity, uniforms.glintGrazing);
        color += sun * g * shadow * 0.7;
    }

    color = applyAerial(
        color, uniforms.cameraPos, world, -V, L,
        skyLUT, skyLUTSampler, sun,
        uniforms.fogDensity, uniforms.fogHeightFalloff, uniforms.fogStart,
        uniforms.aerialStrength
    );

    fragmentOutputs.color = vec4f(color, 1.0);
}
