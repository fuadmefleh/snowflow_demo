// The elemental map's lake — a small, fixed-footprint patch, not a
// clipmap that follows the camera. `attribute position` already holds real
// world-space (x, 0, z): the mesh is built once, centred on the lake, and
// never moves, so there is no LOD/re-centring math here at all, unlike
// `ocean.vertex.wgsl`'s whole-map clipmap.

#include<snowOceanSurface>

attribute position: vec3f;

uniform viewProjection: mat4x4f;
uniform cameraPos: vec3f;
uniform time: f32;
uniform windAngle: f32;
uniform waveAmp: f32;
uniform waveSpeed: f32;
uniform waveChoppiness: f32;
uniform waterLevel: f32;

varying vWorld: vec3f;
varying vViewDist: f32;

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    let x = vertexInputs.position.x;
    let z = vertexInputs.position.z;

    let s = oceanSample(
        x, z, uniforms.time, uniforms.windAngle,
        uniforms.waveAmp, uniforms.waveSpeed, uniforms.waveChoppiness
    );
    let world = vec3f(x + s.dx, uniforms.waterLevel + s.h, z + s.dz);

    vertexOutputs.vWorld = world;
    vertexOutputs.vViewDist = distance(world, uniforms.cameraPos);
    vertexOutputs.position = uniforms.viewProjection * vec4f(world, 1.0);
}
