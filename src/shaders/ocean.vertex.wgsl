#include<snowClipmap>
#include<snowOceanSurface>

attribute position: vec3f;

uniform viewProjection: mat4x4f;
uniform cameraPos: vec3f;
uniform lodCenter: vec2f;
uniform baseSpacing: f32;
uniform gridHalfN: f32;
uniform time: f32;
uniform windAngle: f32;
uniform waveAmp: f32;
uniform waveSpeed: f32;
uniform waveChoppiness: f32;

varying vWorld: vec3f;
varying vViewDist: f32;

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    let grid = vec2f(vertexInputs.position.x, vertexInputs.position.z);
    let level = vertexInputs.position.y;

    let cv = placeClipmapVertex(grid, level, uniforms.lodCenter, uniforms.baseSpacing, uniforms.gridHalfN);
    let restXZ = cv.worldXZ;

    let s = oceanSample(
        restXZ.x, restXZ.y, uniforms.time, uniforms.windAngle,
        uniforms.waveAmp, uniforms.waveSpeed, uniforms.waveChoppiness
    );

    let world = vec3f(restXZ.x + s.dx, s.h, restXZ.y + s.dz);

    vertexOutputs.vWorld = world;
    vertexOutputs.vViewDist = distance(world, uniforms.cameraPos);
    vertexOutputs.position = uniforms.viewProjection * vec4f(world, 1.0);
}
