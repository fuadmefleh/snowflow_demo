// src/shaders/post/underwater.fragment.wgsl
//
// A full-screen tint rather than a depth-integrated volumetric fog: when the
// camera itself is underwater the whole frame is equally submerged, so there
// is no "distance to the water" term the way the land maps' aerial
// perspective needs — every pixel gets the same treatment.

varying vUV: vec2f;

var textureSampler: texture_2d<f32>;
var textureSamplerSampler: sampler;

uniform amount: f32; // 0 at/above the surface, ramps toward 1 with depth
uniform fogColor: vec3f;

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    let c = textureSampleLevel(textureSampler, textureSamplerSampler, input.vUV, 0.0);
    let k = clamp(uniforms.amount, 0.0, 1.0);

    // Desaturate toward the fog colour as well as tinting toward it — a
    // plain additive tint over a bright frame reads as a coloured filter
    // rather than as "underwater", and losing saturation first is most of
    // the difference.
    let lum = dot(c.rgb, vec3f(0.299, 0.587, 0.114));
    let desat = mix(c.rgb, vec3f(lum), k * 0.6);
    let outCol = mix(desat, uniforms.fogColor, k * 0.85);

    fragmentOutputs.color = vec4f(outCol, c.a);
}
