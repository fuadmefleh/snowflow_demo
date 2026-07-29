/**
 * Outbound relay of local state, inbound dispatch of received state.
 *
 * This is the only place that knows both "what PeerRoom message types exist"
 * and "what the game systems expect" — everything upstream (main.js) just
 * sees a small callback surface and two methods to call once a frame.
 */

import { MSG, clampBrush, clampMotion, clampSpellPayload, clampProfile, clampHitPayload } from "./protocol.js";

/** Outbound motion rate, Hz. Unreliable channel, so the next packet always supersedes a lost one. */
const MOTION_HZ = 18;

export class NetSync {
    /** @param {import("./peerRoom.js").PeerRoom} peerRoom */
    constructor(peerRoom) {
        this.room = peerRoom;
        this._motionAccum = 0;

        this.onPeerJoined = null;
        this.onPeerLeft = null;
        this.onMotion = null;
        this.onBrush = null;
        this.onSpell = null;
        this.onProfile = null;
        this.onHit = null;

        peerRoom.onPeerJoined = (peerId) => {
            if (this.onPeerJoined) this.onPeerJoined(peerId);
        };
        peerRoom.onPeerLeft = (peerId) => {
            if (this.onPeerLeft) this.onPeerLeft(peerId);
        };
        peerRoom.onState = (peerId, payload) => {
            const motion = clampMotion(payload);
            if (motion && this.onMotion) this.onMotion(peerId, motion);
        };
        peerRoom.onEvent = (peerId, type, payload) => {
            if (type === MSG.BRUSH) {
                const brush = clampBrush(payload);
                if (brush && this.onBrush) this.onBrush(peerId, brush);
            } else if (type === MSG.SPELL) {
                if (payload) {
                    const params = clampSpellPayload(payload.key, payload.params);
                    if (params && this.onSpell) this.onSpell(peerId, payload.key, params);
                }
            } else if (type === MSG.PROFILE) {
                const profile = clampProfile(payload);
                if (profile && this.onProfile) this.onProfile(peerId, profile);
            } else if (type === MSG.HIT) {
                const hit = clampHitPayload(payload);
                if (hit && this.onHit) this.onHit(peerId, hit);
            }
        };
    }

    /**
     * Announce the local player's chosen look. Sent whenever a new peer
     * connects (see `onPeerJoined` above's caller in `main.js`) — broadcasting
     * to everyone rather than addressing just the new peer is redundant for
     * peers who already have it, but that's harmless and keeps this a single
     * unconditional call rather than needing point-to-point send.
     * @param {{variant: number, paletteIndex: number}} profile
     */
    broadcastProfile(profile) {
        this.room.broadcastEvent(MSG.PROFILE, profile);
    }

    /**
     * @param {import("../terrain/deformation.js").DeformationField} deformField
     * @returns {{brush: (...args:number[]) => void}}
     */
    wrapDeform(deformField) {
        return {
            brush: (...args) => {
                deformField.brush(...args);
                this.room.broadcastEvent(MSG.BRUSH, args);
            },
        };
    }

    /** @param {number} key @param {object} params */
    relaySpell(key, params) {
        this.room.broadcastEvent(MSG.SPELL, { key, params });
    }

    /**
     * Broadcast a hit the local player's own spell just detected — every peer
     * receives it, but only the one whose `selfId` matches `targetId` ever
     * applies it (see `main.js`'s `net.onHit`).
     * @param {string} targetId
     * @param {number} key
     * @param {number} damage
     * @param {{x:number,z:number}|null} knock
     * @param {number} freeze
     */
    relayHit(targetId, key, damage, knock, freeze) {
        this.room.broadcastEvent(MSG.HIT, { targetId, key, damage, knock, freeze });
    }

    /**
     * @param {number} dt
     * @param {import("../character/controller.js").CharacterController} ch
     */
    maybeSendMotion(dt, ch) {
        this._motionAccum += dt;
        if (this._motionAccum < 1 / MOTION_HZ) return;
        this._motionAccum = 0;
        this.room.broadcastState({
            x: ch.position.x, y: ch.position.y, z: ch.position.z,
            vx: ch.velocity.x, vz: ch.velocity.z,
            ax: ch.acceleration.x, az: ch.acceleration.z,
            facing: ch.facing, surf: ch.surf, lean: ch.lean, carve: ch.carve,
            gaitPhase: ch.gaitPhase, stepping: ch.stepping, speed: ch.speed,
            cast: ch.cast, cax: ch.castAimX, cay: ch.castAimY, caz: ch.castAimZ,
        });
    }
}
