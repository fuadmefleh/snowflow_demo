import { describe, it, expect, beforeEach } from "vitest";
import { S } from "../core/settings.js";
import { HealthState, respawnOffset } from "./health.js";

function fakeController() {
    return {
        velocity: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
        position: { x: 1, y: 2, z: 3 },
        terrain: { heightAt: (x, z) => 5 + x + z },
        frozen: false,
    };
}

function fakeSpells() {
    return {
        inputEnabled: true,
        canceled: false,
        cancelAll() {
            this.canceled = true;
        },
    };
}

describe("respawnOffset", () => {
    it("stays within the configured respawn radius", () => {
        const seq = [0.1, 0.6, 0.9, 0.05, 0.5, 0.99];
        let i = 0;
        const rand = () => seq[i++ % seq.length];
        for (let n = 0; n < 6; n++) {
            const off = respawnOffset(rand);
            const dist = Math.hypot(off.x, off.z);
            expect(dist).toBeLessThanOrEqual(S.combatRespawnRadius + 1e-9);
        }
    });

    it("is deterministic for a given rng", () => {
        const rand = (() => {
            const seq = [0.25, 0.5];
            let i = 0;
            return () => seq[i++];
        })();
        const off = respawnOffset(rand);
        const angle = 0.25 * Math.PI * 2;
        const r = Math.sqrt(0.5) * S.combatRespawnRadius;
        expect(off.x).toBeCloseTo(Math.cos(angle) * r, 8);
        expect(off.z).toBeCloseTo(Math.sin(angle) * r, 8);
    });
});

describe("HealthState", () => {
    let controller, spells, health;

    beforeEach(() => {
        controller = fakeController();
        spells = fakeSpells();
        health = new HealthState(controller, spells);
    });

    it("starts at the configured max HP", () => {
        expect(health.hp).toBe(S.combatHpMax);
        expect(health.knockedOut).toBe(false);
        expect(health.frozen).toBe(false);
    });

    it("subtracts damage and applies a knockback impulse", () => {
        health.applyHit({ key: 1, damage: 20, knock: { x: 3, z: -4 }, freeze: 0 });
        expect(health.hp).toBe(S.combatHpMax - 20);
        expect(controller.velocity.x).toBe(3);
        expect(controller.velocity.z).toBe(-4);
    });

    it("clamps HP at zero rather than going negative", () => {
        health.applyHit({ key: 3, damage: S.combatHpMax + 500, knock: null, freeze: 0 });
        expect(health.hp).toBe(0);
    });

    it("sets a freeze timer without knocking the player out", () => {
        health.applyHit({ key: 4, damage: 10, knock: null, freeze: 2.5 });
        expect(health.frozen).toBe(true);
        expect(health.knockedOut).toBe(false);
        expect(spells.canceled).toBe(false);
    });

    it("knocks out and cancels active spells when HP reaches zero", () => {
        let koFired = false;
        health.onKnockedOut = () => (koFired = true);
        health.applyHit({ key: 3, damage: S.combatHpMax, knock: null, freeze: 0 });
        expect(health.knockedOut).toBe(true);
        expect(spells.canceled).toBe(true);
        expect(koFired).toBe(true);
    });

    it("ignores further hits once already knocked out", () => {
        health.applyHit({ key: 3, damage: S.combatHpMax, knock: null, freeze: 0 });
        health.applyHit({ key: 1, damage: 999, knock: { x: 50, z: 50 }, freeze: 0 });
        expect(health.hp).toBe(0);
        expect(controller.velocity.x).toBe(0);
        expect(controller.velocity.z).toBe(0);
    });

    it("update() drives controller.frozen and spells.inputEnabled from blocked state", () => {
        health.applyHit({ key: 4, damage: 5, knock: null, freeze: 1.0 });
        health.update(0.016);
        expect(controller.frozen).toBe(true);
        expect(spells.inputEnabled).toBe(false);

        health.update(2.0); // outlasts the freeze
        expect(health.frozen).toBe(false);
        expect(controller.frozen).toBe(false);
        expect(spells.inputEnabled).toBe(true);
    });

    it("heal() restores HP capped at max", () => {
        health.applyHit({ key: 1, damage: 40, knock: null, freeze: 0 });
        health.heal(15);
        expect(health.hp).toBe(S.combatHpMax - 40 + 15);

        health.heal(1000);
        expect(health.hp).toBe(S.combatHpMax);
    });

    it("heal() is a no-op while knocked out", () => {
        health.applyHit({ key: 3, damage: S.combatHpMax, knock: null, freeze: 0 });
        health.heal(50);
        expect(health.hp).toBe(0);
    });

    it("respawns at full health near the origin once the knockout timer elapses", () => {
        let respawned = false;
        health.onRespawn = () => (respawned = true);
        health.applyHit({ key: 3, damage: S.combatHpMax, knock: null, freeze: 0 });

        health.update(S.combatKoDuration - 0.01);
        expect(health.knockedOut).toBe(true);
        expect(respawned).toBe(false);

        health.update(0.02);
        expect(health.knockedOut).toBe(false);
        expect(health.hp).toBe(S.combatHpMax);
        expect(respawned).toBe(true);
        expect(Math.hypot(controller.position.x, controller.position.z))
            .toBeLessThanOrEqual(S.combatRespawnRadius + 1e-9);
        expect(controller.velocity.x).toBe(0);
        expect(controller.velocity.z).toBe(0);
    });
});
