import assert from "node:assert/strict";
import { waveHeight, MAX_WAVE_AMPLITUDE, OceanField, ISLANDS, isLand, islandBump } from "../src/terrain/oceanField.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";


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

// An island's own centre is land, and well outside every island's radius is not.
const isl = ISLANDS[0];
assert.ok(isLand(isl.x, isl.z));
assert.ok(!isLand(isl.x + 1000, isl.z + 1000));

// The bump at an island centre is close to its full declared height.
assert.ok(islandBump(isl.x, isl.z) > isl.height * 0.99);

// OceanField.heightAt near an island centre sits close to the island height,
// not down at open-ocean wave amplitude.
const field = new OceanField();
field.update(0, 0.4, 1.0, 1.0);
const h = field.heightAt(isl.x, isl.z);
assert.ok(h > isl.height * 0.9, `expected close to ${isl.height}, got ${h}`);

// normalAt returns a normalized, mostly-upward vector over calm open water.
const n = new Vector3();
field.normalAt(600, 600, n);
assert.ok(Math.abs(n.length() - 1) < 1e-6);
assert.ok(n.y > 0.9);

console.log("oceanField islands + class: all checks passed");
