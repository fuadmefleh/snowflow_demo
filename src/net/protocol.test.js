import { describe, it, expect } from "vitest";
import { MSG, clampBrush, clampMotion, clampSpellPayload, clampProfile, clampHitPayload } from "./protocol.js";
import { CHARACTER_VARIANTS } from "../character/variants.js";
import { CHAR_PALETTES } from "../character/palette.js";
import { SAGE_CLASSES } from "../character/classes.js";

describe("MSG", () => {
    it("has one string constant per message type", () => {
        expect(MSG.HELLO).toBe("hello");
        expect(MSG.BYE).toBe("bye");
        expect(MSG.MOTION).toBe("motion");
        expect(MSG.BRUSH).toBe("brush");
        expect(MSG.SPELL).toBe("spell");
        expect(MSG.PROFILE).toBe("profile");
        expect(MSG.HIT).toBe("hit");
    });
});

describe("clampBrush", () => {
    it("passes through an already-valid brush call", () => {
        const args = [10, -4, 0.3, 0.2, 0.1, 0.9, 0, 1.2, 1.7, 0.85];
        expect(clampBrush(args)).toEqual(args);
    });

    it("clamps radius, berm, compression, ice, elongation and edge to safe ranges", () => {
        const args = [0, 0, 999, -5, -5, 5, 5, 0, 999, -5];
        const out = clampBrush(args);
        expect(out[2]).toBe(5);    // radius clamped to max 5
        expect(out[3]).toBeGreaterThanOrEqual(-3); // depth clamped to [-3, 3]
        expect(out[4]).toBe(0);    // berm clamped to [0, 3], negative -> 0
        expect(out[5]).toBe(1);    // compression clamped to [0, 1]
        expect(out[6]).toBe(1);    // ice clamped to [0, 1]
        expect(out[8]).toBe(4);    // elongation clamped to [0.3, 4]
        expect(out[9]).toBe(0);    // edge clamped to [0, 1]
    });

    it("rejects a non-finite or too-short payload by returning null", () => {
        expect(clampBrush([1, 2, NaN, 4, 5, 6, 7, 8, 9, 10])).toBeNull();
        expect(clampBrush([1, 2, 3])).toBeNull();
        expect(clampBrush("not an array")).toBeNull();
    });
});

describe("clampMotion", () => {
    const valid = {
        x: 12, y: 3, z: -8, vx: 1, vz: -2, ax: 0, az: 5,
        facing: 1.2, surf: 0.5, lean: -0.3, carve: 0.2,
        gaitPhase: 0.75, stepping: true, speed: 4.1, cast: 0.8,
        cax: 0, cay: 0, caz: 1,
    };

    it("passes through an already-valid state", () => {
        expect(clampMotion(valid)).toEqual(valid);
    });

    it("clamps 0..1 fields and wraps gaitPhase into [0, 1)", () => {
        const out = clampMotion({ ...valid, surf: 4, cast: -2, gaitPhase: 1.75 });
        expect(out.surf).toBe(1);
        expect(out.cast).toBe(0);
        expect(out.gaitPhase).toBeCloseTo(0.75, 5);
    });

    it("returns null for a malformed payload", () => {
        expect(clampMotion({ ...valid, x: "nope" })).toBeNull();
        expect(clampMotion(null)).toBeNull();
    });
});

describe("clampSpellPayload", () => {
    it("renormalises Sweep's aim direction rather than trusting it", () => {
        const out = clampSpellPayload(1, { ax: 6, az: 8 }); // not a unit vector
        expect(out.ax).toBeCloseTo(0.6, 5);
        expect(out.az).toBeCloseTo(0.8, 5);
    });

    it("accepts only the two valid Ribbon events", () => {
        expect(clampSpellPayload(2, { event: "hold_start" })).toEqual({ event: "hold_start" });
        expect(clampSpellPayload(2, { event: "release" })).toEqual({ event: "release" });
        expect(clampSpellPayload(2, { event: "bogus" })).toBeNull();
    });

    it("clamps out-of-range Bloom/Crystallise world coordinates", () => {
        const out = clampSpellPayload(3, { x: 99999, y: -99999, z: 5 });
        expect(out.x).toBe(1000);
        expect(out.y).toBe(-1000);
        expect(out.z).toBe(5);
        expect(clampSpellPayload(4, { x: 1, y: 2, z: 3 })).toEqual({ x: 1, y: 2, z: 3 });
    });

    it("returns an empty object for Vortex regardless of payload contents", () => {
        expect(clampSpellPayload(5, { anything: "ignored" })).toEqual({});
        expect(clampSpellPayload(5, {})).toEqual({});
    });

    it("validates the class signature skill's combined aim + target payload", () => {
        const out = clampSpellPayload(6, { ax: 3, az: 4, tx: 99999, ty: 2, tz: -99999 });
        expect(out.ax).toBeCloseTo(0.6, 5);
        expect(out.az).toBeCloseTo(0.8, 5);
        expect(out.tx).toBe(1000);
        expect(out.ty).toBe(2);
        expect(out.tz).toBe(-1000);
        expect(clampSpellPayload(6, {})).toBeNull();
        expect(clampSpellPayload(6, { ax: 1, az: 0 })).toBeNull(); // missing target point
    });

    it("returns null for an invalid key or a malformed payload", () => {
        expect(clampSpellPayload(0, { x: 1, y: 1, z: 1 })).toBeNull();
        expect(clampSpellPayload(7, {})).toBeNull();
        expect(clampSpellPayload(1.5, {})).toBeNull();
        expect(clampSpellPayload(1, null)).toBeNull();
        expect(clampSpellPayload(3, { x: "nope", y: 1, z: 1 })).toBeNull();
    });
});

