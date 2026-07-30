// The elemental map's lake.
//
// Same idea as the water map's shallow shoal in `ocean.fragment.wgsl` — no
// seafloor mesh, so the floor's colour comes from `terrainMaterial` (the
// same function the land maps shade with) seen through a thin, absorbing
// skin of water — but simplified for a small fixed pond rather than the
// whole map: no islands, no ice patches, no deform-buffer marks, no spell
// lighting. Those are real cuts, not oversights — see the design notes for
// the elemental map.
//
// The lakebed's colour comes from `biomeWeights`, the same per-pixel biome
// blend the land shader uses, so the floor under the water reads as
// whichever of snow/sand/lava the shore around it belongs to rather than a
// single hard-coded palette.
//
// This mesh is a small fixed square covering the lake plus a margin (see
// `terrain/lakePatch.js`); everything outside the lake's actual radius is
// discarded here so the land mesh underneath shows through with an exact
// circular shoreline, with no seam geometry required.

#include<snowNoise>
#include<snowShading>
#include<snowAtmosphere>
#include<snowOceanSurface>
#include<snowBiome>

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

uniform time: f32;
uniform windAngle: f32;
uniform waveAmp: f32;
uniform waveSpeed: f32;

#include<snowShadowLookup>

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    let world = input.vWorld;

    let dist = biomeLakeDist(world.xz);
    if (dist > BIOME_LAKE_RADIUS) { discard; }

    let V = normalize(uniforms.cameraPos - world);
    let L = uniforms.sunDir;

    // Normal from a central difference of the same height function the mesh
    // is displaced by, exactly as the open-water shoal does.
    let e = 0.6;
    let hx = oceanWaveHeight(world.x + e, world.z, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed)
           - oceanWaveHeight(world.x - e, world.z, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed);
    let hz = oceanWaveHeight(world.x, world.z + e, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed)
           - oceanWaveHeight(world.x, world.z - e, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed);
    let slope = vec2f(hx / (2.0 * e), hz / (2.0 * e));
    let N = normalFromGradient(slope);

    let NdotL = dot(N, L);
    let NdotV = clamp(dot(N, V), 1e-4, 1.0);
    let noiseRot = ign(input.position.xy) * 6.28318530718;
    let shadow = sunShadow(world, N, input.vViewDist, noiseRot);

    let sun = uniforms.sunRadiance;
    const INV_PI: f32 = 0.31830988618;

    // ---- lakebed -------------------------------------------------------
    // Ankle-deep throughout, same as the shoal: the whole point of a wading
    // pond rather than a basin. The bed's palette is whichever land biome
    // this patch of shoreline belongs to.
    let biome = biomeWeights(world.xz);
    let floorGrain = noise2(world.xz * 3.2) * 0.5 + 0.5;
    let floorGrain2 = noise2(world.xz * 12.0) * 0.5 + 0.5;
    let grainMul = mix(0.92, 1.06, floorGrain * floorGrain2);
    let floorMat = terrainMaterial(world, biome.y, 0.0, 0.0, 0.0, 0.0, biome.z);
    let floorAlbedo = floorMat.albedo * grainMul;

    let depthNoise = noise2(world.xz * 0.008) * 0.5 + 0.5;
    // Shoals out toward the shore, same as the open shoal does near an
    // island — deepest (still shallow) at the lake's centre.
    let shoreShallow = 1.0 - smoothstep(0.0, BIOME_LAKE_RADIUS * 0.9, dist);
    let apparentDepth = mix(0.04, 0.18, depthNoise) * mix(1.0, 0.35, shoreShallow);
    let waterAbsorb = vec3f(0.6, 0.20, 0.10);
    let transmit = exp(-waterAbsorb * apparentDepth);

    let deepTint = vec3f(0.05, 0.16, 0.17);
    let waterAlbedo = mix(deepTint, floorAlbedo, transmit);

    let diff = wrapDiffuse(NdotL, 0.35);
    var color = waterAlbedo * INV_PI * sun * diff * shadow;
    color += waterAlbedo * INV_PI * shIrradiance(N, uniforms.shR) * uniforms.ambientIntensity;

    let through = backScatter(N, L, V, 0.4, 2.0, 1.0);
    color += sun * INV_PI * vec3f(0.1, 0.5, 0.55) * through * mix(0.3, 1.0, shadow) * transmit;

    let R = reflect(-V, N);
    let skyRefl = textureSampleLevel(skyLUT, skyLUTSampler, dirToLatLong(R), 0.0).rgb;
    let Fr = fresnelSchlickRough(NdotV, vec3f(0.02), 0.05);
    color += skyRefl * Fr * uniforms.ambientIntensity;

    if (NdotL > 0.0) {
        let H = normalize(V + L);
        let D = distributionGGX(clamp(dot(N, H), 0.0, 1.0), 0.05);
        let Vis = visSmithGGXCorrelated(NdotV, NdotL, 0.05);
        let F = fresnelSchlick(clamp(dot(V, H), 0.0, 1.0), vec3f(0.02));
        color += sun * D * Vis * F * NdotL * shadow;
    }

    // ---- foam: wave crests, and a ring at the shoreline --------------------
    let crestFoam = smoothstep(0.0032, 0.0068, hx * hx + hz * hz);
    let shoreFoam = smoothstep(BIOME_LAKE_RADIUS - 1.0, BIOME_LAKE_RADIUS - 4.0, dist);
    let foam = clamp(crestFoam * 0.5 + shoreFoam, 0.0, 1.0);
    let foamCol = vec3f(0.85, 0.90, 0.92) * INV_PI * sun * wrapDiffuse(NdotL, 0.5) * shadow
                + vec3f(0.85, 0.90, 0.92) * INV_PI * shIrradiance(N, uniforms.shR) * uniforms.ambientIntensity;
    color = mix(color, foamCol, foam);

    color = applyAerial(
        color, uniforms.cameraPos, world, -V, L,
        skyLUT, skyLUTSampler, sun,
        uniforms.fogDensity, uniforms.fogHeightFalloff, uniforms.fogStart,
        uniforms.aerialStrength
    );

    fragmentOutputs.color = vec4f(color, 1.0);
}
