/**
 * SNOWFLOW — entry point and frame orchestration.
 *
 * WebGPU only, by design. No WebGL path, no feature-detect branches: if the
 * adapter isn't there we say so once and stop.
 */

import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
// Side-effect import: installs `captureGPUFrameTime` / `getGPUFrameTimeCounter`
// onto the engine prototype, which is what makes the overlay's GPU row a real
// GPU number rather than the presentation cadence.
import "@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery";
import { Scene } from "@babylonjs/core/scene";
import { Vector3, Color3, Color4 } from "@babylonjs/core/Maths/math";
import { Scalar } from "@babylonjs/core/Maths/math.scalar";

import { registerShaders } from "./shaders/registry.js";
import { S, onChange } from "./core/settings.js";
import {
    sample, checkSpike, stats, mark, installDrawCounter, endFrameDraws,
} from "./core/perf.js";
import { initInput, pollInput, endFrame, input, resetInput } from "./core/input.js";
import { CameraRig } from "./core/camera.js";
import { CharacterController } from "./character/controller.js";
import { Character } from "./character/character.js";
import { CHARACTER_VARIANTS } from "./character/variants.js";
import { paletteForIndex } from "./character/palette.js";
import { SnowContact } from "./character/snowContact.js";
import { OceanContact } from "./vfx/oceanContact.js";
import { SprayField } from "./vfx/particles.js";
import { SurfWake } from "./vfx/surfWake.js";
import { SpellSystem } from "./spells/spellSystem.js";
import { PeerRoom } from "./net/peerRoom.js";
import { NetSync } from "./net/sync.js";
import { RemotePlayerManager } from "./net/remotePlayers.js";
import { HealthState } from "./combat/health.js";
import { HitDetection } from "./combat/hitDetection.js";
import { Lobby } from "./ui/lobby.js";
import { Overlay } from "./ui/overlay.js";
import { CombatHud } from "./ui/combatHud.js";
import { Sky } from "./render/sky.js";
import { ShadowSystem } from "./render/shadows.js";
import { Terrain } from "./terrain/terrain.js";
import { Ocean } from "./terrain/ocean.js";
import { DepthPass } from "./render/depthPass.js";
import { PostChain } from "./post/postChain.js";
import { whenReady } from "./core/gpuUtil.js";
import * as loading from "./core/loading.js";

// ------------------------------------------------------- module-scope scratch
const _vel = new Vector3();

/**
 * Boot the WebGPU scene and enter a room. Safe to call more than once — see
 * `leaveToLobby()` below, which tears down everything this function creates.
 * @param {PeerRoom} room already-connected (private) or connecting (public).
 * @param {{variant: number, paletteIndex: number}} profile the lobby's look picker choice.
 */
