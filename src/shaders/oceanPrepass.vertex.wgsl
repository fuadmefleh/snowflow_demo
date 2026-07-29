// Reuses `prepass.fragment.wgsl` (writes linear view depth + a reflectivity
// mask). The ocean is smooth enough everywhere to justify a flat non-zero
// mask, unlike the land maps' ice/glass-only mask — see `Ocean._makeMaterial`.
#include<snowClipmap>
#include<snowOceanSurface>

attribute position: vec3f;

uniform viewProjection: mat4x4f;
uniform lodCenter: vec2f;
uniform baseSpacing: f32;
uniform gridHalfN: f32;
uniform time: f32;
uniform windAngle: f32;
uniform waveAmp: f32;
uniform waveSpeed: f32;

varying vViewZ: f32;
varying vMask: f32;

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    let grid = vec2f(vertexInputs.position.x, vertexInputs.position.z);
    let level = vertexInputs.position.y;
    let cv = placeClipmapVertex(grid, level, uniforms.lodCenter, uniforms.baseSpacing, uniforms.gridHalfN);

    let h = oceanSurfaceHeight(
        cv.worldXZ.x, cv.worldXZ.y, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed
    );
    let world = vec3f(cv.worldXZ.x, h, cv.worldXZ.y);

    let clip = uniforms.viewProjection * vec4f(world, 1.0);
    vertexOutputs.vViewZ = clip.w;
    vertexOutputs.vMask = 0.6;
    vertexOutputs.position = clip;
}
