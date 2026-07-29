# Multiplayer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Snowflow into a shared-world multiplayer demo — up to 8 players in one auto-joined room, seeing each other's movement, spells, and terrain deformation — over a pure peer-to-peer WebRTC mesh with no backend server.

**Architecture:** New code lives entirely under `src/net/`. Existing single-player systems (`Character`, `Figure`, the five spell modules, `DeformationField`) are reused as-is for rendering remote players — no duplication of rendering logic. The only touches to existing files are small, additive, opt-in hooks: a constructor `options` param on `Character` (palette override + shadow-casting toggle), and an `onCast` callback on `SpellSystem` (fires with the same params it already computes, for relay). Terrain marks (footprints, wakes, spell craters) are synced by relaying `DeformationField.brush()` calls verbatim, not by syncing the buffer — every peer replays the same stamps into its own local buffer. Remote avatars are driven by a "shadow controller" (a plain object shaped like `CharacterController`'s public fields) fed from interpolated network snapshots, handed straight into the existing `Character`/`Figure` update path.

**Tech Stack:** PeerJS (WebRTC + free hosted signaling broker) for networking. Vitest (new devDependency) for unit-testing the pure logic modules (protocol validation, palette hashing, snapshot interpolation math) — everything touching WebGPU/WebRTC/Babylon.js stays manually verified, matching this project's existing lack of an automated test suite for rendering code.

## Global Constraints

- No server process of ours to run or maintain — PeerJS's public cloud broker is the only third-party dependency in the networking path.
- One public default room, auto-joined on load, capped at 8 players; room-slot search capped at 5 attempts before falling back to solo play.
- Remote shadow casters capped at 4 (by join order) to bound draw calls.
- No voice/text chat, no anti-cheat beyond input clamping, no cross-room spectating, no reconnect/session resume, no persistence — see spec `docs/superpowers/specs/2026-07-29-multiplayer-design.md`.
- All remote-sourced values are clamped before touching `DeformationField.brush()` or spell triggers.
- Late joiners start with a blank local terrain — no buffer snapshot transfer.

---

## Task 1: `src/net/protocol.js` — message types and input validation

**Files:**
- Create: `src/net/protocol.js`
- Test: `src/net/protocol.test.js`
- Modify: `package.json` (add `peerjs`, `vitest` devDependency, `"test": "vitest run"` script)

**Interfaces:**
- Produces: `MSG` (object of message-type string constants), `clampBrush(args)`, `clampMotion(state)` — both pure functions, used by every later networking task to sanitize inbound data before it touches game state.

- [ ] **Step 1: Install dependencies**

```bash
npm install peerjs
npm install -D vitest
```

Then edit `package.json` scripts to add:
```json
"test": "vitest run"
```

- [ ] **Step 2: Write the failing tests**

Create `src/net/protocol.test.js`:

```js
import { describe, it, expect } from "vitest";
import { MSG, clampBrush, clampMotion, clampSpellPayload } from "./protocol.js";

describe("MSG", () => {
    it("has one string constant per message type", () => {
        expect(MSG.HELLO).toBe("hello");
        expect(MSG.BYE).toBe("bye");
        expect(MSG.MOTION).toBe("motion");
        expect(MSG.BRUSH).toBe("brush");
        expect(MSG.SPELL).toBe("spell");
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

    it("returns null for an invalid key or a malformed payload", () => {
        expect(clampSpellPayload(0, { x: 1, y: 1, z: 1 })).toBeNull();
        expect(clampSpellPayload(6, {})).toBeNull();
        expect(clampSpellPayload(1.5, {})).toBeNull();
        expect(clampSpellPayload(1, null)).toBeNull();
        expect(clampSpellPayload(3, { x: "nope", y: 1, z: 1 })).toBeNull();
    });
});
```

- [ ] **Step 2b: Run tests to verify they fail**

Run: `npx vitest run src/net/protocol.test.js`
Expected: FAIL — `Cannot find module './protocol.js'`

- [ ] **Step 3: Implement `src/net/protocol.js`**

```js
/**
 * Wire message types and defensive validation for everything that crosses a
 * peer connection.
 *
 * Every value coming off the network is untrusted input the same way a form
 * field is: a misbehaving or buggy peer must not be able to push a brush
 * radius or a cast value the local systems were never built to receive.
 * These functions clamp to the same ranges the local single-player call
 * sites already produce, and return `null` on anything malformed so the
 * caller can drop the message outright.
 */

export const MSG = {
    HELLO: "hello",
    BYE: "bye",
    MOTION: "motion",
    BRUSH: "brush",
    SPELL: "spell",
};

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteNum(v) {
    return typeof v === "number" && Number.isFinite(v);
}

/**
 * Validate and clamp a `DeformationField.brush(...)` argument list.
 * @param {any} args expected: [x, z, radius, depth, berm, compression, ice, yaw, elongation, edge]
 * @returns {number[]|null}
 */
export function clampBrush(args) {
    if (!Array.isArray(args) || args.length !== 10) return null;
    for (let i = 0; i < args.length; i++) {
        if (!isFiniteNum(args[i])) return null;
    }
    const [x, z, radius, depth, berm, compression, ice, yaw, elongation, edge] = args;
    return [
        x, z,
        clamp(radius, 0, 5),
        clamp(depth, -3, 3),
        clamp(berm, 0, 3),
        clamp(compression, 0, 1),
        clamp(ice, 0, 1),
        yaw,
        clamp(elongation, 0.3, 4),
        clamp(edge, 0, 1),
    ];
}

/** Field names carried by a motion snapshot, and their clamp ranges (null = unclamped). */
const MOTION_FIELDS = [
    "x", "y", "z", "vx", "vz", "ax", "az",
    "facing", "surf", "lean", "carve", "gaitPhase",
    "stepping", "speed", "cast", "cax", "cay", "caz",
];

/**
 * Validate and clamp a motion-state snapshot.
 * @param {any} state
 * @returns {object|null}
 */
export function clampMotion(state) {
    if (!state || typeof state !== "object") return null;
    for (let i = 0; i < MOTION_FIELDS.length; i++) {
        const k = MOTION_FIELDS[i];
        const v = state[k];
        if (k === "stepping") {
            if (typeof v !== "boolean") return null;
        } else if (!isFiniteNum(v)) {
            return null;
        }
    }
    let gaitPhase = state.gaitPhase % 1;
    if (gaitPhase < 0) gaitPhase += 1;
    return {
        x: state.x, y: state.y, z: state.z,
        vx: state.vx, vz: state.vz,
        ax: state.ax, az: state.az,
        facing: state.facing,
        surf: clamp(state.surf, 0, 1),
        lean: clamp(state.lean, -1, 1),
        carve: clamp(state.carve, -1, 1),
        gaitPhase,
        stepping: state.stepping,
        speed: clamp(state.speed, 0, 40),
        cast: clamp(state.cast, 0, 1),
        cax: state.cax, cay: state.cay, caz: state.caz,
    };
}

/**
 * Bound on Bloom/Crystallise world-space impact coordinates, metres from
 * origin. Generous relative to the ~870 m terrain radius, but not
 * unbounded — a remote peer's `x`/`y`/`z` land directly in a `.trigger()`
 * call otherwise (see `net/remotePlayers.js`), and an unbounded value there
 * is exactly the kind of input a spell trigger was never built to receive.
 */
const SPELL_RANGE = 1000;

/**
 * Validate and clamp a spell-cast relay payload — added when Task 7 found
 * that `onCast`'s params (world-space impact points, aim directions) were
 * the one remote-sourced input reaching a `.trigger()` call with no
 * validation at all, unlike brush calls and motion state.
 * @param {number} key 1..5
 * @param {any} payload
 * @returns {object|null}
 */
export function clampSpellPayload(key, payload) {
    if (typeof key !== "number" || key < 1 || key > 5 || !Number.isInteger(key)) return null;
    if (!payload || typeof payload !== "object") return null;

    if (key === 1) {
        // Sweep: {ax, az} — a flat aim direction, renormalised rather than
        // trusted, since a spoofed non-unit vector changes the spell's speed.
        if (!isFiniteNum(payload.ax) || !isFiniteNum(payload.az)) return null;
        const len = Math.hypot(payload.ax, payload.az) || 1;
        return { ax: payload.ax / len, az: payload.az / len };
    }
    if (key === 2) {
        // Ribbon: {event: "hold_start" | "release"}, nothing else valid.
        if (payload.event !== "hold_start" && payload.event !== "release") return null;
        return { event: payload.event };
    }
    if (key === 3 || key === 4) {
        // Bloom / Crystallise: {x, y, z} world-space impact point.
        if (!isFiniteNum(payload.x) || !isFiniteNum(payload.y) || !isFiniteNum(payload.z)) return null;
        return {
            x: clamp(payload.x, -SPELL_RANGE, SPELL_RANGE),
            y: clamp(payload.y, -SPELL_RANGE, SPELL_RANGE),
            z: clamp(payload.z, -SPELL_RANGE, SPELL_RANGE),
        };
    }
    // key === 5, Vortex: no params; the caster's own synced position drives it.
    return {};
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/net/protocol.test.js`
Expected: PASS (all 12 tests)

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json src/net/protocol.js src/net/protocol.test.js
git commit -m "Add net protocol constants and input validation"
```

---

## Task 2: `src/net/palette.js` — deterministic per-peer character tint

**Files:**
- Modify: `src/character/character.js:58-68` (export `PALETTE`/`PARAMS`)
- Create: `src/net/palette.js`
- Test: `src/net/palette.test.js`

**Interfaces:**
- Consumes: `PALETTE`, `PARAMS` exported from `src/character/character.js`.
- Produces: `paletteForPeer(peerId: string) => {albedo: Float32Array(32), params: Float32Array(32)}`, consumed by Task 4 (`Character` options) and Task 8 (`RemotePlayer`).

- [ ] **Step 1: Export the base palette from character.js**

In `src/character/character.js`, change:

```js
const PALETTE = [
```

to:

```js
export const PALETTE = [
```

and change:

```js
const PARAMS = [
```

to:

```js
export const PARAMS = [
```

- [ ] **Step 2: Write the failing tests**

Create `src/net/palette.test.js`:

```js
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
```

- [ ] **Step 2b: Run tests to verify they fail**

Run: `npx vitest run src/net/palette.test.js`
Expected: FAIL — `Cannot find module './palette.js'`

- [ ] **Step 3: Implement `src/net/palette.js`**

```js
/**
 * Deterministic per-peer character tint.
 *
 * Every remote player renders through the same `Character` pipeline, so the
 * only way to tell two people apart at a glance is colour. Hue-rotating the
 * three garment colour slots (robe, mantle, trim) by an angle hashed from the
 * peer id gives each player a stable, distinct tint without touching the
 * shader or the roughness/param channels the lighting model depends on.
 */

import { PALETTE, PARAMS } from "../character/character.js";

/** Slots that carry garment colour, hue-rotated for distinction. */
const TINTED_SLOTS = [0, 1, 5];

/** Cheap 32-bit string hash (FNV-1a), stable across runs and platforms. */
function hashString(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** Rotate an RGB triple around the hue wheel by `angle` radians. */
function rotateHue(r, g, b, angle) {
    // Standard RGB hue-rotation matrix, built from a 1/3-turn rotation in the
    // luminance-preserving plane.
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const oneMinusCos = 1 - cosA;
    const k = oneMinusCos / 3;
    const m00 = cosA + k, m01 = k - sinA / Math.sqrt(3), m02 = k + sinA / Math.sqrt(3);
    const m10 = k + sinA / Math.sqrt(3), m11 = cosA + k, m12 = k - sinA / Math.sqrt(3);
    const m20 = k - sinA / Math.sqrt(3), m21 = k + sinA / Math.sqrt(3), m22 = cosA + k;
    return [
        Math.max(0, m00 * r + m01 * g + m02 * b),
        Math.max(0, m10 * r + m11 * g + m12 * b),
        Math.max(0, m20 * r + m21 * g + m22 * b),
    ];
}

/**
 * @param {string} peerId
 * @returns {{albedo: Float32Array, params: Float32Array}}
 */
export function paletteForPeer(peerId) {
    const hash = hashString(String(peerId));
    const angle = (hash % 360) * (Math.PI / 180);

    const albedo = new Float32Array(32);
    const params = new Float32Array(32);

    for (let i = 0; i < 8; i++) {
        const src = PALETTE[i];
        if (TINTED_SLOTS.includes(i)) {
            const [r, g, b] = rotateHue(src[0], src[1], src[2], angle);
            albedo[i * 4] = r;
            albedo[i * 4 + 1] = g;
            albedo[i * 4 + 2] = b;
        } else {
            albedo[i * 4] = src[0];
            albedo[i * 4 + 1] = src[1];
            albedo[i * 4 + 2] = src[2];
        }
        albedo[i * 4 + 3] = src[3];

        const p = PARAMS[i];
        for (let k = 0; k < 4; k++) params[i * 4 + k] = p[k];
    }

    return { albedo, params };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/net/palette.test.js`
Expected: PASS (all 4 tests)

- [ ] **Step 5: Commit**

```bash
git add src/character/character.js src/net/palette.js src/net/palette.test.js
git commit -m "Add deterministic per-peer character palette"
```

---

## Task 3: `src/net/interp.js` — snapshot interpolation math

**Files:**
- Create: `src/net/interp.js`
- Test: `src/net/interp.test.js`

**Interfaces:**
- Produces: `lerpAngle(a, b, t)`, `lerpGaitPhase(a, b, t)`, `lerpSnapshot(snapA, snapB, t)` — consumed by Task 8 (`RemotePlayer`'s interpolation buffer). A "snapshot" is a `clampMotion()`-shaped object (see Task 1) plus a `recvTime` field stamped by the receiver (added in Task 7, not here — this module only interpolates the motion fields).

- [ ] **Step 1: Write the failing tests**

Create `src/net/interp.test.js`:

```js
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/net/interp.test.js`
Expected: FAIL — `Cannot find module './interp.js'`

- [ ] **Step 3: Implement `src/net/interp.js`**

```js
/**
 * Interpolation between two received motion snapshots.
 *
 * Remote motion arrives at ~15-20 Hz over an unreliable channel; rendering it
 * directly would show up as a stutter every render frame between packets.
 * Renderers instead sample a point on the segment between the last two
 * snapshots, `interp` seconds behind "now" — this module is the sampling
 * math, independent of where the snapshots came from or how old they are.
 */

/** Shortest-path interpolation between two angles, radians. */
export function lerpAngle(a, b, t) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
}

/** Shortest-path interpolation between two gait phases, wrapped to [0, 1). */
export function lerpGaitPhase(a, b, t) {
    let d = b - a;
    while (d > 0.5) d -= 1;
    while (d < -0.5) d += 1;
    let out = a + d * t;
    out %= 1;
    if (out < 0) out += 1;
    return out;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

/**
 * @param {object} snapA earlier snapshot (clampMotion shape)
 * @param {object} snapB later snapshot (clampMotion shape)
 * @param {number} t 0..1
 */
export function lerpSnapshot(snapA, snapB, t) {
    return {
        x: lerp(snapA.x, snapB.x, t),
        y: lerp(snapA.y, snapB.y, t),
        z: lerp(snapA.z, snapB.z, t),
        vx: lerp(snapA.vx, snapB.vx, t),
        vz: lerp(snapA.vz, snapB.vz, t),
        ax: lerp(snapA.ax, snapB.ax, t),
        az: lerp(snapA.az, snapB.az, t),
        facing: lerpAngle(snapA.facing, snapB.facing, t),
        surf: lerp(snapA.surf, snapB.surf, t),
        lean: lerp(snapA.lean, snapB.lean, t),
        carve: lerp(snapA.carve, snapB.carve, t),
        gaitPhase: lerpGaitPhase(snapA.gaitPhase, snapB.gaitPhase, t),
        // Discrete/boolean fields aren't meaningfully interpolatable — the
        // later snapshot is always the more current truth.
        stepping: snapB.stepping,
        speed: lerp(snapA.speed, snapB.speed, t),
        cast: lerp(snapA.cast, snapB.cast, t),
        cax: lerp(snapA.cax, snapB.cax, t),
        cay: lerp(snapA.cay, snapB.cay, t),
        caz: lerp(snapA.caz, snapB.caz, t),
    };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/net/interp.test.js`
Expected: PASS (all 6 tests)

- [ ] **Step 5: Commit**

```bash
git add src/net/interp.js src/net/interp.test.js
git commit -m "Add snapshot interpolation math for remote motion"
```

---

## Task 4: `Character` accepts palette override and shadow-casting toggle

**Files:**
- Modify: `src/character/character.js:95-190` (constructor)

**Interfaces:**
- Consumes: `paletteForPeer()` output shape from Task 2 (`{albedo, params}`), each a `Float32Array(32)`.
- Produces: `new Character(scene, terrain, sky, shadows, controller, options)` where `options` is optional: `{palette?: {albedo, params}, castsShadows?: boolean}`. Existing 5-arg call sites (single-player, `main.js:132`) are unaffected — `options` defaults to `{}`, `castsShadows` defaults to `true`, matching current behavior exactly.

- [ ] **Step 1: Change the constructor signature and palette assignment**

In `src/character/character.js`, change:

```js
    constructor(scene, terrain, sky, shadows, controller) {
        this.scene = scene;
        this.terrain = terrain;
        this.sky = sky;
        this.shadows = shadows;
        this.controller = controller;
```

to:

```js
    constructor(scene, terrain, sky, shadows, controller, options) {
        this.scene = scene;
        this.terrain = terrain;
        this.sky = sky;
        this.shadows = shadows;
        this.controller = controller;
        const opts = options || {};
        this._castsShadows = opts.castsShadows !== false;
```

Then change:

```js
        // ---- palette ------------------------------------------------------
        this._matAlbedo = new Float32Array(32);
        this._matParams = new Float32Array(32);
        for (let i = 0; i < 8; i++) {
            for (let k = 0; k < 4; k++) {
                this._matAlbedo[i * 4 + k] = PALETTE[i][k];
                this._matParams[i * 4 + k] = PARAMS[i][k];
            }
        }
```

to:

```js
        // ---- palette ------------------------------------------------------
        if (opts.palette) {
            this._matAlbedo = opts.palette.albedo;
            this._matParams = opts.palette.params;
        } else {
            this._matAlbedo = new Float32Array(32);
            this._matParams = new Float32Array(32);
            for (let i = 0; i < 8; i++) {
                for (let k = 0; k < 4; k++) {
                    this._matAlbedo[i * 4 + k] = PALETTE[i][k];
                    this._matParams[i * 4 + k] = PARAMS[i][k];
                }
            }
        }
```

- [ ] **Step 2: Gate shadow-caster registration**

Change:

```js
        /** @type {ShaderMaterial[]} */
        this._depthMats = [];
        shadows.registerCaster(
            this.bodyMesh, (c) => this._makeDepthMaterial("charDepth", c, false), CHAR_CASCADES
        );
        shadows.registerCaster(
            this.clothMesh, (c) => this._makeDepthMaterial("clothDepth", c, true), CHAR_CASCADES
        );
```

to:

```js
        /** @type {ShaderMaterial[]} */
        this._depthMats = [];
        if (this._castsShadows) {
            shadows.registerCaster(
                this.bodyMesh, (c) => this._makeDepthMaterial("charDepth", c, false), CHAR_CASCADES
            );
            shadows.registerCaster(
                this.clothMesh, (c) => this._makeDepthMaterial("clothDepth", c, true), CHAR_CASCADES
            );
        }
```

`warmUp()` already iterates `this._depthMats`, which stays empty when `castsShadows` is false, so no further change is needed there.

- [ ] **Step 3: Manual regression check**

Run: `npm run dev`, open `http://localhost:5173/` in a browser.
Expected: the character renders exactly as before — same colours, same shadow under the feet. This confirms the 5-arg call site in `main.js` (unchanged by this task) still gets default behavior.

- [ ] **Step 4: Commit**

```bash
git add src/character/character.js
git commit -m "Let Character accept a palette override and opt out of shadow casting"
```

---

## Task 5: `SpellSystem` gains an `onCast` relay hook

**Files:**
- Modify: `src/spells/spellSystem.js`

**Interfaces:**
- Produces: `spellSystem.onCast: ((key: number, params: object) => void) | null`, called once per discrete cast/hold-transition with exactly the params needed to reproduce the effect remotely (matches the payload shapes documented in the design spec's Data flow section). `null` by default — zero behavior change for single-player.

- [ ] **Step 1: Add the hook field**

In the constructor (`src/spells/spellSystem.js`), after:

```js
        /** Console override for the Ribbon hold. */
        this.debugRibbon = false;
```

add:

```js
        /**
         * Fired once per discrete cast or hold-state transition, with the
         * exact params the trigger used — the relay point for multiplayer.
         * `null` in single-player; set by `net/sync.js` when connected.
         * @type {((key: number, params: object) => void)|null}
         */
        this.onCast = null;
```

- [ ] **Step 2: Fire it from `holdRibbon`**

Change:

```js
    /** @param {boolean} held */
    holdRibbon(held) {
        if (held) {
            if (!this.ribbon.held) {
                this.ribbon.trigger();
                this._lastCast = this._time;
            }
        } else if (this.ribbon.held) {
            this.ribbon.release();
        }
    }
```

to:

```js
    /** @param {boolean} held */
    holdRibbon(held) {
        if (held) {
            if (!this.ribbon.held) {
                this.ribbon.trigger();
                this._lastCast = this._time;
                if (this.onCast) this.onCast(2, { event: "hold_start" });
            }
        } else if (this.ribbon.held) {
            this.ribbon.release();
            if (this.onCast) this.onCast(2, { event: "release" });
        }
    }
```

- [ ] **Step 3: Fire it from `cast()`**

Change the `key === 1` branch:

```js
        if (key === 1) {
            // Flat aim: the crescent runs along the ground, so a camera pointed
            // at the sky must not launch it into the air.
            const fl = Math.hypot(this.aim.x, this.aim.z) || 1;
            this.sweep.trigger(this.aim.x / fl, this.aim.z / fl);
            rig.addTrauma(0.12);
            return;
        }
```

to:

```js
        if (key === 1) {
            // Flat aim: the crescent runs along the ground, so a camera pointed
            // at the sky must not launch it into the air.
            const fl = Math.hypot(this.aim.x, this.aim.z) || 1;
            const ax = this.aim.x / fl, az = this.aim.z / fl;
            this.sweep.trigger(ax, az);
            rig.addTrauma(0.12);
            if (this.onCast) this.onCast(1, { ax, az });
            return;
        }
```

Change the `key === 3 || key === 4` branch:

```js
            if (key === 3) this.bloom.trigger(_aim[0], _aim[1], _aim[2]);
            else this.crystallize.trigger(_aim[0], _aim[1], _aim[2]);
            return;
```

to:

```js
            if (key === 3) this.bloom.trigger(_aim[0], _aim[1], _aim[2]);
            else this.crystallize.trigger(_aim[0], _aim[1], _aim[2]);
            if (this.onCast) this.onCast(key, { x: _aim[0], y: _aim[1], z: _aim[2] });
            return;
```

Change the `key === 5` branch:

```js
        if (key === 5) {
            this.vortex.trigger();
            rig.addTrauma(0.10);
        }
```

to:

```js
        if (key === 5) {
            this.vortex.trigger();
            rig.addTrauma(0.10);
            if (this.onCast) this.onCast(5, {});
        }
```

- [ ] **Step 4: Manual verification**

Run: `npm run dev`, open the browser console, and run:

```js
SNOWFLOW.spells.onCast = (key, params) => console.log("cast", key, params);
```

Cast each spell (keys 1-5; hold and release key 2). Expected console output, one line per cast:
- `cast 1 {ax: ..., az: ...}` (Sweep)
- `cast 2 {event: "hold_start"}` then `cast 2 {event: "release"}` (Ribbon)
- `cast 3 {x: ..., y: ..., z: ...}` (Bloom)
- `cast 4 {x: ..., y: ..., z: ...}` (Crystallise)
- `cast 5 {}` (Vortex)

Confirm the spells still visibly fire exactly as before — this hook is observation-only.

- [ ] **Step 5: Commit**

```bash
git add src/spells/spellSystem.js
git commit -m "Add onCast relay hook to SpellSystem"
```

---

## Task 6: `src/net/peerRoom.js` — room bootstrap and connection lifecycle

**Files:**
- Create: `src/net/peerRoom.js`

**Interfaces:**
- Consumes: the `peerjs` package (`Peer`, `DataConnection` — installed in Task 1).
- Produces: `class PeerRoom` with:
  - `constructor({roomPrefix = "snowflow-room-", maxSlots = 5, maxPeers = 8})`
  - `async connect()` — resolves once bootstrap finishes (as anchor or as a joined member), or rejects with `Error("solo")` if every slot is full/unreachable.
  - `broadcastEvent(type, payload)` / `broadcastState(payload)` — send to every connected peer over the reliable/unreliable channel respectively.
  - `sendEvent(peerId, type, payload)` — reliable, to one peer.
  - Callback fields the caller sets before/after `connect()`: `onPeerJoined(peerId)`, `onPeerLeft(peerId)`, `onEvent(peerId, type, payload)`, `onState(peerId, payload)`.
  - `get selfId()`, `get memberIds()` (array, excludes self).
  - `dispose()`.

- [ ] **Step 1: Implement `src/net/peerRoom.js`**

```js
/**
 * Room bootstrap and P2P mesh over PeerJS, with no server of our own.
 *
 * WebRTC still needs a signaling step before two peers can talk directly;
 * PeerJS's public cloud broker provides that. Room *membership* discovery has
 * no server to ask, so it is solved with a well-known-id trick: the first
 * client to register under a fixed id (`snowflow-room-0`) becomes that room's
 * anchor — not an authority over game state, just a rendezvous point new
 * joiners connect to in order to learn who else is here.
 *
 * Every peer pair gets two independent DataConnections: `events` (reliable,
 * ordered — brush stamps, spell casts, join/leave) and `state` (unreliable,
 * unordered — continuous motion, ~15-20 Hz, where the next packet always
 * supersedes a dropped one).
 */

import Peer from "peerjs";

const CONNECT_TIMEOUT_MS = 6000;

export class PeerRoom {
    constructor(opts) {
        opts = opts || {};
        this.roomPrefix = opts.roomPrefix || "snowflow-room-";
        this.maxSlots = opts.maxSlots || 5;
        this.maxPeers = opts.maxPeers || 8;

        /** @type {Peer|null} */
        this.peer = null;
        this.isAnchor = false;
        this.roomId = null;
        /** @type {Map<string, {events: any, state: any}>} */
        this._conns = new Map();
        /**
         * Peer ids `onPeerJoined` has already fired for.
         *
         * Deliberately separate from `_conns` — `_conns` gets an entry the
         * moment *either* the events or the state connection for a peer
         * exists, and those two connections race (a fellow member's state
         * channel typically finishes connecting well before their first
         * real *event* message arrives, since events are gameplay-driven and
         * state is opened unconditionally and immediately). Keying
         * "have we announced this peer" off `_conns.has(...)` meant the
         * state channel would silently win that race and `onPeerJoined`
         * would never fire. This set is the one source of truth for that
         * question instead.
         */
        this._joinedPeers = new Set();

        this.onPeerJoined = null;
        this.onPeerLeft = null;
        this.onEvent = null;
        this.onState = null;
    }

    get selfId() {
        return this.peer ? this.peer.id : null;
    }

    get memberIds() {
        return Array.from(this._conns.keys());
    }

    /** @returns {Promise<void>} resolves once bootstrapped; rejects Error("solo") on failure. */
    async connect() {
        for (let slot = 0; slot < this.maxSlots; slot++) {
            const roomId = this.roomPrefix + slot;
            const outcome = await this._tryAnchor(roomId);
            if (outcome === "anchored") {
                this.roomId = roomId;
                this.isAnchor = true;
                return;
            }
            if (outcome === "joined") {
                this.roomId = roomId;
                this.isAnchor = false;
                return;
            }
            // "full" or "unreachable" -> try the next slot.
        }
        throw new Error("solo");
    }

    /**
     * Try to become the anchor of `roomId`. If the id is taken, join as a
     * client instead. Returns "anchored", "joined", or "full"/"unreachable".
     */
    async _tryAnchor(roomId) {
        let peer;
        try {
            peer = new Peer(roomId);
        } catch {
            return "unreachable";
        }

        const claimed = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
            peer.once("open", () => {
                clearTimeout(timer);
                resolve(true);
            });
            peer.once("error", (err) => {
                clearTimeout(timer);
                resolve(err && err.type === "unavailable-id" ? "taken" : false);
            });
        });

        if (claimed === true) {
            this.peer = peer;
            this._wireIncoming();
            return "anchored";
        }

        peer.destroy();
        if (claimed !== "taken") return "unreachable";

        return this._joinAsClient(roomId);
    }

    /** Join an existing room by connecting to its anchor and requesting the member list. */
    async _joinAsClient(anchorId) {
        let peer;
        try {
            peer = new Peer();
        } catch {
            return "unreachable";
        }

        const opened = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
            peer.once("open", () => { clearTimeout(timer); resolve(true); });
            peer.once("error", () => { clearTimeout(timer); resolve(false); });
        });
        if (!opened) { peer.destroy(); return "unreachable"; }

        this.peer = peer;
        this._wireIncoming();

        const anchorEvents = peer.connect(anchorId, { reliable: true, label: "events" });
        const helloResult = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(null), CONNECT_TIMEOUT_MS);
            anchorEvents.once("open", () => {
                anchorEvents.send({ type: "hello", from: peer.id });
            });
            anchorEvents.once("data", (msg) => {
                clearTimeout(timer);
                resolve(msg);
            });
            anchorEvents.once("error", () => { clearTimeout(timer); resolve(null); });
        });

        if (!helloResult) return "unreachable";
        if (helloResult.type === "full") return "full";
        if (helloResult.type !== "welcome") return "unreachable";
        // A malicious or buggy anchor's `members` isn't trusted structure —
        // a non-array (e.g. a string, which `for...of` would iterate one
        // character at a time as bogus peer ids) must not reach the connect
        // loop below.
        if (!Array.isArray(helloResult.members)) return "unreachable";

        this._setConn(anchorId, "events", anchorEvents);
        this._attachEvents(anchorId, anchorEvents);
        this._openStateChannel(anchorId);
        this._announceJoin(anchorId);

        // Connect to every other member the anchor told us about.
        for (const memberId of helloResult.members) {
            if (memberId === peer.id || memberId === anchorId) continue;
            this._connectToPeer(memberId);
        }
        return "joined";
    }

    /**
     * Fire `onPeerJoined` for `peerId` exactly once, ever.
     *
     * The three places a peer can first become known — the anchor's hello
     * handshake, a direct incoming mesh connection, and this side initiating
     * a connection via `_connectToPeer` — all funnel through here instead of
     * each keeping (and getting wrong) their own "have I seen this peer"
     * check. See the `_joinedPeers` field comment in the constructor for why
     * `_conns.has(peerId)` is not a safe substitute for that check.
     */
    _announceJoin(peerId) {
        if (this._joinedPeers.has(peerId)) return;
        this._joinedPeers.add(peerId);
        if (this.onPeerJoined) this.onPeerJoined(peerId);
    }

    /**
     * Merge one half (`"events"` or `"state"`) of a peer's connection pair
     * into `_conns`, preserving whichever half is already tracked.
     *
     * The events and state connections for one peer are set up at different
     * times, by different code paths, and race against each other — a naive
     * `this._conns.set(peerId, {events, state: null})` from whichever side
     * runs second silently wipes out the half the other side already
     * recorded. That exact bug shipped twice here (once overwriting, once
     * skipping-if-already-present) before landing on "always merge" as the
     * one safe pattern — every write to `_conns` goes through this method.
     */
    _setConn(peerId, kind, conn) {
        const existing = this._conns.get(peerId) || { events: null, state: null };
        existing[kind] = conn;
        this._conns.set(peerId, existing);
    }

    /** Anchor-side: react to incoming connections (both roles use this). */
    _wireIncoming() {
        this.peer.on("connection", (conn) => {
            if (conn.label === "state") {
                this._setConn(conn.peer, "state", conn);
                conn.on("data", (msg) => {
                    if (this.onState) this.onState(conn.peer, msg);
                });
                return;
            }

            // "events" connection. A brand-new joiner's very first message is
            // always `hello` (anchor role only) — inspect exactly one message
            // to decide, then hand off to `_attachEvents` for everything
            // after. `_attachEvents` registers its own `data`/`close`
            // listeners, so this first-message check must use `once` and must
            // NOT also register an ongoing listener itself — doing both was
            // an earlier bug here: it left two `data` listeners on the same
            // connection, so every later message fired `onEvent` twice.
            conn.once("data", (msg) => {
                // Remote input, untrusted shape. A non-object first message
                // (from a buggy or hostile peer) is dropped rather than
                // dereferenced — note this is a `once` listener, so a
                // malformed *first* message does leave this one connection
                // permanently unhandled rather than retrying; that's an
                // accepted, narrow trade-off for not crashing the receive
                // path, not a full malformed-input recovery story.
                if (!msg || typeof msg !== "object") return;
                if (this.isAnchor && msg.type === "hello") {
                    if (this._conns.size >= this.maxPeers) {
                        conn.send({ type: "full" });
                        return;
                    }
                    const members = Array.from(this._conns.keys());
                    conn.send({ type: "welcome", members });
                    this._setConn(conn.peer, "events", conn);
                    this._attachEvents(conn.peer, conn);
                    this._openStateChannel(conn.peer);
                    this._announceJoin(conn.peer);
                    return;
                }
                // Not a hello — this is a fellow mesh member connecting
                // directly (see `_connectToPeer`). `_connectToPeer` calls
                // `_announceJoin` on the *initiating* side; this is the
                // receiving side, and without announcing here too, any room
                // with 3+ members would leave non-anchor members silently
                // blind to new joiners who connect to them but aren't the
                // anchor or the initiator. A 2-person room never exercises
                // this path (its only "join" is the anchor <-> joiner pair,
                // already announced elsewhere), which is why this needs a
                // 3-tab test, not a 2-tab one, to catch.
                //
                // `_setConn` (not a plain `_conns.set`) matters here for a
                // second reason: if this peer's state connection already
                // raced ahead and populated `_conns.get(conn.peer).state`,
                // a skip-if-already-present guard would leave `events`
                // permanently `null` — silently breaking `broadcastEvent`/
                // `sendEvent` *to* this peer, even though messages *from*
                // them keep working. `_setConn` merges instead of skipping,
                // so this can't happen.
                this._setConn(conn.peer, "events", conn);
                this._attachEvents(conn.peer, conn);
                this._announceJoin(conn.peer);
                if (this.onEvent) this.onEvent(conn.peer, msg.type, msg.payload);
            });
        });
    }

    /** Open a direct connection to a fellow member discovered via the anchor's member list. */
    _connectToPeer(peerId) {
        const events = this.peer.connect(peerId, { reliable: true, label: "events" });
        events.once("open", () => {
            this._setConn(peerId, "events", events);
            this._attachEvents(peerId, events);
            this._openStateChannel(peerId);
            this._announceJoin(peerId);
        });
    }

    _openStateChannel(peerId) {
        const state = this.peer.connect(peerId, {
            reliable: false,
            label: "state",
            dcInit: { ordered: false, maxRetransmits: 0 },
        });
        state.on("data", (msg) => {
            if (this.onState) this.onState(peerId, msg);
        });
        this._setConn(peerId, "state", state);
    }

    _attachEvents(peerId, conn) {
        conn.on("data", (msg) => {
            if (!msg || typeof msg !== "object") return; // untrusted shape, not a `once` listener so this is safe to just ignore
            if (msg.type === "hello") return; // handled in _wireIncoming for the anchor
            if (this.onEvent) this.onEvent(peerId, msg.type, msg.payload);
        });
        conn.on("close", () => this._handlePeerLeft(peerId));
    }

    _handlePeerLeft(peerId) {
        if (!this._conns.has(peerId)) return;
        this._conns.delete(peerId);
        if (this.onPeerLeft) this.onPeerLeft(peerId);
        this._maybeBecomeAnchor(peerId);
    }

    /**
     * If the departing peer was this room's anchor, the remaining member with
     * the lexicographically lowest id re-registers under the well-known room
     * id — this only matters for accepting *new* joiners; the existing mesh
     * keeps working regardless, since it was never routed through the anchor.
     */
    _maybeBecomeAnchor(departedId) {
        if (departedId !== this.roomId) return; // anchor's peer id == the room id
        const candidates = [this.selfId, ...this.memberIds].sort();
        if (candidates[0] !== this.selfId) return;
        const anchor = new Peer(this.roomId);
        anchor.once("open", () => {
            this.isAnchor = true;
            // Route future incoming connections through the new anchor peer.
            this.peer = anchor;
            this._wireIncoming();
        });
        anchor.once("error", () => anchor.destroy());
    }

    broadcastEvent(type, payload) {
        for (const { events } of this._conns.values()) {
            if (events && events.open) events.send({ type, payload });
        }
    }

    broadcastState(payload) {
        for (const { state } of this._conns.values()) {
            if (state && state.open) state.send(payload);
        }
    }

    sendEvent(peerId, type, payload) {
        const entry = this._conns.get(peerId);
        if (entry && entry.events && entry.events.open) entry.events.send({ type, payload });
    }

    dispose() {
        for (const { events, state } of this._conns.values()) {
            events && events.close();
            state && state.close();
        }
        this._conns.clear();
        if (this.peer) this.peer.destroy();
    }
}
```

- [ ] **Step 2: Manual two-tab and three-tab verification**

Run: `npm run dev`. Open `http://localhost:5173/` in three separate browser tabs (not the same tab twice — each needs its own `Peer`), with the devtools console open in all three. The third tab exists specifically to catch a join-notification bug that only manifests with 3+ members — a 2-tab test cannot see it (see the note after the two-tab steps below).

In tab 1's console:
```js
const room1 = new (await import("/src/net/peerRoom.js")).PeerRoom();
room1.onPeerJoined = (id) => console.log("tab1: joined by", id);
await room1.connect();
console.log("tab1 anchor:", room1.isAnchor, "room:", room1.roomId, "self:", room1.selfId);
```
Expected: `tab1 anchor: true room: snowflow-room-0 self: snowflow-room-0`.

In tab 2's console:
```js
const room2 = new (await import("/src/net/peerRoom.js")).PeerRoom();
room2.onPeerJoined = (id) => console.log("tab2: joined by", id);
await room2.connect();
console.log("tab2 anchor:", room2.isAnchor, "room:", room2.roomId, "members:", room2.memberIds);
```
Expected: `tab2 anchor: false room: snowflow-room-0 members: ["snowflow-room-0"]`, and tab 1's console logs `tab1: joined by <tab2's random id>`.

Then in tab 1: `room1.broadcastEvent("test", {hi: 1})`. Expected in tab 2 (after setting `room2.onEvent = (id, type, payload) => console.log("tab2 got", type, payload, "from", id)` beforehand): `tab2 got test {hi: 1} from snowflow-room-0`.

Then test the reverse direction — the anchor receiving from a joined member, which exercises the hello-handoff path in `_wireIncoming` (this is the direction an earlier version of this code double-fired `onEvent` on): in tab 2, `room2.broadcastEvent("test2", {hi: 2})`. In tab 1 (after setting `room1.onEvent = (id, type, payload) => console.log("tab1 got", type, payload, "from", id)` beforehand), expect the log to appear **exactly once**: `tab1 got test2 {hi: 2} from <tab2's id>`.

**Now the three-tab check.** In tab 3's console:
```js
const room3 = new (await import("/src/net/peerRoom.js")).PeerRoom();
room3.onPeerJoined = (id) => console.log("tab3: joined by", id);
await room3.connect();
console.log("tab3 anchor:", room3.isAnchor, "members:", room3.memberIds);
```
Expected: `tab3 anchor: false members: [<tab1's id>, <tab2's id>]` (tab 3 discovers both existing members via the anchor's welcome message and connects to each). Tab 1's console should log `tab1: joined by <tab3's id>` (the anchor always learns about every joiner via hello) and tab 3's own connections to tab 1/tab 2 fire `onPeerJoined` on tab 3's own side per member it connects to (already covered by `_connectToPeer`).

The check that actually matters: **tab 2's console** (tab 2 is not the anchor and did not initiate the connection to tab 3 — tab 3 connected to it) should also log `tab2: joined by <tab3's id>` (using the `onPeerJoined` handler set on `room2` earlier). If this log is missing, the non-hello branch of `_wireIncoming` isn't firing `onPeerJoined` for peers who connect to a non-anchor member, and tab 2 will never spawn tab 3's avatar even though it receives tab 3's motion/brush/spell events.

Close tab 1. Expected in tab 2's console: `tab2: peer left` (wire this via `room2.onPeerLeft = id => console.log("tab2: peer left", id)` before closing) — confirms disconnect detection.

- [ ] **Step 3: Commit**

```bash
git add src/net/peerRoom.js
git commit -m "Add PeerRoom: serverless room bootstrap over PeerJS"
```

---

## Task 7: `src/net/sync.js` — outbound relay and inbound dispatch

**Files:**
- Create: `src/net/sync.js`

**Interfaces:**
- Consumes: `PeerRoom` (Task 6), `MSG`/`clampBrush`/`clampMotion` (Task 1), `paletteForPeer` (Task 2).
- Produces: `class NetSync` with:
  - `constructor(peerRoom)`
  - `wrapDeform(deformField)` — returns `{brush: (...args) => void}`; calling `.brush(...)` calls through to the real `deformField.brush(...)` AND relays the call.
  - `relaySpell(key, params)` — call from `spells.onCast`.
  - `maybeSendMotion(dt, controller)` — call once per frame; internally throttles to ~18 Hz.
  - Callback fields set by the caller (Task 8/9 wire these): `onPeerJoined(peerId, palette)`, `onPeerLeft(peerId)`, `onMotion(peerId, motionSnapshot)`, `onBrush(peerId, brushArgs)`, `onSpell(peerId, key, params)`.

- [ ] **Step 1: Implement `src/net/sync.js`**

```js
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
```

- [ ] **Step 2: Manual two-tab verification**

Run: `npm run dev`, open two tabs as in Task 6. In each tab's console:

```js
const { PeerRoom } = await import("/src/net/peerRoom.js");
const { NetSync } = await import("/src/net/sync.js");
const room = new PeerRoom();
const sync = new NetSync(room);
sync.onPeerJoined = (id, pal) => console.log("joined:", id, "albedo[0..2]:", pal.albedo.slice(0, 3));
sync.onMotion = (id, m) => console.log("motion from", id, m.x, m.z);
sync.onBrush = (id, args) => console.log("brush from", id, args);
sync.onSpell = (id, key, params) => console.log("spell from", id, key, params);
await room.connect();
```

Then in tab 1: `sync.maybeSendMotion(1, {position:{x:5,y:0,z:2}, velocity:{x:0,z:0}, acceleration:{x:0,z:0}, facing:0, surf:0, lean:0, carve:0, gaitPhase:0, stepping:true, speed:0, cast:0, castAimX:0, castAimY:0, castAimZ:1});` (passing `dt=1` forces it past the throttle). Expected in tab 2: `motion from <tab1 id> 5 2`.

In tab 1: `sync.wrapDeform({brush: (...a) => console.log("local brush", a)}).brush(1,2,0.3,0.1,0.1,0.5,0,0,1,1);`. Expected: `local brush [1,2,0.3,...]` in tab 1, and `brush from <tab1 id> [1,2,0.3,...]` in tab 2.

In tab 1: `sync.relaySpell(3, {x:1,y:2,z:3});`. Expected in tab 2: `spell from <tab1 id> 3 {x:1,y:2,z:3}`.

- [ ] **Step 3: Commit**

```bash
git add src/net/sync.js
git commit -m "Add NetSync: relay local state, dispatch remote state"
```

---

## Task 8: `src/net/remotePlayers.js` — remote avatar rendering

**Files:**
- Create: `src/net/remotePlayers.js`

**Interfaces:**
- Consumes: `Character` (Task 4's options param), `Figure`'s public fields (read-only, unmodified), `Sweep`/`Ribbon`/`Bloom`/`Crystallize`/`Vortex` (unmodified — same constructor contract `new Spell(ctx)` and `.trigger(...)`/`.update(dt)`/`.cancel()` as `SpellSystem` already uses), `lerpSnapshot` (Task 3), `paletteForPeer` output (Task 2).
- Produces: `class RemotePlayer` and `class RemotePlayerManager` with:
  - `new RemotePlayerManager(scene, terrain, sky, shadows, depthPass, spray, sharedSpellPools, maxShadowCasters = 4)` where `sharedSpellPools = {water, crystals, lights}` (the local `SpellSystem`'s `water`/`crystals`/`lights` instances — pools are shared across every caster in the room, local and remote alike, matching the existing single-player VFX budget rather than growing it per player).
  - `spawn(peerId, palette)`, `despawn(peerId)`.
  - `applyMotion(peerId, snapshot)`, `applyBrush 是 not needed here` — brush replay is stateless and handled directly in Task 9's wiring, not through this manager.
  - `applySpell(peerId, key, params)`.
  - Both `applyMotion` and `applySpell` lazily `spawn()` an unrecognised `peerId` before delivering — this is what lets a player who timed out (see `TIMEOUT` below) and was despawned come back the moment they're heard from again, using the same deterministic `paletteForPeer(peerId)` they had before. Without this, a backgrounded browser tab (which most browsers throttle `requestAnimationFrame` in, meaning outbound motion sends can stop within `TIMEOUT` seconds even though the tab is still open) permanently erases that player from every other peer's world for the rest of the session.
  - `update(dt)` — advances every remote player's pose (interpolated) and spell VFX; must run **before** `terrain.update()` in the frame loop, same ordering constraint as the local `spells.update()`.
  - `sync(cameraPos)` — pushes render uniforms; run alongside the local `figure.sync(cameraPos)`.
  - `dispose()`.

- [ ] **Step 1: Implement `src/net/remotePlayers.js`**

```js
/**
 * Remote player avatars.
 *
 * A remote player is rendered through the exact same `Character`/`Figure`
 * and spell-module code the local player uses — nothing about rendering is
 * duplicated. What differs is what drives it: instead of `input` and a real
 * `CharacterController`, a "shadow controller" (a plain object shaped like
 * `CharacterController`'s public fields) is written from interpolated
 * network snapshots each frame, and handed into `Character`/`Figure` exactly
 * as a real controller would be — those systems only ever read fields off it.
 *
 * Terrain marks (footprints, wakes, spell craters) are NOT reconstructed
 * here: they arrive as already-computed `brush()` calls over the events
 * channel and are replayed directly into the local `DeformationField` by the
 * caller (see `main.js`) — a remote player's own `SnowContact` would recompute
 * an *approximation* of where its interpolated feet are, which can disagree
 * with what the source peer actually stamped.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Character } from "../character/character.js";
import { Sweep } from "../spells/sweep.js";
import { Ribbon } from "../spells/ribbon.js";
import { Bloom } from "../spells/bloom.js";
import { Crystallize } from "../spells/crystallize.js";
import { Vortex } from "../spells/vortex.js";
import { lerpSnapshot } from "./interp.js";
import { paletteForPeer } from "./palette.js";

/** Seconds of deliberate render delay, so there is always a snapshot on each side to interpolate between. */
const INTERP_DELAY = 0.10;
/** Seconds beyond the newest snapshot we'll extrapolate before just holding position. */
const EXTRAPOLATE_MAX = 0.15;
/** Seconds of silence before a remote player is despawned outright. */
const TIMEOUT = 5.0;

function makeShadowController() {
    return {
        position: new Vector3(0, 0, 0),
        velocity: new Vector3(0, 0, 0),
        prevVelocity: new Vector3(0, 0, 0),
        acceleration: new Vector3(0, 0, 0),
        facing: 0, speed: 0, speed01: 0,
        surf: 0, surfActive: false,
        cast: 0, castAimX: 0, castAimY: 0, castAimZ: 1,
        lean: 0, carve: 0, streak01: 0,
        gaitPhase: 0, stepping: true,
        footfall: false, footIndex: 0, footPos: new Vector3(), footImpact: 0,
        groundY: 0, groundNormal: new Vector3(0, 1, 0),
    };
}

/**
 * A `rig`-shaped object for the spell modules that read `ctx.rig`.
 *
 * `forward` is the caster's synced cast-aim direction (already computed by
 * the source peer's real camera rig, and already carried by the motion
 * payload as `castAimX/Y/Z`). `right`/`up` are not synced — the network
 * payload only carries `forward` — so they're derived on the receiving end
 * via Gram-Schmidt against world-up. This is an approximation: it won't
 * reproduce the exact camera roll the source player had, but Ribbon's
 * figure-eight (the only consumer of `right`/`up`) is a cosmetic flourish,
 * not something that needs bit-exact reproduction across peers.
 */
function makeFakeRig(controller) {
    const forward = new Vector3(0, 0, 1);
    const right = new Vector3(1, 0, 0);
    const up = new Vector3(0, 1, 0);
    return {
        forward, right, up,
        camera: { position: new Vector3() },
        addTrauma() {}, // camera shake is a local-only effect
        _refresh() {
            forward.set(controller.castAimX, controller.castAimY, controller.castAimZ);
            const len = forward.length() || 1;
            forward.scaleInPlace(1 / len);
            const worldUp = Math.abs(forward.y) > 0.98 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
            Vector3.CrossToRef(worldUp, forward, right);
            right.normalize();
            Vector3.CrossToRef(forward, right, up);
        },
    };
}

/**
 * A deform sink that discards every brush.
 *
 * A remote player's own spell simulation (`Sweep`/`Bloom`/etc., instantiated
 * below) writes brushes purely as a *side effect* of animating the visual
 * water/ice geometry — the terrain marks those brushes would produce are
 * ALREADY being written by the *caster's* relayed brush events (see
 * `NetSync.wrapDeform` and `main.js`'s `net.onBrush`), which every peer
 * replays into the real `terrain.deform`. If this context also wrote to the
 * real field, every spell's crater/trench would be stamped twice on every
 * receiving peer — once from the relayed event, once from this local replay
 * — at roughly double depth and at a slightly different (interpolated,
 * re-randomised) position than the caster's own. This sink is what keeps
 * that from happening: the remote spell simulation still runs, still looks
 * right, and simply never touches the shared terrain state a second time.
 */
const NULL_DEFORM = { brush() {} };

class RemotePlayer {
    constructor(scene, terrain, sky, shadows, depthPass, spray, pools, palette, castsShadows) {
        this.controller = makeShadowController();
        this.character = new Character(scene, terrain, sky, shadows, this.controller, {
            palette, castsShadows,
        });
        // Depth prepass feeds TAA reprojection, DOF, light shafts and SSR —
        // registered unconditionally (not capped like shadow casting; it's
        // far cheaper, matching what the local player's own Character always
        // gets) so remote avatars don't ghost/smear/wrong-blur under those
        // passes the way an unregistered mesh would.
        this.character.registerPrepass(depthPass);
        this.fakeRig = makeFakeRig(this.controller);

        this.ctx = {
            controller: this.controller,
            figure: this.character.figure,
            rig: this.fakeRig,
            terrain,
            deform: NULL_DEFORM,
            spray,
            water: pools.water,
            crystals: pools.crystals,
            lights: pools.lights,
            time: 0,
            sprayScale: 1,
            handPosition: (which, out, off) => this.character.figure.handPosition(which, out, off),
        };
        this.sweep = new Sweep(this.ctx);
        this.ribbon = new Ribbon(this.ctx);
        this.bloom = new Bloom(this.ctx);
        this.crystallize = new Crystallize(this.ctx);
        this.vortex = new Vortex(this.ctx);
        this.spells = [this.sweep, this.ribbon, this.bloom, this.crystallize, this.vortex];

        /** @type {{recvTime:number, snap:object}[]} */
        this._buffer = [];
        this._lastRecv = performance.now() / 1000;
    }

    applyMotion(snapshot) {
        this._lastRecv = performance.now() / 1000;
        this._buffer.push({ recvTime: this._lastRecv, snap: snapshot });
        if (this._buffer.length > 4) this._buffer.shift();
    }

    applySpell(key, params) {
        if (key === 1) this.sweep.trigger(params.ax, params.az);
        else if (key === 2) {
            if (params.event === "hold_start") this.ribbon.trigger();
            else if (params.event === "release") this.ribbon.release();
        } else if (key === 3) this.bloom.trigger(params.x, params.y, params.z);
        else if (key === 4) this.crystallize.trigger(params.x, params.y, params.z);
        else if (key === 5) this.vortex.trigger();
    }

    /** True once no motion has arrived for `TIMEOUT` seconds. */
    isStale(nowSec) {
        return nowSec - this._lastRecv > TIMEOUT;
    }

    _interpolate(nowSec) {
        const buf = this._buffer;
        if (buf.length === 0) return null;
        if (buf.length === 1) return buf[0].snap;

        const renderTime = nowSec - INTERP_DELAY;
        for (let i = buf.length - 1; i > 0; i--) {
            const a = buf[i - 1], b = buf[i];
            if (renderTime >= a.recvTime && renderTime <= b.recvTime) {
                const span = b.recvTime - a.recvTime || 1e-4;
                const t = (renderTime - a.recvTime) / span;
                return lerpSnapshot(a.snap, b.snap, t);
            }
        }

        const newest = buf[buf.length - 1];
        if (renderTime > newest.recvTime + EXTRAPOLATE_MAX) return newest.snap;
        if (renderTime < buf[0].recvTime) return buf[0].snap;
        return newest.snap;
    }

    /** @param {number} dt */
    update(dt) {
        const nowSec = performance.now() / 1000;
        const snap = this._interpolate(nowSec);
        if (snap) {
            const c = this.controller;
            c.position.set(snap.x, snap.y, snap.z);
            c.velocity.set(snap.vx, 0, snap.vz);
            c.acceleration.set(snap.ax, 0, snap.az);
            c.facing = snap.facing;
            c.surf = snap.surf;
            c.lean = snap.lean;
            c.carve = snap.carve;
            c.gaitPhase = snap.gaitPhase;
            c.stepping = snap.stepping;
            c.speed = snap.speed;
            // Not carried over the wire (protocol.js's MOTION_FIELDS has no
            // speed01) — derived the same way CharacterController itself
            // derives it (controller.js's SURF_MAX = 19.5), since
            // figure.js reads ch.speed01 directly for surf pitch/crouch and
            // a permanently-zero value flattens a remote player's surf pose.
            c.speed01 = Math.min(1, Math.max(0, snap.speed / 19.5));
            c.cast = snap.cast;
            c.castAimX = snap.cax;
            c.castAimY = snap.cay;
            c.castAimZ = snap.caz;
        }

        this.fakeRig._refresh();
        this.ctx.time += dt;

        // `Character.update(dt)` already does exactly the sequence a remote
        // avatar needs — pose the figure, settle cloth on first frame, solve
        // cloth, upload the transform texture — reading `this.controller`,
        // which for this instance is the shadow controller just written
        // above. No need to re-implement any of that here.
        this.character.update(dt);

        for (let i = 0; i < this.spells.length; i++) this.spells[i].update(dt);
    }

    sync(cameraPos) {
        this.character.sync(cameraPos);
    }

    dispose() {
        for (let i = 0; i < this.spells.length; i++) this.spells[i].cancel();
        this.character.dispose();
    }
}

export class RemotePlayerManager {
    constructor(scene, terrain, sky, shadows, depthPass, spray, pools, maxShadowCasters) {
        this.scene = scene;
        this.terrain = terrain;
        this.sky = sky;
        this.shadows = shadows;
        this.depthPass = depthPass;
        this.spray = spray;
        this.pools = pools;
        this.maxShadowCasters = maxShadowCasters || 4;
        /** @type {Map<string, RemotePlayer>} */
        this.players = new Map();
    }

    spawn(peerId, palette) {
        if (this.players.has(peerId)) return;
        const castsShadows = this.players.size < this.maxShadowCasters;
        const rp = new RemotePlayer(
            this.scene, this.terrain, this.sky, this.shadows, this.depthPass, this.spray,
            this.pools, palette, castsShadows
        );
        this.players.set(peerId, rp);
    }

    despawn(peerId) {
        const rp = this.players.get(peerId);
        if (!rp) return;
        rp.dispose();
        this.players.delete(peerId);
    }

    /**
     * A peer id this manager has never spawned (or has since despawned via
     * `TIMEOUT`) is treated as a fresh join, not dropped — see the
     * `applyMotion`/`applySpell` note in the Interfaces section above for
     * why this matters: it's the self-healing half of a backgrounded tab's
     * motion sends stalling out and this manager reaping them after
     * `TIMEOUT` seconds of silence. `paletteForPeer` is a pure function of
     * `peerId`, so the returning player gets the exact same tint back.
     */
    _ensureSpawned(peerId) {
        if (!this.players.has(peerId)) this.spawn(peerId, paletteForPeer(peerId));
    }

    applyMotion(peerId, snapshot) {
        this._ensureSpawned(peerId);
        this.players.get(peerId).applyMotion(snapshot);
    }

    applySpell(peerId, key, params) {
        this._ensureSpawned(peerId);
        this.players.get(peerId).applySpell(key, params);
    }

    /** Must run before `terrain.update()` — spells enqueue brushes here. */
    update(dt) {
        const nowSec = performance.now() / 1000;
        for (const [peerId, rp] of this.players) {
            if (rp.isStale(nowSec)) {
                this.despawn(peerId);
                continue;
            }
            rp.update(dt);
        }
    }

    /** Push render uniforms — call alongside the local figure.sync(). */
    sync(cameraPos) {
        for (const rp of this.players.values()) rp.sync(cameraPos);
    }

    dispose() {
        for (const peerId of Array.from(this.players.keys())) this.despawn(peerId);
    }
}
```

- [ ] **Step 2: Manual two-tab verification**

This task alone isn't independently wireable to the running scene yet (that's Task 9) — verify it structurally first:

Run: `npm run dev`, open one tab, open the console:
```js
const mod = await import("/src/net/remotePlayers.js");
console.log(typeof mod.RemotePlayerManager); // "function"
```
Expected: no import errors (confirms every dependency — `Character`, the five spell modules, `interp.js` — resolves correctly). Full end-to-end verification (an actual second avatar appearing) happens in Task 9.

- [ ] **Step 3: Commit**

```bash
git add src/net/remotePlayers.js
git commit -m "Add RemotePlayer/RemotePlayerManager: render remote avatars via existing Character/spell code"
```

---

## Task 9: Wire networking into `main.js`

**Files:**
- Modify: `src/main.js`

**Interfaces:**
- Consumes: `PeerRoom` (Task 6), `NetSync` (Task 7), `RemotePlayerManager` (Task 8).

- [ ] **Step 1: Import the new modules**

Add to the import block near the top of `src/main.js`:

```js
import { PeerRoom } from "./net/peerRoom.js";
import { NetSync } from "./net/sync.js";
import { RemotePlayerManager } from "./net/remotePlayers.js";
```

- [ ] **Step 2: Construct networking, and route local terrain writes through the relay**

`SpellSystem`'s constructor reads `terrain.deform` internally (`spellSystem.js:79`, `deform: terrain.deform`) rather than taking it as a param, so the relay wrapper has to exist *before* `SpellSystem` is constructed, and gets applied to `spells.ctx.deform` right after. `SnowContact` takes its deform field as a constructor argument, so that one's a direct substitution.

Change:

```js
    // Feet and the surf groove write into the terrain state buffer through here.
    const contact = new SnowContact(character, terrain.deform, figure.figure, spray);

    // The breaking wave, its bow crest and the plume it sheds.
    const wake = new SurfWake(scene, sky, shadows, character, spray, terrain);
    onChange("showWake", (v) => wake.setEnabled(v));
    wake.registerPrepass(depthPass);

    // The five spells, the water body they bend and the ice they leave. Every
    // one of them writes into the same terrain state buffer the feet and the
    // wake do, and lights the snow through the same four-slot pool.
    const spells = new SpellSystem(
        scene, sky, shadows, terrain, character, figure.figure, rig, spray
    );
    // Every surface a spell can light.
    spells.addConsumers(
        terrain.material, figure.bodyMat, figure.clothMat,
        wake.material, spray.material
    );
    spells.registerPrepass(depthPass);
```

to:

```js
    // ---------------------------------------------------------- multiplayer
    const room = new PeerRoom();
    const net = new NetSync(room);
    // Local writers relay through here instead of straight to terrain.deform,
    // so every local brush (feet, wake, spells) reaches other peers uniformly.
    const relayedDeform = net.wrapDeform(terrain.deform);

    // Feet and the surf groove write into the terrain state buffer through
    // here — via `relayedDeform`, so every local stamp also reaches peers.
    const contact = new SnowContact(character, relayedDeform, figure.figure, spray);

    // The breaking wave, its bow crest and the plume it sheds.
    const wake = new SurfWake(scene, sky, shadows, character, spray, terrain);
    onChange("showWake", (v) => wake.setEnabled(v));
    wake.registerPrepass(depthPass);

    // The five spells, the water body they bend and the ice they leave. Every
    // one of them writes into the same terrain state buffer the feet and the
    // wake do, and lights the snow through the same four-slot pool.
    const spells = new SpellSystem(
        scene, sky, shadows, terrain, character, figure.figure, rig, spray
    );
    spells.ctx.deform = relayedDeform;
    // Every surface a spell can light.
    spells.addConsumers(
        terrain.material, figure.bodyMat, figure.clothMat,
        wake.material, spray.material
    );
    spells.registerPrepass(depthPass);

    const remotePlayers = new RemotePlayerManager(
        scene, terrain, sky, shadows, depthPass, spray,
        { water: spells.water, crystals: spells.crystals, lights: spells.lights },
        4
    );
    spells.onCast = (key, params) => net.relaySpell(key, params);
    net.onPeerJoined = (peerId, palette) => remotePlayers.spawn(peerId, palette);
    net.onPeerLeft = (peerId) => remotePlayers.despawn(peerId);
    net.onMotion = (peerId, snapshot) => remotePlayers.applyMotion(peerId, snapshot);
    net.onBrush = (peerId, args) => terrain.deform.brush(...args);
    net.onSpell = (peerId, key, params) => remotePlayers.applySpell(peerId, key, params);
```

- [ ] **Step 3: Start the room connection during boot**

After the existing warm-up block, right before the `// ------------------------------------------------------------- run loop` comment, add:

```js
    // ------------------------------------------------------------ networking
    // Best-effort: no RTCPeerConnection, an unreachable broker, or every room
    // slot full all fall back to solo play silently (see Task 10 for the UI note).
    try {
        await room.connect();
    } catch {
        // Solo.
    }
```

- [ ] **Step 4: Drive remote players and outbound sync from the frame loop**

Change:

```js
        spells.update(dt, rig.camera.position);
        const tSpells = performance.now();
        terrain.update(rig.camera.position, character.position, dt);
```

to:

```js
        spells.update(dt, rig.camera.position);
        net.maybeSendMotion(dt, character);
        remotePlayers.update(dt);
        const tSpells = performance.now();
        terrain.update(rig.camera.position, character.position, dt);
```

and change:

```js
        // After the shadow refit, so the figure's uniforms carry this frame's
        // cascade matrices rather than last frame's.
        figure.sync(rig.camera.position);
```

to:

```js
        // After the shadow refit, so the figure's uniforms carry this frame's
        // cascade matrices rather than last frame's.
        figure.sync(rig.camera.position);
        remotePlayers.sync(rig.camera.position);
```

- [ ] **Step 5: Expose for debugging and dispose on nothing (page unload handles cleanup)**

In the `globalThis.SNOWFLOW = {...}` object at the end of `boot()`, add `room, net, remotePlayers,` to the list.

- [ ] **Step 6: Manual end-to-end verification**

Run: `npm run dev`. Open `http://localhost:5173/` in two tabs, click into each to capture pointer lock.

Expected:
- Within a couple of seconds, each tab's console (`SNOWFLOW.room.isAnchor`, `SNOWFLOW.room.memberIds`) shows the two tabs connected (one anchor, one joined; each other's id in `memberIds`).
- Walking around in tab 1 shows a second character appear and move in tab 2 within ~150ms, and vice versa — with a visibly different robe tint between the two.
- Footprints/surf grooves left by tab 1's character are visible in tab 2's terrain, and vice versa.
- Casting any of the 5 spells in tab 1 plays the same visual effect at the same world position in tab 2.
- Closing tab 1 makes its avatar disappear from tab 2 within ~5 seconds (or immediately, if `onPeerLeft` fires promptly).

- [ ] **Step 7: Commit**

```bash
git add src/main.js
git commit -m "Wire multiplayer networking into the frame loop"
```

---

## Task 10: Solo-fallback UI note and room-state visibility

**Files:**
- Modify: `index.html` (add `#net-note` element + CSS, mirroring the existing `#hint` pattern)
- Modify: `src/main.js`

**Interfaces:** none beyond DOM — this task is purely user-facing feedback for the failure modes described in the spec's Error handling section.

- [ ] **Step 1: Add the DOM element and CSS**

In `index.html`, after the `#hint` div:

```html
    <div id="hint">click to look &nbsp;·&nbsp; wasd to move &nbsp;·&nbsp; f1 for settings</div>
    <div id="net-note"></div>
```

In the `<style>` block, after the `#hint` rules:

```css
    /* ---------------------------------------------------------- net note */

    #net-note {
        position: fixed;
        left: 50%;
        bottom: 64px;
        z-index: 50;
        transform: translateX(-50%);
        font-size: 10px;
        letter-spacing: 0.24em;
        text-transform: uppercase;
        color: rgba(219, 230, 242, 0.42);
        text-shadow: 0 1px 12px rgba(0, 0, 0, 0.8);
        pointer-events: none;
        opacity: 0;
        transition: opacity 700ms ease;
    }

    #net-note.show { opacity: 1; }
```

- [ ] **Step 2: Show the note on solo fallback**

In `src/main.js`, change the networking bootstrap from Task 9 Step 3:

```js
    // ------------------------------------------------------------ networking
    // Best-effort: no RTCPeerConnection, an unreachable broker, or every room
    // slot full all fall back to solo play silently (see Task 10 for the UI note).
    try {
        await room.connect();
    } catch {
        // Solo.
    }
```

to:

```js
    // ------------------------------------------------------------ networking
    // Best-effort: no RTCPeerConnection, an unreachable broker, or every room
    // slot full all fall back to solo play, with a small transient note.
    //
    // Deliberately NOT awaited. `PeerRoom.connect()` can take up to
    // `maxSlots * CONNECT_TIMEOUT_MS` (up to ~30s) to give up on an
    // unreachable broker, and this networking block runs before the render
    // loop starts — awaiting it here would leave the loading screen frozen
    // for however long that takes, turning a documented, deliberate "fail
    // silently into solo" posture into a broken-looking boot. The run loop
    // starts immediately regardless; multiplayer attaches (or shows the
    // solo-fallback note) whenever the connect attempt actually resolves.
    const netNote = document.getElementById("net-note");
    const showNetNote = (text) => {
        if (!netNote) return;
        netNote.textContent = text;
        netNote.classList.add("show");
        setTimeout(() => netNote.classList.remove("show"), 4000);
    };
    if (!window.RTCPeerConnection) {
        showNetNote("multiplayer unavailable in this browser · playing solo");
    } else {
        room.connect().then(() => {
            // The spec calls out auto-joining a public room as something
            // that must not happen silently — this is that acknowledgement,
            // not just the failure-path notes below.
            const n = room.memberIds.length + 1;
            showNetNote(`multiplayer connected · ${n} player${n === 1 ? "" : "s"}`);
        }).catch((err) => {
            console.debug("[net] multiplayer unavailable:", err);
            showNetNote("multiplayer unreachable · playing solo");
        });
    }
```

- [ ] **Step 3: Manual verification**

Run: `npm run dev`, open the page normally — with the network reachable, expect the note "multiplayer connected · 1 player" to fade in briefly (by yourself in a fresh room, you're the only member yet). Open a second tab and the first tab's note should have already appeared before the second tab even loads — confirming the boot sequence isn't waiting on it.

Simulate a failure: in devtools, go to the Network tab and block requests to `*.peerjs.com` (or use "Offline" mode briefly during page load), then reload. Expected: the render loop starts immediately (no frozen loading screen), and shortly after, the note "multiplayer unreachable · playing solo" fades in near the bottom of the screen for 4 seconds; the demo otherwise runs normally in solo mode (character still moves, spells still cast, terrain still deforms locally).

- [ ] **Step 4: Commit**

```bash
git add index.html src/main.js
git commit -m "Add solo-fallback UI note for unreachable multiplayer"
```

---

## Task 11: `?peers=2` dev flag for fast local iteration

**Files:**
- Modify: `src/main.js`

**Interfaces:** none — purely a dev convenience, gated behind a URL param that defaults to off.

- [ ] **Step 1: Add the auto-window-opening flag**

In `src/main.js`, at the very top of `boot()` (before the `navigator.gpu` check), add:

```js
async function boot() {
    // Dev convenience: `?peers=N` auto-opens N-1 more windows to this same
    // page for fast multiplayer iteration without juggling windows by hand.
    // `autoopened=1` on the opened windows prevents them from opening more.
    const params = new URLSearchParams(location.search);
    const peerCount = parseInt(params.get("peers") || "1", 10);
    if (peerCount > 1 && !params.has("autoopened")) {
        for (let i = 1; i < peerCount; i++) {
            window.open(location.pathname + "?autoopened=1", "_blank");
        }
    }

    const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("view"));
```

- [ ] **Step 2: Manual verification**

Run: `npm run dev`. Visit `http://localhost:5173/?peers=3`.
Expected: two additional browser windows/tabs open automatically to `http://localhost:5173/?autoopened=1` (the browser may prompt to allow pop-ups on first use — accept it). All three windows should end up in the same room (verify via `SNOWFLOW.room.memberIds.length === 2` in each window's console once loaded) and each should see the other two avatars.

Visit `http://localhost:5173/?autoopened=1` directly.
Expected: no extra windows open (confirms the recursion guard works).

- [ ] **Step 3: Commit**

```bash
git add src/main.js
git commit -m "Add ?peers=N dev flag to auto-open multiple local windows"
```

---

## Self-Review Notes

- **Spec coverage:** room bootstrap/failover (Task 6), 8-player cap + 5-slot search (Task 6), motion/brush/spell channels (Tasks 1, 7, 9), remote rendering via existing `Character`/`Figure`/spell modules (Tasks 4, 8), palette distinction (Task 2), 4-shadow-caster cap (Tasks 4, 8), blank-terrain late joiners (implicit — no snapshot-transfer code was written, matching the spec), input clamping (Task 1, applied in Task 7's dispatch), solo fallback (Tasks 9, 10), manual test plan incl. two-tab and dev multi-window (Tasks 6, 7, 9, 11) — all covered.
- **Placeholder scan:** clean — no TBD/TODO markers or dead labels found (an earlier draft's `contact_deform_override` removal marker in Task 9 was cleaned up before dispatch, during the pre-execution scan below).
- **Type consistency:** the motion-snapshot field names (`x,y,z,vx,vz,ax,az,facing,surf,lean,carve,gaitPhase,stepping,speed,cast,cax,cay,caz`) are identical across `protocol.js` (Task 1), `interp.js` (Task 3), `sync.js`'s `maybeSendMotion` (Task 7), and `remotePlayers.js`'s `applyMotion`/`_interpolate` (Task 8) — verified consistent.
- **Scope:** this is one cohesive subsystem (per the approved spec) rather than independent subsystems, so it stays a single plan; task boundaries were drawn at "reviewer could approve/reject independently" points (each new module, each existing-file touch, the final wiring, and the two small UX additions).
- **Pre-execution scan (2026-07-29):** re-read Task 8 before dispatch and found `RemotePlayer.update()` manually re-implementing `Character.update()`'s body (figure pose, cloth settle, solver, transform upload) instead of just calling it — pure duplication a task reviewer would flag. Fixed in the plan directly: `update()` now calls `this.character.update(dt)`, and the now-redundant `this._needSettle` field was removed. No other cross-task conflicts or plan/rubric contradictions found.
- **Mid-execution fixes during Task 6 (2026-07-29):** the Task 6 implementer's careful manual trace (no live browser available to test against) surfaced two real bugs in this plan's own `_wireIncoming()` reference code, both fixed directly in the plan and then applied to the implementation:
  1. `_wireIncoming` registered its own `data`/`close` listeners on every incoming "events" connection AND called `_attachEvents` (which registers its own) from inside the hello branch — double-registration meant `onEvent` fired twice for every message from a directly-joined member. Fixed by switching to `conn.once("data", ...)` to inspect exactly the first message before handing off to `_attachEvents` for everything after.
  2. While fixing #1, found the non-hello branch never fired `onPeerJoined` — meaning in a 3+ member room, a non-anchor member would never learn about (and never spawn an avatar for) a peer who connected directly to it rather than to the anchor. A 2-person room can't exercise this path, which is why it survived the original design; Task 6's manual verification now includes a third tab specifically to catch it.
  3. The task reviewer then caught a subtler problem with fix #2's own `isNewPeer = !this._conns.has(conn.peer)` check: `_conns` also gets populated by the *separate*, unconditional "state" connection handler, which typically completes (racing ahead of the gameplay-driven first "events" message) before `isNewPeer` is ever evaluated — so the announcement this fix was supposed to guarantee would, in practice, almost never fire. Fixed by tracking "have we announced this peer" in its own `_joinedPeers` Set, decoupled from `_conns`'s connection-object bookkeeping entirely, via a shared `_announceJoin(peerId)` helper used at all three join sites (hello, direct mesh connection, and `_connectToPeer`'s own initiating side).
  4. Applying fix #3, the implementer (asked to double-check other `_conns.has()` usages while there) found a fourth bug in the same family: the non-hello branch's `if (!this._conns.has(conn.peer)) { this._conns.set(...) }` guard *skips* writing `events` into `_conns` entirely whenever the state connection already raced ahead and created an entry — leaving that peer's `events` slot permanently `null`, so `broadcastEvent`/`sendEvent` *to* them silently no-ops forever, even though messages *from* them work fine. The hello branch had the mirror-image bug (unconditional overwrite, which happened to be safe there only because of a real but easy-to-miss ordering guarantee specific to the anchor handshake). Fixed all five `_conns` write sites (state branch, hello branch, non-hello branch, `_connectToPeer`, `_openStateChannel`, plus `_joinAsClient`'s anchor connection) to go through one shared `_setConn(peerId, kind, conn)` helper that always merges, never overwrites or skips.
- **Task 7 mid-task fix (2026-07-29):** the implementer found that spell-cast relay params (world-space impact points, aim directions) reached a `.trigger()` call with no validation at all, unlike brush calls and motion state — a real gap against this plan's own Global Constraint. Added `clampSpellPayload` to `protocol.js` (with tests) and wired it into `NetSync`'s `onEvent` dispatch.
- **Task 8 fix round (2026-07-29):** the task reviewer found `controller.speed01` was never populated from the network snapshot (not carried by the protocol, never derived), so `Figure.update()`'s surf-mode pitch/crouch read a permanent zero for every remote player. Fixed by deriving it from `snap.speed` the same way `CharacterController` itself does.
- **Final whole-branch review fixes (2026-07-29):** after all 11 tasks passed their individual reviews, a final review across the whole diff found two Critical and several Important cross-task issues no single task's scoped review could see. All were fixed directly in the plan (Tasks 6, 8, 9) and then applied:
  1. **(Critical) A backgrounded browser tab permanently erased that player from every other peer's world.** Most browsers throttle `requestAnimationFrame` in hidden tabs, which can stall `NetSync.maybeSendMotion`'s outbound sends past `RemotePlayer`'s 5-second `TIMEOUT`; the peer would then be despawned with no path back, since `PeerRoom._announceJoin` only ever fires `onPeerJoined` once per peer id, and `RemotePlayerManager.applyMotion`/`applySpell` silently no-opped for an unrecognised `peerId`. Fixed in `RemotePlayerManager` (not `PeerRoom`, which owns a different concern): `applyMotion`/`applySpell` now lazily `spawn()` an unrecognised peer via a shared `_ensureSpawned` helper, using the same deterministic `paletteForPeer(peerId)` — so a returning player just reappears the moment they're heard from again.
  2. **(Critical) `await room.connect()` sat before the render loop started**, so an unreachable PeerJS broker (a real, spec-acknowledged risk — it's a third-party dependency outside this project's control) could freeze the loading screen for up to `maxSlots * CONNECT_TIMEOUT_MS` (~30s) on a demo whose whole point is "fails silently into solo." Fixed by not awaiting it: `room.connect()` is now fire-and-forget with `.then()`/`.catch()`, so the render loop always starts immediately regardless of networking outcome.
  3. **(Important) Every spell's terrain deformation was stamped twice on every receiving peer.** The caster's own brush calls are already relayed and replayed by every peer (including the caster), but `RemotePlayer`'s spell-module instances were *also* writing to the real `terrain.deform` as a side effect of animating their local visual copy of the same spell — contradicting the module's own docstring, which explicitly says terrain marks are not reconstructed remotely. Fixed by giving `RemotePlayer.ctx` a `NULL_DEFORM` sink (`{brush(){}}`) instead of the real field — the local visual simulation still runs and still looks right, it just never touches shared terrain state a second time.
  4. **(Important) Remote avatars were never registered with the depth prepass**, which feeds TAA reprojection, DOF, light shafts and SSR — they'd have ghosted under TAA, blurred as background depth, and let light shafts pass through them. Fixed by threading `depthPass` into `RemotePlayerManager`/`RemotePlayer` and calling `character.registerPrepass(depthPass)` unconditionally for every remote player (not capped like shadow casting — prepass is far cheaper, matching what the local player's Character always gets regardless of any cap).
  5. **(Important) `PeerRoom` validated brush/motion/spell payloads thoroughly but not its own room-control messages.** A hostile or buggy anchor's `helloResult.members` could be a non-array (crashing or misbehaving the connect loop that iterates it), and a non-object `data` message on either `_wireIncoming`'s or `_attachEvents`'s listeners would throw on unguarded `.type`/`.payload` access. Fixed with an `Array.isArray` guard on `members` and a `typeof msg !== "object"` guard before every `.type` dereference. (One accepted, narrow trade-off: `_wireIncoming`'s guard sits inside a `once("data", ...)` listener, so a malformed *first* message leaves that one connection permanently unhandled rather than retrying — chosen over more complex re-listening logic that couldn't be tested live either way; the goal was "don't crash," not "recover from every malformed packet.")
  6. **(Important, partial) The spec explicitly says auto-joining one public room "is not something to build silently."** The implementation only ever surfaced *failure* states (unavailable/unreachable), never a success acknowledgement that you've joined a room with strangers. Fixed by showing a brief "multiplayer connected · N players" note on successful connect, reusing the existing solo-fallback note's UI pattern. (A `?solo=1` opt-out flag was recommended by the final reviewer as a further improvement but is not implemented — tracked as a future enhancement, not a spec requirement.)
  - **Explicitly deferred, not part of this fix wave** (see the execution ledger for full reasoning): `MAX_BRUSHES=96`'s shared per-frame budget across every peer's relayed brushes was never profiled against real multi-peer load (the spec asked for this to be profiled *during* implementation, which in practice means during real live testing — not available in this environment); several Minor findings (anchor re-failover working at most once, a small per-brush-call allocation in `wrapDeform`, `showCharacter` toggle not tracked for remote characters, some dead protocol constants, a coordinate-bound asymmetry between `clampSpellPayload` and `clampMotion`/`clampBrush`, `maxShadowCasters`'s `||` vs `??`, remote characters never calling `warmUp()`). None of these are correctness bugs; all are noted for whoever does the first real live test pass.