async function enterGame(room, profile) {
    const myVariant = CHARACTER_VARIANTS[profile.variant] || CHARACTER_VARIANTS[0];
    const myPalette = paletteForIndex(profile.paletteIndex);
    const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("view"));

    /** Cleanup callbacks for everything this call registers outside its own scope-local objects. */
    const cleanups = [];
    const mySessionGen = ++sessionGen;
    // Flush anything latched while the lobby had focus (e.g. digits typed into a
    // room-code field, which are also live spell-cast keys). Must stay above
    // `initInput(...)` below — `resetInput()` nulls `onToggleOverlay`.
    resetInput();

    loading.reset();

    await loading.phase("creating device", 0.05);

    const engine = new WebGPUEngine(canvas, {
        antialias: false, // TAA handles edges; MSAA here would just cost bandwidth
        stencil: false,
        powerPreference: "high-performance",
        enableAllFeatures: true,
        setMaximumLimits: true,
    });

    try {
        await engine.initAsync();
    } catch (err) {
        console.error(err);
        loading.fail("WebGPU device initialisation failed.");
        room.dispose();
        return;
    }

    // The heightfield is R32F and is filtered in the vertex shader, which needs
    // this feature. Every desktop GPU that can run this demo has it.
    const filterable = engine.getCaps().textureFloatLinearFiltering;
    if (!filterable) {
        console.warn("[snowflow] float32-filterable unavailable; height will step");
    }

    const applyScale = () => engine.setHardwareScalingLevel(1 / S.resolutionScale);
    applyScale();
    cleanups.push(onChange("resolutionScale", applyScale));
    const onResize = () => engine.resize();
    window.addEventListener("resize", onResize);
    cleanups.push(() => window.removeEventListener("resize", onResize));

    installDrawCounter(engine);
    // WebGPU timestamp queries. The engine is created with `enableAllFeatures`,
    // so `timestamp-query` is on wherever the adapter has it; if it does not,
    // the counter simply stays at zero and the overlay shows a dash.
    engine.captureGPUFrameTime(true);
    registerShaders();

    await loading.phase("building scene", 0.12);

    const scene = new Scene(engine);
    scene.clearColor = new Color4(0.02, 0.03, 0.05, 1);
    scene.autoClear = true;
    // Do NOT clear depth between rendering groups. Babylon clears depth before
    // every group by default; here group 1 is the opaque scene and group 2 is
    // the alpha-blended water and spray, which must depth-test against it.
    scene.setRenderingAutoClearDepthStencil(1, false);
    scene.setRenderingAutoClearDepthStencil(2, false);
    // No stock lights: every material here computes its own lighting.
    scene.ambientColor = new Color3(0, 0, 0);

    const rig = new CameraRig(scene, canvas);
    scene.activeCamera = rig.camera;

    // ------------------------------------------------------------------ sky
    await loading.phase("integrating atmosphere", 0.2);
    const sky = new Sky(scene);
    sky.mesh.renderingGroupId = 0;
    await sky.solve();

    // -------------------------------------------------------------- shadows
    const shadows = new ShadowSystem(scene);

    // The camera-space depth prepass. It is a custom render target, and the
    // scene renders those in registration order — so creating it here, after
    // the cascades and before anything that draws, is the whole of the
    // scheduling.
    const depthPass = new DepthPass(scene);

    // -------------------------------------------------------------- world
    // "world" is either a Terrain (snow/sand) or an Ocean (water) — both
    // expose the same heightAt/normalAt/isLand/mesh/material/update/dispose
    // shape, so everything below this point is written against `world` and
    // does not know which one it was handed.
    const isWater = S.surfaceTheme === "water";
    await loading.phase(isWater ? "raising the sea" : "baking heightfield", 0.34);

    let world;
    if (isWater) {
        world = new Ocean(scene, sky, shadows);
        world.mesh.renderingGroupId = 1;
        depthPass.registerCaster(world.mesh, world.makePrepassMaterial());
    } else {
        world = new Terrain(scene, sky, shadows);
        world.mesh.renderingGroupId = 1;
        await world.build();
        world.mesh.isVisible = S.showTerrain;
        cleanups.push(onChange("showTerrain", (v) => (world.mesh.isVisible = v)));
        depthPass.registerCaster(world.mesh, world.makePrepassMaterial());
    }

    await loading.phase("placing character", 0.62);

    const character = new CharacterController(world);
    character.position.set(0, 0, 0);
    character.position.y = world.heightAt(0, 0);

    // The figure: skeleton, garment simulation, shell fur.
    const figure = new Character(scene, world, sky, shadows, character, {
        variant: myVariant, palette: myPalette,
    });
    cleanups.push(onChange("showCharacter", (v) => figure.setVisible(v)));
    figure.registerPrepass(depthPass);

    // Airborne snow: footfall kick now, the surf plume and spell spray later.
    const spray = new SprayField(scene, world, sky, shadows);

    // Feet and the surf groove write into the terrain state buffer through
    // here — only meaningful where there is a deformable terrain buffer, so
    // land gets `SnowContact` against that buffer. Water has no such buffer
    // (`Ocean.deform` is a no-op stub) and instead gets `OceanContact`'s
    // splash/bubble particles, which only need `spray` — constructed here
    // rather than in the `!isWater` block below because it doesn't need
    // `relayedDeform`, which is defined only inside that block.
    let contact = isWater ? new OceanContact(character, spray) : null;

    // The breaking wave, its bow crest and the plume it sheds.
    const wake = new SurfWake(scene, sky, shadows, character, spray, world);
    wake.setEnabled(S.showWake);
    cleanups.push(onChange("showWake", (v) => wake.setEnabled(v)));
    wake.registerPrepass(depthPass);

    // The five spells, the water body they bend and the ice they leave. Every
    // one of them writes into the same terrain state buffer the feet and the
    // wake do, and lights the snow through the same four-slot pool.
    const spells = new SpellSystem(
        scene, sky, shadows, world, character, figure.figure, rig, spray
    );
    // Every surface a spell can light.
    spells.addConsumers(
        world.material, figure.bodyMat, figure.clothMat,
        wake.material, spray.material
    );
    spells.registerPrepass(depthPass);

    // ---------------------------------------------------------- multiplayer
    // Solo-only on the water map for this pass: what a remote player's
    // swim/dive state even means, and whether brush-relay events sent to
    // `Ocean.deform`'s no-op stub could confuse a receiving peer, is
    // genuinely undesigned territory — out of scope for this plan (see the
    // design spec's "Multiplayer/networking (unrelated to this feature)"
    // note). `room` itself — the lobby's choice, already connecting/connected
    // regardless of theme — is left alone rather than disposed here, so
    // leaving the water map for a land map mid-session doesn't need to
    // reconnect; only the gameplay integration (`net`/`remotePlayers`) is
    // skipped. Every construction and run-loop call site below is gated
    // behind `!isWater`.
    let net = null;
    let remotePlayers = null;
    let health = null;
    let hitDetection = null;
    let combatHud = null;

    if (!isWater) {
        net = new NetSync(room);
        // Local writers relay through here instead of straight to
        // world.deform, so every local brush (feet, wake, spells) reaches
        // other peers uniformly.
        const relayedDeform = net.wrapDeform(world.deform);

        // Feet and the surf groove write into the terrain state buffer
        // through here — via `relayedDeform`, so every local stamp also
        // reaches peers.
        contact = new SnowContact(character, relayedDeform, figure.figure, spray);
        spells.ctx.deform = relayedDeform;

        remotePlayers = new RemotePlayerManager(
            scene, world, sky, shadows, depthPass, spray,
            { water: spells.water, crystals: spells.crystals, lights: spells.lights },
            4
        );
        spells.onCast = (key, params) => net.relaySpell(key, params);
        // Variant affects mesh construction, so a remote avatar is spawned
        // off its own `PROFILE` message (`onProfile`, below) rather than off
        // this join event — this just makes sure a newly-connected peer gets
        // ours in return.
        net.onPeerJoined = () => net.broadcastProfile(profile);
        net.onPeerLeft = (peerId) => remotePlayers.despawn(peerId);
        net.onMotion = (peerId, snapshot) => remotePlayers.applyMotion(peerId, snapshot);
        net.onBrush = (peerId, args) => world.deform.brush(...args);
        net.onSpell = (peerId, key, params) => remotePlayers.applySpell(peerId, key, params);
        net.onProfile = (peerId, peerProfile) => remotePlayers.setProfile(peerId, peerProfile);

        // Combat: the five spells become weapons. `health` owns the local
        // player's own HP/knockout/freeze state; `hitDetection` watches the
        // local player's own active spells against `remotePlayers.players`
        // and broadcasts anything that connects; only the peer a hit is
        // addressed to ever applies it, straight to their own controller —
        // see `combat/health.js` and `combat/hitDetection.js`.
        health = new HealthState(character, spells);
        hitDetection = new HitDetection(
            spells, remotePlayers,
            (targetId, key, damage, knock, freeze) => net.relayHit(targetId, key, damage, knock, freeze)
        );
        combatHud = new CombatHud();
        net.onHit = (peerId, hit) => {
            if (hit.targetId === room.selfId) health.applyHit(hit);
        };
    }

    // The rig needs ground heights to keep the spring arm above the snow.
    rig.groundAt = (x, z) => world.heightAt(x, z);

    const post = new PostChain(scene, rig.camera, depthPass, sky);

    const overlay = new Overlay({ rig, character });
    initInput(canvas, { onToggleOverlay: () => overlay.toggle() });

    // ------------------------------------------------------------- warm-up
    // Everything that can compile, compiles here — behind the loading screen.
    await loading.phase("compiling pipelines", 0.78);
    shadows.update(rig.camera, sky.sunDir);
    sky.render(rig, 0);
    await world.warmUp();
    world.update(rig.camera.position, character.position, 0);
    figure.update(0);
    figure.sync(rig.camera.position);
    await figure.warmUp();
    spray.update(0, rig.camera.position);
    await spray.warmUp();
    await wake.warmUp();
    await spells.warmUp(
        character.position.x + 3, character.position.y, character.position.z + 3
    );
    await whenReady(sky.material, "sky material", [sky.mesh, false]);
    await depthPass.warmUp();
    post.update(0, 0, rig.distance);
    const passes = post.passes;
    for (let i = 0; i < passes.length; i++) {
        await whenReady(passes[i], "post:" + passes[i].name);
    }

    await loading.phase("warming render targets", 0.92);
    // A few real frames so every render target is allocated and every pipeline
    // has actually been bound at least once.
    for (let i = 0; i < 3; i++) {
        scene.render();
        await loading.nextFrame();
    }
    // Only now: the spell meshes had to be standing *through* those frames for
    // their render pipelines to exist. See `WaterBody.warmUp`.
    spells.finishWarmUp();

    // ------------------------------------------------------------ networking
    // Private rooms arrive already connected (`Lobby` resolved `connect()`-
    // equivalent work before ever calling `onEnter`). Public rooms arrive
    // NOT yet connected — `Lobby.playPublic()` deliberately never calls
    // `room.connect()` itself (calling it twice on one `PeerRoom` would race
    // two concurrent slot searches against the same internal state), so this
    // is the one place `connect()` is triggered for the public path.
    // Deliberately not awaited: this function must not block the loading
    // screen on it (see the multiplayer plan's own history for why — an
    // unreachable broker used to freeze boot for up to ~30s here).
    // Solo-only on the water map (see the "multiplayer" section above) — skip
    // the connect attempt and its notes entirely rather than showing a
    // misleading "playing solo" note for a map that never tries to connect.
    if (!isWater) {
        const netNote = document.getElementById("net-note");
        const showNetNote = (text) => {
            if (mySessionGen !== sessionGen) return; // a later enterGame() has already superseded this one
            if (!netNote) return;
            netNote.textContent = text;
            netNote.classList.add("show");
            setTimeout(() => {
                if (mySessionGen !== sessionGen) return;
                netNote.classList.remove("show");
            }, 4000);
        };
        if (!window.RTCPeerConnection) {
            showNetNote("multiplayer unavailable in this browser · playing solo");
        } else {
            // `room.roomId` is only ever set once `connect()` (or its private-
            // room equivalent) has actually succeeded — so its presence here
            // distinguishes "already connected by Lobby" (private) from "not
            // connected yet, needs triggering" (public) unambiguously.
            const reportOutcome = () => {
                const n = room.memberIds.length + 1;
                showNetNote(`multiplayer connected · ${n} player${n === 1 ? "" : "s"}`);
            };
            if (room.roomId) {
                // Already connected (private room, resolved in the lobby).
                reportOutcome();
            } else {
                room.connect().then(reportOutcome).catch((err) => {
                    console.debug("[net] multiplayer unavailable:", err);
                    showNetNote("multiplayer unreachable · playing solo");
                });
            }
        }
    }

    // ------------------------------------------------------------- run loop
    let prev = performance.now();
    let time = 0;

    engine.runRenderLoop(() => {
        const now = performance.now();
        let dtMs = now - prev;
        prev = now;
        if (dtMs > 100) dtMs = 100;
        const dt = S.freezeTime ? 0 : dtMs / 1000;
        time += dt;

        pollInput();

        // Per-system CPU timing. Babylon's WebGPU timestamp queries are
        // whole-frame, so the GPU row is a total and these are not subdivisions
        // of it — the overlay labels them `cpu` for that reason.
        const tFrame = performance.now();

        character.update(dt, rig);
        // Play-area clamping is tied to the land heightfield's fixed radius;
        // the water map has no such bound (yet), so this stays land-only.
        if (!isWater) world.heightfield.clampToPlayArea(character.position);
        // Pose and simulate before the contact pass: the footprints are stamped
        // at the boot's actual planted position, which only exists once the
        // figure has been solved.
        figure.update(dt);
        if (contact) contact.update(dt);
        const tChar = performance.now();

        rig.diving = character.diving;

        _vel.copyFrom(character.velocity);
        rig.update(dt, character.position, _vel, character.lean, character.speed01);

        // Jitters the projection and republishes everything the screen-space
        // passes derive from the camera. Must be after the rig has moved and
        // before anything reads `scene.getTransformMatrix()` — which the depth
        // prepass and the beauty pass both do.
        post.update(dt, character.streak01, rig.distance);
        if (isWater) {
            const waveY = world.heightAt(rig.camera.position.x, rig.camera.position.z);
            const camDepth = waveY - rig.camera.position.y;
            post.setUnderwater(Scalar.Clamp(camDepth / 2.5, 0, 1));
        }
        sky.update();
        sky.render(rig, time);
        shadows.update(rig.camera, sky.sunDir);
        // After the shadow refit, so the water and the ice carry this frame's
        // cascade matrices; before the terrain, so the brushes every spell
        // writes are in the staging array when the simulation pass runs.
        spells.update(dt, rig.camera.position);
        if (!isWater) {
            net.maybeSendMotion(dt, character);
            remotePlayers.update(dt);
            hitDetection.update(dt);
            health.update(dt);
            combatHud.update(health.hp, S.combatHpMax, health.knockedOut);
        }
        const tSpells = performance.now();
        world.update(rig.camera.position, character.position, dt);
        const tTerrain = performance.now();
        // After the shadow refit, so the figure's uniforms carry this frame's
        // cascade matrices rather than last frame's.
        figure.sync(rig.camera.position);
        if (!isWater) remotePlayers.sync(rig.camera.position);
        // Before the spray: the wake decides where its own lip is, and the
        // grains it sheds have to be in the pool before the pool is uploaded.
        wake.update(dt, rig.camera.position);
        spray.update(dt, rig.camera.position);
        const tVfx = performance.now();

        scene.render();
        post.endFrame();
        const tRender = performance.now();

        mark("cpu character", tChar - tFrame);
        mark("cpu spells", tSpells - tChar);
        mark("cpu terrain", tTerrain - tSpells);
        mark("cpu wake+spray", tVfx - tTerrain);
        mark("cpu submit", tRender - tVfx);
        mark("cpu total", tRender - tFrame);
        stats.gpuMs = engine.getGPUFrameTimeCounter().lastSecAverage / 1e6;

        endFrameDraws();
        stats.triangles =
            (world.mesh.metadata ? world.mesh.metadata.triangles : 0) +
            (S.showCharacter ? figure.triangles : 0) +
            (wake.mesh.isVisible ? wake.mesh.metadata.triangles : 0) +
            spells.triangles +
            spray.liveCount * 2;

        sample(dtMs);
        checkSpike(dtMs);
        overlay.update(dtMs, engine);

        endFrame();
    });

    await loading.done();
    setTimeout(() => overlay.resetSpikes(), 800);

    globalThis.SNOWFLOW = {
        engine, scene, rig, character, figure, contact, spray, wake, spells,
        overlay, terrain: world, sky, shadows, post, depthPass,
        // net/remotePlayers are only constructed on the land branch — see the
        // "multiplayer" section above. Both are null on the water map; `room`
        // itself is always real, land or water (see that section for why).
        room, net, remotePlayers, health, hitDetection,
        S, input, perfStats: stats,
    };

    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.add("show");
    combatHud?.show();

    currentSession = {
        cleanups, engine, scene, room, remotePlayers, overlay, combatHud,
        stopRenderLoop: () => engine.stopRenderLoop(),
    };
}

