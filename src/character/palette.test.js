import { describe, it, expect } from "vitest";
import { paletteForIndex, CHAR_PALETTES } from "./palette.js";
import { PALETTE } from "./character.js";

describe("paletteForIndex", () => {
    it("is deterministic for the same index", () => {
        const a = paletteForIndex(2);
        const b = paletteForIndex(2);
        expect(Array.from(a.albedo)).toEqual(Array.from(b.albedo));
    });

    it("returns full-length arrays matching the base palette shape", () => {
        const p = paletteForIndex(0);
        expect(p.albedo.length).toBe(32);
        expect(p.params.length).toBe(32);
    });

    it("index 0 (Indigo, angle 0) reproduces the base palette exactly", () => {
        const p = paletteForIndex(0);
        for (let i = 0; i < 8; i++) {
            for (let k = 0; k < 4; k++) {
                expect(p.albedo[i * 4 + k]).toBeCloseTo(PALETTE[i][k], 5);
            }
        }
    });

    it("wraps out-of-range indices rather than throwing", () => {
        expect(() => paletteForIndex(-1)).not.toThrow();
        expect(() => paletteForIndex(CHAR_PALETTES.length + 3)).not.toThrow();
        expect(Array.from(paletteForIndex(-1).albedo)).toEqual(
            Array.from(paletteForIndex(CHAR_PALETTES.length - 1).albedo)
        );
    });

    it("keeps roughness/param channels untouched by the hue rotation", () => {
        const p = paletteForIndex(3);
        expect(p.albedo[3]).toBeCloseTo(PALETTE[0][3], 5);
    });

    it("gives every curated palette a distinct robe hue", () => {
        const reds = CHAR_PALETTES.map((_, i) => paletteForIndex(i).albedo[0]);
        expect(new Set(reds.map((r) => r.toFixed(4))).size).toBe(CHAR_PALETTES.length);
    });
});
