/**
 * Outbound relay of local state, inbound dispatch of received state.
 *
 * This is the only place that knows both "what PeerRoom message types exist"
 * and "what the game systems expect" — everything upstream (main.js) just
 * sees a small callback surface and two methods to call once a frame.
 */

import { MSG, clampBrush, clampMotion, clampSpellPayload } from "./protocol.js";
import { paletteForPeer } from "./palette.js";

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

        peerRoom.onPeerJoined = (peerId) => {
            if (this.onPeerJoined) this.onPeerJoined(peerId, paletteForPeer(peerId));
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
            }
        };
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