/** @type {{cleanups: (() => void)[], engine: any, scene: any, room: PeerRoom, remotePlayers: RemotePlayerManager|null, overlay: Overlay, combatHud: CombatHud|null, stopRenderLoop: () => void}|null} */
let currentSession = null;
let sessionGen = 0;

/** Tear down everything the current `enterGame()` call created. Safe to call when nothing is active. */
function teardownCurrentSession() {
    if (!currentSession) return;
    const { cleanups, engine, scene, room, remotePlayers, overlay, combatHud, stopRenderLoop } = currentSession;
    stopRenderLoop();
    for (const fn of cleanups) fn();
    if (document.pointerLockElement) document.exitPointerLock();
    resetInput();
    overlay.dispose();
    combatHud?.hide();
    // null on the water map — multiplayer gameplay integration is skipped
    // there, though `room` itself (below) is always real and always disposed.
    remotePlayers?.dispose();
    room.dispose();
    scene.dispose();
    engine.dispose();
    globalThis.SNOWFLOW = undefined;
    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.remove("show");
    const netNote = document.getElementById("net-note");
    if (netNote) netNote.classList.remove("show");
    const hint = document.getElementById("hint");
    if (hint) hint.classList.remove("show");
    currentSession = null;
}

function leaveToLobby() {
    teardownCurrentSession();
    lobby.show();
}

const lobby = new Lobby({
    onEnter: (room, profile) => {
        enterGame(room, profile).catch((err) => {
            console.error(err);
            loading.fail("Startup failed — see console.");
            room.dispose();
        });
    },
});

document.getElementById("leave-room")?.addEventListener("click", leaveToLobby);

if (!navigator.gpu) {
    loading.fail("WebGPU is not available in this browser.");
} else {
    loading.hide();
    // Dev convenience: `?peers=N` auto-opens N-1 more windows to this same
    // page for fast multiplayer iteration, and auto-selects "Play Public"
    // in every window (including this one) so testing doesn't need N manual
    // clicks through the lobby. `autoopened=1` on the opened windows
    // prevents them from opening further windows of their own.
    const params = new URLSearchParams(location.search);
    const peerCount = parseInt(params.get("peers") || "1", 10);
    if (peerCount > 1 && !params.has("autoopened")) {
        for (let i = 1; i < peerCount; i++) {
            window.open(location.pathname + "?autoopened=1", "_blank");
        }
    }
    if (peerCount > 1) {
        lobby.playPublic();
    } else {
        lobby.show();
    }
}
