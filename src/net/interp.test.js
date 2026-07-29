import { describe, it, expect } from "vitest";
import { lerpAngle, lerpGaitPhase, lerpSnapshot } from "./interp.js";

describe("lerpAngle", () => {
    it("interpolates linearly across a small gap", () => {
        expect(lerpAngle(0, 1, 0.5)).toBeCloseTo(0.5, 5);
    });

    it("takes the shortest path across the wrap boundary", () => {
        const a = Math.PI - 0.1;
        const b = -Math.PI + 0.1;
        const mid = lerpAngle(a, b, 0.5);
        // Shortest path crosses PI; the midpoint should be near +/-PI, not 0.
        expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(0.05);
    });
});

describe("lerpGaitPhase", () => {
    it("interpolates linearly within one cycle", () => {
        expect(lerpGaitPhase(0.2, 0.6, 0.5)).toBeCloseTo(0.4, 5);
    });

    it("wraps the short way across the 0/1 boundary", () => {
        // From 0.9 to 0.1 the short way is forward through 1.0 -> 0.0 -> 0.1,
        // not backward through the whole cycle.
        const mid = lerpGaitPhase(0.9, 0.1, 0.5);
        expect(mid).toBeCloseTo(0.0, 1);
    });
});

describe("lerpSnapshot", () => {
    const a = {
        x: 0, y: 0, z: 0, vx: 0, vz: 0, ax: 0, az: 0,
        facing: 0, surf: 0, lean: -1, carve: 0, gaitPhase: 0,
        stepping: true, speed: 0, cast: 0, cax: 0, cay: 0, caz: 1,
    };
    const b = {
        x: 10, y: 2, z: -4, vx: 2, vz: 4, ax: 0, az: 0,
        facing: 1, surf: 1, lean: 1, carve: 1, gaitPhase: 0.5,
        stepping: false, speed: 5, cast: 1, cax: 1, cay: 0, caz: 0,
    };

    it("lerps numeric fields componentwise", () => {
        const out = lerpSnapshot(a, b, 0.5);
        expect(out.x).toBeCloseTo(5, 5);
        expect(out.y).toBeCloseTo(1, 5);
        expect(out.speed).toBeCloseTo(2.5, 5);
        expect(out.cast).toBeCloseTo(0.5, 5);
    });

    it("takes discrete fields from the later snapshot", () => {
        const out = lerpSnapshot(a, b, 0.5);
        expect(out.stepping).toBe(false);
    });

    it("returns snapA unchanged at t=0 and snapB unchanged at t=1", () => {
        expect(lerpSnapshot(a, b, 0).x).toBe(0);
        expect(lerpSnapshot(a, b, 1).x).toBe(10);
    });
});
