// Reuses `terrainDepth.fragment.wgsl` unchanged — that fragment shader reads
// the built-in `input.position.z` (NDC depth) directly and declares no
// custom varying, matching `terrainDepth.vertex.wgsl`'s pattern exactly
// (checked against that file rather than assumed).
#include<snowClipmap>
#include<snowOceanSurface>

attribute position: vec3f;

uniform lightViewProjection: mat4x4f;
uniform lodCenter: vec2f;
uniform baseSpacing: f32;
uniform gridHalfN: f32;
uniform time: f32;
uniform windAngle: f32;
uniform waveAmp: f32;
uniform waveSpeed: f32;

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    let grid = vec2f(vertexInputs.position.x, vertexInputs.position.z);
    let level = vertexInputs.position.y;
    let cv = placeClipmapVertex(grid, level, uniforms.lodCenter, uniforms.baseSpacing, uniforms.gridHalfN);

    let h = oceanSurfaceHeight(
        cv.worldXZ.x, cv.worldXZ.y, uniforms.time, uniforms.windAngle, uniforms.waveAmp, uniforms.waveSpeed
    );
    let world = vec3f(cv.worldXZ.x, h, cv.worldXZ.y);

    vertexOutputs.position = uniforms.lightViewProjection * vec4f(world, 1.0);
}
