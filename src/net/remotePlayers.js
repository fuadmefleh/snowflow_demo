/**
 * Remote player avatars.
 *
 * A remote player is rendered through the exact same `Character`/`Figure`
 * and spell-module code the local player uses — nothing about rendering is
 * duplicated. What differs is what drives it: instead of `input` and a real
 * `CharacterController`, a "shadow controller" (a plain object shaped like
 * `CharacterController`'s public fields) is written from interpolated
 * network snapshots each frame, and handed into `Character`/`Figure` exactly
 * as a real controller would be — those systems only ever read fields off it.
 *
 * Terrain marks (footprints, wakes, spell craters) are NOT reconstructed
 * here: they arrive as already-computed `brush()` calls over the events
 * channel and are replayed directly into the local `DeformationField` by the
 * caller (see `main.js`) — a remote player's own `SnowContact` would recompute
 * an *approximation* of where its interpolated feet are, which can disagree
 * with what the source peer actually stamped.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Character } from "../character/character.js";
import { Sweep } from "../spells/sweep.js";
import { Ribbon } from "../spells/ribbon.js";
import { Bloom } from "../spells/bloom.js";
import { Crystallize } from "../spells/crystallize.js";
import { Vortex } from "../spells/vortex.js";
import { SKILL_CLASSES } from "../spells/spellSystem.js";
import { TidalWard } from "../spells/tidalWard.js";
import { lerpSnapshot } from "./interp.js";
import { paletteIndexForPeer } from "./palette.js";
import { paletteForIndex } from "../character/palette.js";
import { CHARACTER_VARIANTS } from "../character/variants.js";
import { SAGE_CLASSES } from "../character/classes.js";

/** Seconds of deliberate render delay, so there is always a snapshot on each side to interpolate between. */
const INTERP_DELAY = 0.10;
/** Seconds beyond the newest snapshot we'll extrapolate before just holding position. */
const EXTRAPOLATE_MAX = 0.15;
/** Seconds of silence before a remote player is despawned outright. */
const TIMEOUT = 5.0;

function makeShadowController() {
    return {
        position: new Vector3(0, 0, 0),
        velocity: new Vector3(0, 0, 0),
        prevVelocity: new Vector3(0, 0, 0),
        acceleration: new Vector3(0, 0, 0),
        facing: 0, speed: 0, speed01: 0,
        surf: 0, surfActive: false,
        cast: 0, castAimX: 0, castAimY: 0, castAimZ: 1,
        lean: 0, carve: 0, streak01: 0,
        gaitPhase: 0, stepping: true,
        footfall: false, footIndex: 0, footPos: new Vector3(), footImpact: 0,
        groundY: 0, groundNormal: new Vector3(0, 1, 0),
    };
}

/**
 * A `rig`-shaped object for the spell modules that read `ctx.rig`.
 *
 * `forward` is the caster's synced cast-aim direction (already computed by
 * the source peer's real camera rig, and already carried by the motion
 * payload as `castAimX/Y/Z`). `right`/`up` are not synced — the network
 * payload only carries `forward` — so they're derived on the receiving end
 * via Gram-Schmidt against world-up. This is an approximation: it won't
 * reproduce the exact camera roll the source player had, but Ribbon's
 * figure-eight (the only consumer of `right`/`up`) is a cosmetic flourish,
 * not something that needs bit-exact reproduction across peers.
 */
function makeFakeRig(controller) {
    const forward = new Vector3(0, 0, 1);
    const right = new Vector3(1, 0, 0);
    const up = new Vector3(0, 1, 0);
    return {
        forward, right, up,
        camera: { position: new Vector3() },
        addTrauma() {}, // camera shake is a local-only effect
        _refresh() {
            forward.set(controller.castAimX, controller.castAimY, controller.castAimZ);
            const len = forward.length() || 1;
            forward.scaleInPlace(1 / len);
            const worldUp = Math.abs(forward.y) > 0.98 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
            Vector3.CrossToRef(worldUp, forward, right);
            right.normalize();
            Vector3.CrossToRef(forward, right, up);
        },
    };
}

/**
 * A deform sink that discards every brush.
 *
 * A remote player's own spell simulation (`Sweep`/`Bloom`/etc., instantiated
 * below) writes brushes purely as a *side effect* of animating the visual
 * water/ice geometry — the terrain marks those brushes would produce are
 * ALREADY being written by the *caster's* relayed brush events (see
 * `NetSync.wrapDeform` and `main.js`'s `net.onBrush`), which every peer
 * replays into the real `terrain.deform`. If this context also wrote to the
 * real field, every spell's crater/trench would be stamped twice on every
 * receiving peer — once from the relayed event, once from this local replay
 * — at roughly double depth and at a slightly different (interpolated,
 * re-randomised) position than the caster's own. This sink is what keeps
 * that from happening: the remote spell simulation still runs, still looks
 * right, and simply never touches the shared terrain state a second time.
 */
const NULL_DEFORM = { brush() {} };

