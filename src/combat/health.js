/**
 * Local player's combat state — health, knockout, and the freeze a
 * Crystallise hit imposes. There is no server, so this is deliberately
 * local-only: a client only ever tracks (and shows) its own HP, and only
 * ever moves its own character. See `docs/superpowers/specs/2026-07-29-combat-mechanics-design.md`.
 *
 * Incoming hits arrive over `net/sync.js`'s `onHit`, already validated by
 * `protocol.js`'s `clampHitPayload` and already filtered to ones addressed to
 * this peer — everything here trusts its input the same way the rest of the
 * multiplayer layer does.
 */

import { S } from "../core/settings.js";

/**
 * A respawn offset from the origin, uniform over a disc so the density near
 * the centre isn't inflated (the same `Math.sqrt(rand())` trick `bloom.js`
 * uses for its ring-biased throw). Takes an injectable RNG so it's testable
 * without patching `Math.random`.
 * @param {() => number} [rand]
 * @returns {{x: number, z: number}}
 */
export function respawnOffset(rand = Math.random) {
    const angle = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * S.combatRespawnRadius;
    return { x: Math.cos(angle) * r, z: Math.sin(angle) * r };
}

export class HealthState {
    /**
     * @param {import("../character/controller.js").CharacterController} controller
     * @param {import("../spells/spellSystem.js").SpellSystem} spells
     */
    constructor(controller, spells) {
        this.controller = controller;
        this.spells = spells;

        this.hp = S.combatHpMax;
        /** Seconds left of knockout; 0 = not knocked out. */
        this.koTimer = 0;
        /** Seconds left of a Crystallise freeze; 0 = not frozen. */
        this.freezeTimer = 0;

        /** Fired the instant a hit drops HP to 0. */
        this.onKnockedOut = null;
        /** Fired once respawn (position + HP reset) has happened. */
        this.onRespawn = null;
    }

    get knockedOut() {
        return this.koTimer > 0;
    }

    get frozen() {
        return this.freezeTimer > 0;
    }

    /** True while movement and casting are both taken away. */
    get blocked() {
        return this.knockedOut || this.frozen;
    }

    /**
     * Apply an already-validated incoming hit to the local player.
     * @param {{key: number, damage: number, knock: {x:number,z:number}|null, freeze: number}} hit
     */
    applyHit(hit) {
        // Already down — ignore further hits until respawn, the same
        // idempotency style `PeerRoom`'s own lifecycle code leans on.
        if (this.knockedOut) return;

        this.hp = Math.max(0, this.hp - hit.damage);

        if (hit.knock) {
            this.controller.velocity.x += hit.knock.x;
            this.controller.velocity.z += hit.knock.z;
        }
        if (hit.freeze > 0) {
            this.freezeTimer = Math.max(this.freezeTimer, hit.freeze);
        }

        if (this.hp <= 0) this._knockOut();
    }

    /**
     * Restore HP, capped at max. Local-only, like every other read/write of
     * `hp` here — a self-heal never crosses the network, since nothing about
     * it is a claim a receiving peer would need to verify (contrast
     * `applyHit`, which trusts an *incoming* claim from another peer).
     * @param {number} amount
     */
    heal(amount) {
        if (this.knockedOut) return;
        this.hp = Math.min(S.combatHpMax, this.hp + amount);
    }

    _knockOut() {
        this.koTimer = S.combatKoDuration;
        // A knockout supersedes any freeze already in progress — no point
        // tracking both once movement is gone for the longer of the two.
        this.freezeTimer = 0;
        this.spells.cancelAll();
        if (this.onKnockedOut) this.onKnockedOut();
    }

    /** @param {number} dt */
    update(dt) {
        if (this.freezeTimer > 0) {
            this.freezeTimer = Math.max(0, this.freezeTimer - dt);
        }
        if (this.koTimer > 0) {
            this.koTimer = Math.max(0, this.koTimer - dt);
            if (this.koTimer === 0) this._respawn();
        }

        this.controller.frozen = this.blocked;
        this.spells.inputEnabled = !this.blocked;
    }

    _respawn() {
        this.hp = S.combatHpMax;
        const off = respawnOffset();
        this.controller.position.x = off.x;
        this.controller.position.z = off.z;
        this.controller.position.y = this.controller.terrain.heightAt(off.x, off.z);
        this.controller.velocity.set(0, 0, 0);
        if (this.onRespawn) this.onRespawn();
    }
}
