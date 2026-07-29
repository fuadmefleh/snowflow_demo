import { describe, it, expect } from "vitest";
import { paletteForPeer } from "./palette.js";

describe("paletteForPeer", () => {
    it("is deterministic for the same peer id", () => {
        const a = paletteForPeer("peer-abc123");
        const b = paletteForPeer("peer-abc123");
        expect(Array.from(a.albedo)).toEqual(Array.from(b.albedo));
        expect(Array.from(a.params)).toEqual(Array.from(b.params));
    });

    it("returns full-length arrays matching the base palette shape", () => {
        const p = paletteForPeer("x");
        expect(p.albedo.length).toBe(32);
        expect(p.params.length).toBe(32);
    });

    it("shifts the hue differently for different peer ids", () => {
        const a = paletteForPeer("alice");
        const b = paletteForPeer("bob");
        // Slot 0 (robe) red channel should differ between two arbitrary ids.
        expect(a.albedo[0]).not.toBeCloseTo(b.albedo[0], 6);
    });

    it("keeps roughness/param channels untouched by the hue rotation", () => {
        // The 4th float of each palette slot (index 3, 7, 11, ...) is
        // roughness, not colour, and must survive unchanged.
        const p = paletteForPeer("carol");
        expect(p.albedo[3]).toBeCloseTo(0.80, 5); // PALETTE[0][3]
    });
});