class RemotePlayer {
    constructor(scene, terrain, sky, shadows, depthPass, spray, pools, variant, palette, sageClass, castsShadows) {
        this.controller = makeShadowController();
        this.character = new Character(scene, terrain, sky, shadows, this.controller, {
            variant, palette, castsShadows,
        });
        // Depth prepass feeds TAA reprojection, DOF, light shafts and SSR —
        // registered unconditionally (not capped like shadow casting; it's
        // far cheaper, matching what the local player's own Character always
        // gets) so remote avatars don't ghost/smear/wrong-blur under those
        // passes the way an unregistered mesh would.
        this.character.registerPrepass(depthPass);
        this.fakeRig = makeFakeRig(this.controller);

        this.ctx = {
            controller: this.controller,
            figure: this.character.figure,
            rig: this.fakeRig,
            terrain,
            deform: NULL_DEFORM,
            spray,
            water: pools.water,
            crystals: pools.crystals,
            lights: pools.lights,
            time: 0,
            sprayScale: 1,
            handPosition: (which, out, off) => this.character.figure.handPosition(which, out, off),
        };
        this.sweep = new Sweep(this.ctx);
        this.ribbon = new Ribbon(this.ctx);
        this.bloom = new Bloom(this.ctx);
        this.crystallize = new Crystallize(this.ctx);
        this.vortex = new Vortex(this.ctx);
        // Same lookup `SpellSystem` uses locally, so a remote peer's key-6
        // cast replays through the same one of the four their own class
        // would have built.
        const SkillClass = SKILL_CLASSES[sageClass?.skill] || TidalWard;
        this.classSkill = new SkillClass(this.ctx);
        this.spells = [
            this.sweep, this.ribbon, this.bloom, this.crystallize, this.vortex, this.classSkill,
        ];

        /** @type {{recvTime:number, snap:object}[]} */
        this._buffer = [];
        this._lastRecv = performance.now() / 1000;
    }

    applyMotion(snapshot) {
        this._lastRecv = performance.now() / 1000;
        this._buffer.push({ recvTime: this._lastRecv, snap: snapshot });
        if (this._buffer.length > 4) this._buffer.shift();
    }

    applySpell(key, params) {
        if (key === 1) this.sweep.trigger(params.ax, params.az);
        else if (key === 2) {
            if (params.event === "hold_start") this.ribbon.trigger();
            else if (params.event === "release") this.ribbon.release();
        } else if (key === 3) this.bloom.trigger(params.x, params.y, params.z);
        else if (key === 4) this.crystallize.trigger(params.x, params.y, params.z);
        else if (key === 5) this.vortex.trigger();
        else if (key === 6) this.classSkill.trigger(params);
    }

    /** True once no motion has arrived for `TIMEOUT` seconds. */
    isStale(nowSec) {
        return nowSec - this._lastRecv > TIMEOUT;
    }

    _interpolate(nowSec) {
        const buf = this._buffer;
        if (buf.length === 0) return null;
        if (buf.length === 1) return buf[0].snap;

        const renderTime = nowSec - INTERP_DELAY;
        for (let i = buf.length - 1; i > 0; i--) {
            const a = buf[i - 1], b = buf[i];
            if (renderTime >= a.recvTime && renderTime <= b.recvTime) {
                const span = b.recvTime - a.recvTime || 1e-4;
                const t = (renderTime - a.recvTime) / span;
                return lerpSnapshot(a.snap, b.snap, t);
            }
        }

        const newest = buf[buf.length - 1];
        if (renderTime > newest.recvTime + EXTRAPOLATE_MAX) return newest.snap;
        if (renderTime < buf[0].recvTime) return buf[0].snap;
        return newest.snap;
    }

    /** @param {number} dt */
    update(dt) {
        const nowSec = performance.now() / 1000;
        const snap = this._interpolate(nowSec);
        if (snap) {
            const c = this.controller;
            c.position.set(snap.x, snap.y, snap.z);
            c.velocity.set(snap.vx, 0, snap.vz);
            c.acceleration.set(snap.ax, 0, snap.az);
            c.facing = snap.facing;
            c.surf = snap.surf;
            c.lean = snap.lean;
            c.carve = snap.carve;
            c.gaitPhase = snap.gaitPhase;
            c.stepping = snap.stepping;
            c.speed = snap.speed;
            // Not carried over the wire (protocol.js's MOTION_FIELDS has no
            // speed01) — derived the same way CharacterController itself
            // derives it (controller.js's SURF_MAX = 19.5), since
            // figure.js reads ch.speed01 directly for surf pitch/crouch and
            // a permanently-zero value flattens a remote player's surf pose.
            c.speed01 = Math.min(1, Math.max(0, snap.speed / 19.5));
            c.cast = snap.cast;
            c.castAimX = snap.cax;
            c.castAimY = snap.cay;
            c.castAimZ = snap.caz;
        }

        this.fakeRig._refresh();
        this.ctx.time += dt;

        // `Character.update(dt)` already does exactly the sequence a remote
        // avatar needs — pose the figure, settle cloth on first frame, solve
        // cloth, upload the transform texture — reading `this.controller`,
        // which for this instance is the shadow controller just written
        // above. No need to re-implement any of that here.
        this.character.update(dt);

        for (let i = 0; i < this.spells.length; i++) this.spells[i].update(dt);
    }

