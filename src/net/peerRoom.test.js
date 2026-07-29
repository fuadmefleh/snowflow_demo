import { describe, it, expect } from "vitest";
import { randomCode } from "./peerRoom.js";

describe("randomCode", () => {
    it("is 5 characters long", () => {
        expect(randomCode()).toHaveLength(5);
    });

    it("only uses unambiguous uppercase alphanumerics", () => {
        for (let i = 0; i < 200; i++) {
            expect(randomCode()).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/);
        }
    });

    it("is not the same every time", () => {
        const codes = new Set();
        for (let i = 0; i < 50; i++) codes.add(randomCode());
        expect(codes.size).toBeGreaterThan(1);
    });
});