describe("clampProfile", () => {
    it("passes through a valid profile", () => {
        expect(clampProfile({ variant: 1, paletteIndex: 2, sageClass: 3 }))
            .toEqual({ variant: 1, paletteIndex: 2, sageClass: 3 });
    });

    it("accepts every real variant, palette and sage class index", () => {
        for (let v = 0; v < CHARACTER_VARIANTS.length; v++) {
            for (let p = 0; p < CHAR_PALETTES.length; p++) {
                for (let c = 0; c < SAGE_CLASSES.length; c++) {
                    expect(clampProfile({ variant: v, paletteIndex: p, sageClass: c }))
                        .toEqual({ variant: v, paletteIndex: p, sageClass: c });
                }
            }
        }
    });

    it("rejects out-of-range, non-integer or missing fields", () => {
        expect(clampProfile({ variant: -1, paletteIndex: 0, sageClass: 0 })).toBeNull();
        expect(clampProfile({ variant: CHARACTER_VARIANTS.length, paletteIndex: 0, sageClass: 0 })).toBeNull();
        expect(clampProfile({ variant: 0, paletteIndex: CHAR_PALETTES.length, sageClass: 0 })).toBeNull();
        expect(clampProfile({ variant: 0, paletteIndex: 0, sageClass: -1 })).toBeNull();
        expect(clampProfile({ variant: 0, paletteIndex: 0, sageClass: SAGE_CLASSES.length })).toBeNull();
        expect(clampProfile({ variant: 1.5, paletteIndex: 0, sageClass: 0 })).toBeNull();
        expect(clampProfile({ variant: 0, paletteIndex: 0 })).toBeNull();
        expect(clampProfile({ variant: 0 })).toBeNull();
        expect(clampProfile(null)).toBeNull();
        expect(clampProfile("nope")).toBeNull();
    });
});

describe("clampHitPayload", () => {
    it("passes through a valid hit with a knockback vector", () => {
        const out = clampHitPayload({ targetId: "peer-1", key: 3, damage: 34, knock: { x: 5, z: -5 }, freeze: 0 });
        expect(out).toEqual({ targetId: "peer-1", key: 3, damage: 34, knock: { x: 5, z: -5 }, freeze: 0 });
    });

    it("accepts a null knock (e.g. Crystallise's freeze-only hit)", () => {
        const out = clampHitPayload({ targetId: "peer-1", key: 4, damage: 10, knock: null, freeze: 2.5 });
        expect(out).toEqual({ targetId: "peer-1", key: 4, damage: 10, knock: null, freeze: 2.5 });
    });

    it("defaults a missing freeze to 0", () => {
        const out = clampHitPayload({ targetId: "peer-1", key: 1, damage: 12, knock: { x: 1, z: 0 } });
        expect(out.freeze).toBe(0);
    });

    it("clamps damage, knock and freeze to safe ranges", () => {
        const out = clampHitPayload({
            targetId: "peer-1", key: 5, damage: 99999,
            knock: { x: 9999, z: -9999 }, freeze: 9999,
        });
        expect(out.damage).toBe(100);
        expect(out.knock).toEqual({ x: 40, z: -40 });
        expect(out.freeze).toBe(10);
    });

    it("accepts key 6, the class signature skill", () => {
        const out = clampHitPayload({ targetId: "peer-1", key: 6, damage: 20, knock: { x: 3, z: 0 }, freeze: 0 });
        expect(out).toEqual({ targetId: "peer-1", key: 6, damage: 20, knock: { x: 3, z: 0 }, freeze: 0 });
    });

    it("rejects a malformed payload", () => {
        expect(clampHitPayload(null)).toBeNull();
        expect(clampHitPayload({ targetId: "", key: 1, damage: 1 })).toBeNull();
        expect(clampHitPayload({ targetId: "p", key: 0, damage: 1 })).toBeNull();
        expect(clampHitPayload({ targetId: "p", key: 7, damage: 1 })).toBeNull();
        expect(clampHitPayload({ targetId: "p", key: 1.5, damage: 1 })).toBeNull();
        expect(clampHitPayload({ targetId: "p", key: 1, damage: "nope" })).toBeNull();
        expect(clampHitPayload({ targetId: "p", key: 1, damage: 1, knock: { x: "nope", z: 0 } })).toBeNull();
        expect(clampHitPayload({ targetId: "p", key: 1, damage: 1, knock: "nope" })).toBeNull();
    });
});
