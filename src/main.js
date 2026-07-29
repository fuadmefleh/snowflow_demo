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

import { registerShaders } from "./shaders/registry.js";
import { S, onChange } from "./core/settings.js";
import {
    sample, checkSpike, stats, mark, installDrawCounter, endFrameDraws,
} from "./core/perf.js";
import { initInput, pollInput, endFrame, input, resetInput } from "./core/input.js";
import { CameraRig } from "./core/camera.js";
import { CharacterController } from "./character/controller.js";
import { Character } from "./character/character.js";
import { SnowContact } from "./character/snowContact.js";
import { SprayField } from "./vfx/particles.js";
import { SurfWake } from "./vfx/surfWake.js";
import { SpellSystem } from "./spells/spellSystem.js";
import { PeerRoom } from "./net/peerRoom.js";
import { NetSync } from "./net/sync.js";
import { RemotePlayerManager } from "./net/remotePlayers.js";
import { Lobby } from "./ui/lobby.js";
import { Overlay } from "./ui/overlay.js";
import { Sky } from "./render/sky.js";
import { ShadowSystem } from "./render/shadows.js";
import { Terrain } from "./terrain/terrain.js";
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
 */
async function enterGame(room) {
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

    // -------------------------------------------------------------- terrain
    await loading.phase("baking heightfield", 0.34);
    const terrain = new Terrain(scene, sky, shadows);
    terrain.mesh.renderingGroupId = 1;
    await terrain.build();
    terrain.mesh.isVisible = S.showTerrain;
    cleanups.push(onChange("showTerrain", (v) => (terrain.mesh.isVisible = v)));
    depthPass.registerCaster(terrain.mesh, terrain.makePrepassMaterial());

    await loading.phase("placing character", 0.62);

    const character = new CharacterController(terrain);
    character.position.set(0, 0, 0);
    character.position.y = terrain.heightAt(0, 0);

    // The figure: skeleton, garment simulation, shell fur.
    const figure = new Character(scene, terrain, sky, shadows, character);
    cleanups.push(onChange("showCharacter", (v) => figure.setVisible(v)));
    figure.registerPrepass(depthPass);

    // Airborne snow: footfall kick now, the surf plume and spell spray later.
    const spray = new SprayField(scene, terrain, sky, shadows);

    // ---------------------------------------------------------- multiplayer
    // `room` is passed in already-connected (private rooms) or connecting in
    // the background (public play) — see `Lobby`, which owns that decision.
    const net = new NetSync(room);
    // Local writers relay through here instead of straight to terrain.deform,
    // so every local brush (feet, wake, spells) reaches other peers uniformly.
    const relayedDeform = net.wrapDeform(terrain.deform);

    // Feet and the surf groove write into the terrain state buffer through
    // here — via `relayedDeform`, so every local stamp also reaches peers.
    const contact = new SnowContact(character, relayedDeform, figure.figure, spray);

    // The breaking wave, its bow crest and the plume it sheds.
    const wake = new SurfWake(scene, sky, shadows, character, spray, terrain);
    wake.setEnabled(S.showWake);
    cleanups.push(onChange("showWake", (v) => wake.setEnabled(v)));
    wake.registerPrepass(depthPass);

    // The five spells, the water body they bend and the ice they leave. Every
    // one of them writes into the same terrain state buffer the feet and the
    // wake do, and lights the snow through the same four-slot pool.
    const spells = new SpellSystem(
        scene, sky, shadows, terrain, character, figure.figure, rig, spray
    );
    spells.ctx.deform = relayedDeform;
    // Every surface a spell can light.
    spells.addConsumers(
        terrain.material, figure.bodyMat, figure.clothMat,
        wake.material, spray.material
    );
    spells.registerPrepass(depthPass);

    const remotePlayers = new RemotePlayerManager(
        scene, terrain, sky, shadows, depthPass, spray,
        { water: spells.water, crystals: spells.crystals, lights: spells.lights },
        4
    );
    spells.onCast = (key, params) => net.relaySpell(key, params);
    net.onPeerJoined = (peerId, palette) => remotePlayers.spawn(peerId, palette);
    net.onPeerLeft = (peerId) => remotePlayers.despawn(peerId);
    net.onMotion = (peerId, snapshot) => remotePlayers.applyMotion(peerId, snapshot);
    net.onBrush = (peerId, args) => terrain.deform.brush(...args);
    net.onSpell = (peerId, key, params) => remotePlayers.applySpell(peerId, key, params);

    // The rig needs ground heights to keep the spring arm above the snow.
    rig.groundAt = (x, z) => terrain.heightAt(x, z);

    const post = new PostChain(scene, rig.camera, depthPass, sky);

    const overlay = new Overlay({ rig, character });
    initInput(canvas, { onToggleOverlay: () => overlay.toggle() });

    // ------------------------------------------------------------- warm-up
    // Everything that can compile, compiles here — behind the loading screen.
    await loading.phase("compiling pipelines", 0.78);
    shadows.update(rig.camera, sky.sunDir);
    sky.render(rig, 0);
    await terrain.warmUp();
    terrain.update(rig.camera.position, character.position, 0);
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
        terrain.heightfield.clampToPlayArea(character.position);
        // Pose and simulate before the contact pass: the footprints are stamped
        // at the boot's actual planted position, which only exists once the
        // figure has been solved.
        figure.update(dt);
        contact.update(dt);
        const tChar = performance.now();

        _vel.copyFrom(character.velocity);
        rig.update(dt, character.position, _vel, character.lean, character.speed01);

        // Jitters the projection and republishes everything the screen-space
        // passes derive from the camera. Must be after the rig has moved and
        // before anything reads `scene.getTransformMatrix()` — which the depth
        // prepass and the beauty pass both do.
        post.update(dt, character.streak01, rig.distance);
        sky.update();
        sky.render(rig, time);
        shadows.update(rig.camera, sky.sunDir);
        // After the shadow refit, so the water and the ice carry this frame's
        // cascade matrices; before the terrain, so the brushes every spell
        // writes are in the staging array when the simulation pass runs.
        spells.update(dt, rig.camera.position);
        net.maybeSendMotion(dt, character);
        remotePlayers.update(dt);
        const tSpells = performance.now();
        terrain.update(rig.camera.position, character.position, dt);
        const tTerrain = performance.now();
        // After the shadow refit, so the figure's uniforms carry this frame's
        // cascade matrices rather than last frame's.
        figure.sync(rig.camera.position);
        remotePlayers.sync(rig.camera.position);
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
            (terrain.mesh.metadata ? terrain.mesh.metadata.triangles : 0) +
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
        overlay, terrain, sky, shadows, post, depthPass,
        room, net, remotePlayers,
        S, input, perfStats: stats,
    };

    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.add("show");

    currentSession = {
        cleanups, engine, scene, room, remotePlayers, overlay,
        stopRenderLoop: () => engine.stopRenderLoop(),
    };
}

/** @type {{cleanups: (() => void)[], engine: any, scene: any, room: PeerRoom, remotePlayers: RemotePlayerManager, overlay: Overlay, stopRenderLoop: () => void}|null} */
let currentSession = null;
let sessionGen = 0;

/** Tear down everything the current `enterGame()` call created. Safe to call when nothing is active. */
function teardownCurrentSession() {
    if (!currentSession) return;
    const { cleanups, engine, scene, room, remotePlayers, overlay, stopRenderLoop } = currentSession;
    stopRenderLoop();
    for (const fn of cleanups) fn();
    if (document.pointerLockElement) document.exitPointerLock();
    resetInput();
    overlay.dispose();
    remotePlayers.dispose();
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
    onEnter: (room) => {
        enterGame(room).catch((err) => {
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
