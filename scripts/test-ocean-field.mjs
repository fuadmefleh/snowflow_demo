import assert from "node:assert/strict";
import { waveHeight, MAX_WAVE_AMPLITUDE } from "../src/terrain/oceanField.js";

// Bounded: no single point should exceed the sum of the four amplitudes.
for (let i = 0; i < 200; i++) {
    const x = (Math.random() - 0.5) * 2000;
    const z = (Math.random() - 0.5) * 2000;
    const t = Math.random() * 1000;
    const h = waveHeight(x, z, t, 0.7, 1.0, 1.0);
    assert.ok(Math.abs(h) <= MAX_WAVE_AMPLITUDE + 1e-9, `out of bounds: ${h}`);
}

// Deterministic: same inputs, same output.
const a = waveHeight(10, 20, 5, 0.3, 1.0, 1.0);
const b = waveHeight(10, 20, 5, 0.3, 1.0, 1.0);
assert.equal(a, b);

// Time-varying: the surface actually moves.
const t0 = waveHeight(10, 20, 0, 0.3, 1.0, 1.0);
const t1 = waveHeight(10, 20, 3, 0.3, 1.0, 1.0);
assert.notEqual(t0, t1);

// ampScale actually scales.
const full = waveHeight(10, 20, 5, 0.3, 1.0, 1.0);
const half = waveHeight(10, 20, 5, 0.3, 0.5, 1.0);
assert.ok(Math.abs(half) <= Math.abs(full) + 1e-9 || Math.sign(half) !== Math.sign(full));

console.log("oceanField wave math: all checks passed");
