# Water map: open ocean, swimmable + diveable

## Goal

Add a third map to the existing Snow/Sand theme toggle: an open ocean the
character can swim across and dive beneath, with a handful of islands to
surface on. This is a larger build than the Sand map — Sand was a material
reskin of the existing walkable dune terrain; Water needs a new animated
wave surface, a new character locomotion mode, and new underwater rendering,
in addition to reskinning the same spell/particle/wake systems Sand touched.

## Background

The existing terrain (`src/terrain/`) is a static baked heightfield: noise is
computed once on the GPU, mirrored back to the CPU, and both the render mesh
and the character's grounding read that one baked answer — see
`heightfield.js`. That approach only works for a surface that doesn't move.
An ocean has to animate every frame, so the water map needs a different data
path: an analytic wave-height function evaluated live, not baked.

The good news is that the clipmap mesh itself (`clipmapMesh.js`) is already
geometry-agnostic — its vertices carry only `(gridIndex, ringLevel)`, and a
vertex shader turns that into a world position each frame. The ocean surface
can reuse the exact same mesh and ring-LOD system with a new vertex/fragment
shader pair that samples the wave function instead of the height texture.

## Scope decisions (from brainstorming)

- **Movement**: full underwater diving, not surface-only swimming. The
  camera can go below the waterline.
- **World layout**: a few islands (3-5) break the surface, reusing the
  existing rock-shading approach, rather than open ocean to the horizon with
  nothing to stand on.

## Architecture

### 1. The wave surface

A single analytic wave-height function — a small sum (3-4 terms) of Gerstner
waves, direction and steepness driven by the existing `windDirection` /
`windStrength` settings — is written once and shared between:

- **WGSL** (`ocean.vertex.wgsl`, new): displaces the reused clipmap mesh
  each frame, animated by a `time` uniform.
- **JS** (`ocean.js`, new, analogous to `heightfield.js`): evaluated
  directly (no bake/readback — it's cheap and time-varying, so baking
  would be stale the instant it finished) to answer `heightAt(x, z, t)` /
  `normalAt(x, z, t)` for character buoyancy and camera probes.

This mirrors the existing "one function, two callers can't disagree on
grounding" principle from `heightfield.js`, adapted from bake+readback to
direct dual evaluation since the surface itself is not static.

Islands are a small fixed list (world-space center, radius, height) whose
radial bump blends into the wave height near their centers, with a falloff
band so the surface rises smoothly into rock rather than cutting a hard
edge at the shoreline. Island rock reuses the land maps' existing rock
albedo/roughness treatment (`snow.fragment.wgsl`'s `rockExposed` branch),
factored so the ocean fragment shader can call the same helper.

### 2. Character: SWIM state

A third mode in `controller.js`, alongside `WALK` and `SURF`:

- Entered/exited with the same eased blend pattern `surf` already uses
  (no snapping).
- Free 3D movement: camera-relative horizontal movement as in `WALK`, plus
  vertical movement from two new bindings in `input.js` — Space to ascend,
  `Ctrl` (held) to dive — added alongside the existing WASD/sprint/surf
  bindings.
- Buoyancy: when not actively diving, velocity eases the character's Y
  toward the local wave height (from `ocean.heightAt`), same
  `expDamp`-style approach the current grounding snap uses.
- Drag replaces the ground friction model — no footprint/deformation
  system applies; there is no ground to carve.

### 3. Diving & breath

- **Underwater state**: derived each frame from camera Y vs.
  `ocean.heightAt` at the camera's XZ. A boolean plus a smoothed depth
  value (for fading effects in/out rather than snapping at the waterline).
- **Underwater rendering**: a blue-green depth-fog term, structurally the
  same extinction math `applyAerial` already does for horizontal aerial
  perspective, applied vertically with different coefficients/color and
  gated on the underwater state. Ambient light dims and desaturates with
  depth.
- **Breath meter**: a new small overlay readout (same visual weight as the
  existing frame-graph numbers). Depletes while the character is submerged
  past a shallow threshold; refills at the surface or standing on an
  island. Reaching zero triggers a gentle forced-buoyancy assist toward the
  surface — not a fail/death state, consistent with this being a tech demo
  with no lose condition anywhere else in it.

### 4. Reskinned systems

| System | Snow | Sand | Water |
|---|---|---|---|
| Surf/wake mechanic | powder wave | dust wave | swim wake trail, surface-only |
| Particle spray | snow powder | dust motes | splashes (entry/exit) + bubble trail (diving) |
| Crystallize spell | ice crystals | Fulgurite (glass) | **Freeze** — freezes a patch of ocean surface into standable ice |
| Glints | ice-crystal glint | mica sparkle | sun glitter on wave crests |
| WaterBody spell (jets/streams) | unchanged | unchanged | unchanged — conjuring water over open water needs no change |

`Freeze` is a genuine gameplay addition on the water map (not purely
decorative): it gives the player somewhere to stand mid-ocean, mirroring
the way Crystallize/Fulgurite altered the ground surface on the other two
maps.

### 5. Settings & UI

- `S.surfaceTheme` gains a third value, `"water"`; the Map toggle in the
  overlay gains a third button.
- A new `SURFACE_THEMES.water` preset entry (sun/fog/atmosphere defaults —
  brighter, more saturated blue sky than either land map).
- New settings: wave height/frequency/choppiness (schema group "Ocean"),
  analogous to the existing "Dune height"/"Ripples" sliders.
- New overlay readout: breath remaining.

### 6. Systems that don't apply on the water map

Terrain deformation (`deformation.js`), footprint contact
(`snowContact.js`), and the dune heightfield (`heightfield.js`) are all
land-terrain systems. Rather than branching them internally, the water map
routes around them: `Terrain`-equivalent wiring in `main.js` switches
between the existing land pipeline and a new ocean pipeline based on
`S.surfaceTheme`, the same way a level select would swap which world is
loaded. This keeps each pipeline simple rather than growing three-way
branches through code that only two of the three themes need.

## Out of scope for this pass

- Swimming creatures, fish, underwater flora.
- Real caustics simulation — at most a cheap animated shimmer if it fits
  budget; cut first if anything needs to give.
- Boats/vehicles.
- Islands as a full alternate heightfield system with dune-style variety —
  they are a handful of fixed procedural bumps.
- Volumetric underwater god-rays.
- Multiplayer/networking (unrelated to this feature; noted only because an
  unrelated spec for it already exists in this same directory).

## Testing / verification

- Run the dev server, switch to the Water map, and confirm: the ocean
  surface animates, islands break the surface with a smooth shoreline, the
  character can swim at the surface and dive, the breath meter depletes
  and recovers, underwater fog reads correctly, and Freeze produces a
  standable ice patch.
- Confirm Snow and Sand maps are unaffected (the routing in `main.js` is
  the main regression risk, since it changes how the terrain pipeline is
  selected).
