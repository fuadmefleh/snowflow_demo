/**
 * Loading-screen driver.
 *
 * A phase-weighted progress model: each phase declares how much of the bar it
 * owns, and the bar only ever moves forward. `phase()` also yields to the
 * browser so the DOM actually repaints between heavy synchronous steps.
 */

const bar = /** @type {HTMLElement} */ (document.getElementById("boot-bar"));
const label = /** @type {HTMLElement} */ (document.getElementById("boot-phase"));
const root = /** @type {HTMLElement} */ (document.getElementById("boot"));
const hint = /** @type {HTMLElement} */ (document.getElementById("hint"));

let progress = 0;

/** Yield to the compositor so the loading screen repaints. */
export function nextFrame() {
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

/**
 * @param {string} text shown under the bar
 * @param {number} to target progress, 0..1
 */
export async function phase(text, to) {
    if (label) label.textContent = text;
    progress = Math.max(progress, to);
    if (bar) bar.style.width = (progress * 100).toFixed(1) + "%";
    await nextFrame();
}

export async function done() {
    await phase("ready", 1);
    // Let the bar visibly land before the fade starts.
    await new Promise((r) => setTimeout(r, 360));
    root?.classList.add("gone");
    hint?.classList.add("show");
    setTimeout(() => {
        hint?.classList.remove("show");
    }, 6000);
}

/**
 * Hide the boot screen — used once, before the lobby is first shown. The
 * element still visually cross-fades (`#boot`'s own 900ms opacity
 * transition), but `.gone` also sets `pointer-events: none` immediately, so
 * the lobby underneath is clickable from the very first frame regardless.
 */
export function hide() {
    root?.classList.add("gone");
}

/**
 * Reset the boot screen to a fresh 0% state and show it again. Called at the
 * start of every `enterGame()` — including the first, redundantly with
 * `hide()` having just run, which is harmless — so a second or third room
 * entry gets a real progress sequence instead of either nothing (if `done()`
 * had physically removed the element, the old behavior) or a bar stuck at
 * 100% from the previous session (if it merely stayed in the DOM unreset).
 */
export function reset() {
    progress = 0;
    if (bar) bar.style.width = "0%";
    if (label) label.textContent = "initialising";
    root?.classList.remove("gone");
}

export function fail(message) {
    root?.remove();
    const el = document.getElementById("nogpu");
    if (el) {
        el.classList.add("show");
        const b = el.querySelector("b");
        if (b && message) b.textContent = message;
    }
}
