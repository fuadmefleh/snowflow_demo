// -----------------------------------------------------------------------------
// snowDeform — the read side of the terrain state buffer.
//
// Three consumers sample this: the snow vertex shader (displacement), the shadow
// depth vertex shader (so carved snow casts its own shadow), and the snow
// fragment shader (normals and surface state). They must agree exactly — if the
// depth pass placed a vertex a centimetre off the beauty pass, the trail would
// acne against its own floor. Hence one include rather than three copies.
//
// Addressing is toroidal. The buffer is never scrolled or copied; the window
// simply re-interprets which world position each texel stands for, so the UV is
// just the world position wrapped into one window.
// -----------------------------------------------------------------------------

/// World XZ → deformation-buffer UV. The sampler must be in wrap mode.
fn deformUV(worldXZ: vec2f, size: f32) -> vec2f {
    return fract(worldXZ / size);
}

/// How much of the buffer's authority applies here, 0..1.
///
/// Faded rather than cut: the window edge is a straight line ~32 m from the
/// player, and a hard cutoff there would drag a visible seam across the field
/// every time the player moved. The fade completes before the toroidal seam, so
/// the wrapped-around content is never visible at any weight.
fn deformFalloff(worldXZ: vec2f, centre: vec2f, size: f32) -> f32 {
    let d = abs(worldXZ - centre) / (size * 0.5);
    return 1.0 - smoothstep(0.80, 0.96, max(d.x, d.y));
}

/// Net height offset in metres: piled mass minus depression, band-limited to
/// what a lattice of `spacing` metres can actually carry.
///
/// The filter is not optional polish — without it the surf groove tears itself
/// into a row of triangular peaks. The clipmap rings are centred on the *camera*,
/// so orbiting or zooming slides a ring boundary across a stationary trail: the
/// same patch of snow gets re-sampled from 0.085 m spacing to 0.34 m, and a
/// 0.6 m-wide groove with a narrower berm crest ends up with less than one vertex
/// across its ridge. Each triangle then spans the whole berm and the ridge
/// collapses into facets that swim as the camera moves. Fading the displacement
/// out with distance hides it but also deletes the trail; filtering fixes it.
///
/// A separable 3x3 binomial with taps one `spacing` apart puts the filter's first
/// zero exactly at the lattice Nyquist (wavelength 2 x spacing), so content the
/// vertices cannot represent is removed rather than aliased, while a broad trench
/// at 8 x spacing still passes at 85%. Because `spacing` is continuous through
/// the CDLOD morph, so is the filter — two rings meeting at a shared vertex
/// compute the same width and the same height, and the mesh stays crack-free.
///
/// Cost is close to free in practice: the whole clipmap is 870 m across and the
/// deformation window is 80 m, so the falloff test rejects the overwhelming
/// majority of vertices before a single fetch.
struct DeformState {
    depth: f32,
    berm: f32,
    compression: f32,
    ice: f32,
    // (dh/dx, dh/dz) contribution, already scaled by `depthScale` and the
    // window falloff — add straight into the caller's own slope/gradient
    // accumulator before it goes through `normalFromGradient`.
    gradX: f32,
    gradZ: f32,
}

/// The other read side of the buffer: scalar state (for albedo/roughness —
/// see `terrainMaterial` in lib/shading.wgsl) plus the slope those same
/// channels imply (for the shading normal). Shared with `deformHeight`
/// above for the reason the file header gives — two fetches of the same
/// texture describing two different things about the *same* trench must
/// never drift into disagreeing about where it is.
fn deformState(
    tex: texture_2d<f32>, samp: sampler,
    worldXZ: vec2f, centre: vec2f, size: f32, texel: f32, depthScale: f32,
    footprintMin: f32
) -> DeformState {
    let dWeight = deformFalloff(worldXZ, centre, size);
    if (dWeight <= 0.001) {
        return DeformState(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    }

    let dUV = deformUV(worldXZ, size);
    let c = textureSampleLevel(tex, samp, dUV, 0.0);

    // Gradient of (berm - depression), by central difference, with a step
    // that widens with the pixel rather than fading out at a fixed range —
    // see the long note on this at its original call site in
    // snow.fragment.wgsl if you're wondering why.
    let step = max(texel * 2.0, footprintMin * 1.4);
    let eUV = step / size;

    let dxA = textureSampleLevel(tex, samp, dUV + vec2f(eUV, 0.0), 0.0);
    let dxB = textureSampleLevel(tex, samp, dUV - vec2f(eUV, 0.0), 0.0);
    let dzA = textureSampleLevel(tex, samp, dUV + vec2f(0.0, eUV), 0.0);
    let dzB = textureSampleLevel(tex, samp, dUV - vec2f(0.0, eUV), 0.0);
    let sx = (dxA.g - dxA.r) - (dxB.g - dxB.r);
    let sz = (dzA.g - dzA.r) - (dzB.g - dzB.r);

    let wide = clamp(footprintMin / (texel * 4.0), 0.0, 1.0) * 0.8;
    let df = mix(c, (c + dxA + dxB + dzA + dzB) * 0.2, wide);

    return DeformState(
        df.r * dWeight,
        df.g * dWeight,
        clamp(df.b, 0.0, 1.0) * dWeight,
        clamp(df.a, 0.0, 1.0) * dWeight,
        sx / (2.0 * step) * depthScale * dWeight,
        sz / (2.0 * step) * depthScale * dWeight
    );
}

fn deformHeight(
    tex: texture_2d<f32>, samp: sampler,
    worldXZ: vec2f, centre: vec2f, size: f32, scale: f32, spacing: f32
) -> f32 {
    let w = deformFalloff(worldXZ, centre, size);
    if (w <= 0.0) { return 0.0; }

    let base = deformUV(worldXZ, size);
    let r = spacing / size; // tap offset, in UV

    var acc = 0.0;
    for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
            // Binomial [1,2,1] x [1,2,1] / 16.
            let wt = f32((2 - abs(i)) * (2 - abs(j))) * (1.0 / 16.0);
            let uv = base + vec2f(f32(i), f32(j)) * r;
            let s = textureSampleLevel(tex, samp, uv, 0.0);
            acc += (s.g - s.r) * wt;
        }
    }
    return acc * scale * w;
}
