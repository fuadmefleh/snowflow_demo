import { describe, it, expect } from "vitest";
import { paletteForPeer, paletteIndexForPeer } from "./palette.js";
import { CHAR_PALETTES } from "../character/palette.js";

describe("paletteIndexForPeer", () => {
    it("is deterministic for the same peer id", () => {
        expect(paletteIndexForPeer("peer-abc123")).toBe(paletteIndexForPeer("peer-abc123"));
    });

    it("always lands within CHAR_PALETTES", () => {
        for (const id of ["alice", "bob", "carol", "peer-42", ""]) {
            const idx = paletteIndexForPeer(id);
            expect(idx).toBeGreaterThanOrEqual(0);
            expect(idx).toBeLessThan(CHAR_PALETTES.length);
        }
    });

    it("doesn't map every id to the same palette", () => {
        const ids = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi"];
        const indices = new Set(ids.map(paletteIndexForPeer));
        expect(indices.size).toBeGreaterThan(1);
    });
});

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

    it("keeps roughness/param channels untouched by the hue rotation", () => {
        // The 4th float of each palette slot (index 3, 7, 11, ...) is
        // roughness, not colour, and must survive unchanged.
        const p = paletteForPeer("carol");
        expect(p.albedo[3]).toBeCloseTo(0.80, 5); // PALETTE[0][3]
    });
});