    sync(cameraPos) {
        this.character.sync(cameraPos);
    }

    dispose() {
        for (let i = 0; i < this.spells.length; i++) this.spells[i].cancel();
        this.character.dispose();
    }
}

export class RemotePlayerManager {
    constructor(scene, terrain, sky, shadows, depthPass, spray, pools, maxShadowCasters) {
        this.scene = scene;
        this.terrain = terrain;
        this.sky = sky;
        this.shadows = shadows;
        this.depthPass = depthPass;
        this.spray = spray;
        this.pools = pools;
        this.maxShadowCasters = maxShadowCasters || 4;
        /** @type {Map<string, RemotePlayer>} */
        this.players = new Map();
        /**
         * Last known `{variant, paletteIndex, sageClass}` per peer, kept
         * *separately* from `players` and never cleared on despawn/timeout —
         * see `_ensureSpawned` below for why a live instance and its profile
         * have different lifetimes.
         * @type {Map<string, {variant: number, paletteIndex: number, sageClass: number}>}
         */
        this.profileCache = new Map();
    }

    /** @param {{variant: number, paletteIndex: number, sageClass: number}} profile */
    spawn(peerId, profile) {
        if (this.players.has(peerId)) return;
        const variant = CHARACTER_VARIANTS[profile.variant] || CHARACTER_VARIANTS[0];
        const palette = paletteForIndex(profile.paletteIndex);
        const sageClass = SAGE_CLASSES[profile.sageClass] || SAGE_CLASSES[0];
        const castsShadows = this.players.size < this.maxShadowCasters;
        const rp = new RemotePlayer(
            this.scene, this.terrain, this.sky, this.shadows, this.depthPass, this.spray,
            this.pools, variant, palette, sageClass, castsShadows
        );
        this.players.set(peerId, rp);
    }

    despawn(peerId) {
        const rp = this.players.get(peerId);
        if (!rp) return;
        rp.dispose();
        this.players.delete(peerId);
        // `profileCache` is deliberately left alone — see `_ensureSpawned`.
    }

    /**
     * Record (or update) a peer's chosen look, arriving over the reliable
     * `PROFILE` event. Variant affects mesh construction, so unlike a plain
     * colour tint it can't be applied to an already-built `Character` —
     * spawning is gated on this rather than on the first motion packet.
     * @param {string} peerId
     * @param {{variant: number, paletteIndex: number}} profile
     */
    setProfile(peerId, profile) {
        this.profileCache.set(peerId, profile);
        if (!this.players.has(peerId)) this.spawn(peerId, profile);
    }

    /**
     * A peer id this manager has never spawned (or has since despawned via
     * `TIMEOUT`) is treated as a fresh join, not dropped — this is the
     * self-healing half of a backgrounded tab's motion sends stalling out
     * and this manager reaping them after `TIMEOUT` seconds of silence.
     *
     * The normal case (`PROFILE` already arrived, cached above) respawns
     * with the exact look the peer picked, no new handshake needed. The
     * fallback case (no `PROFILE` ever received — a motion/spell packet won
     * the race, or the profile message was lost) makes one up from a hash of
     * `peerId` and *keeps it*, so a peer stuck in that fallback still reads
     * as one consistent person for the rest of the session rather than
     * re-rolling every time they time out and come back.
     */
    _ensureSpawned(peerId) {
        if (this.players.has(peerId)) return;
        let profile = this.profileCache.get(peerId);
        if (!profile) {
            profile = { variant: 0, paletteIndex: paletteIndexForPeer(peerId), sageClass: 0 };
            this.profileCache.set(peerId, profile);
        }
        this.spawn(peerId, profile);
    }

    applyMotion(peerId, snapshot) {
        this._ensureSpawned(peerId);
        this.players.get(peerId).applyMotion(snapshot);
    }

    applySpell(peerId, key, params) {
        this._ensureSpawned(peerId);
        this.players.get(peerId).applySpell(key, params);
    }

    /** Must run before `terrain.update()` — spells enqueue brushes here. */
    update(dt) {
        const nowSec = performance.now() / 1000;
        for (const [peerId, rp] of this.players) {
            if (rp.isStale(nowSec)) {
                this.despawn(peerId);
                continue;
            }
            rp.update(dt);
        }
    }

    /** Push render uniforms — call alongside the local figure.sync(). */
    sync(cameraPos) {
        for (const rp of this.players.values()) rp.sync(cameraPos);
    }

    dispose() {
        for (const peerId of Array.from(this.players.keys())) this.despawn(peerId);
    }
}
