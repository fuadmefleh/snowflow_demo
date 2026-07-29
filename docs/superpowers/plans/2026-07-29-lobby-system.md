# Lobby System & Private Rooms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gate multiplayer entry behind a lobby screen (Play Public / Create Private Room / Join Room by code), replacing today's always-auto-join-public-on-load behavior, with a way to leave a room and return to the lobby without reloading the page.

**Architecture:** `PeerRoom` gains a code-based private-room path alongside its existing public slot-search path, sharing every underlying connection mechanic. A new `Lobby` UI module owns the pre-game screen and constructs an already-connected (or connecting, for public) `PeerRoom` before ever touching WebGPU. `src/main.js`'s current one-shot `boot()` becomes a re-enterable `enterGame(room)`, with every engine/scene-scoped side effect (settings subscriptions, the resize listener, `initInput`'s DOM listeners) either tracked for cleanup or made idempotent, so leaving and re-entering doesn't leak duplicate listeners or double-fire callbacks against disposed objects.

**Tech Stack:** No new dependencies — extends the existing `peerjs`-based `PeerRoom` and the project's plain-DOM UI conventions (`index.html` + vanilla JS, matching `src/ui/overlay.js`'s and the boot screen's existing style).

## Global Constraints

- Public play behavior is unchanged (auto-assigned to the first public room with space, 8-player cap, overflow to next slot) — it now starts from a lobby click instead of automatically on page load.
- Private room codes are short (5 characters), uppercase, human-typeable, excluding visually ambiguous characters (`0`/`O`, `1`/`I`/`L`).
- Private room errors (not found, full, create failed, unreachable) are surfaced **on the lobby screen**, before entering the game — not the existing small in-game `#net-note`, which is for post-entry failures only.
- No new dependencies, no public-room browser, no URL-based room links, no room passwords beyond the code itself.
- `src/ui/overlay.js` is **not** touched by this plan — it has unrelated, uncommitted, in-progress changes from a parallel session; the "leave to lobby" affordance is a small standalone always-visible element instead, avoiding any conflict with that work.
- `src/main.js` currently has unrelated uncommitted changes are NOT present in this file specifically (confirm via `git status` before starting — if that assumption is wrong, stop and report rather than guessing how to reconcile).

---

## Task 1: `PeerRoom` — private room creation and joining

**Files:**
- Modify: `src/net/peerRoom.js`

**Interfaces:**
- Produces: `createPrivateRoom(): Promise<string>` (resolves with the claimed code; rejects `Error("unreachable")` or `Error("create-failed")`), `joinPrivateRoom(code: string): Promise<void>` (rejects `Error("not-found")`, `Error("full")`, or `Error("unreachable")`).
- Internal refactor: `_tryAnchor(roomId)` (existing, used by public `connect()`) is split into `_claimAnchor(roomId)` (new — claims an id as anchor, returns `"anchored"|"taken"|"unreachable"`, **never** auto-joins on `"taken"`) + `_tryAnchor(roomId)` (now a thin wrapper: `_claimAnchor` then auto-join on `"taken"`, preserving its existing public-room behavior exactly). `_joinAsClient(anchorId)`'s two early failure points (can't create our own `Peer`; our own `Peer` never opens) now return `"no-broker"` instead of `"unreachable"` — its later failure points (the target anchor doesn't respond/isn't valid) keep returning `"unreachable"`, which `joinPrivateRoom` maps to `Error("not-found")` (a non-responding anchor id, for a private room, almost always means a wrong or expired code) while `"no-broker"` maps to `Error("unreachable")` (a genuine connectivity problem, different message). `connect()` (public path) is unaffected — it doesn't distinguish `"no-broker"` from `"unreachable"`, both just mean "try the next slot," so this rename is backward-compatible.

- [ ] **Step 1: Write the failing test for the code generator**

`randomCode()` is the one pure, easily-unit-testable piece here (everything else is WebRTC-dependent, same as the rest of this file — no test exists for it today, matching the project's convention). Create `src/net/peerRoom.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/net/peerRoom.test.js`
Expected: FAIL — `randomCode` is not exported from `./peerRoom.js` (doesn't exist yet)

- [ ] **Step 3: Implement the changes in `src/net/peerRoom.js`**

Add near the top of the file, after the `CONNECT_TIMEOUT_MS` constant:

```js
/** Characters allowed in a private room code — excludes 0/O and 1/I/L, which read ambiguously out loud or in a small font. */
const CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 5;
const PRIVATE_PREFIX = "snowflow-priv-";
/** Collisions are vanishingly unlikely (36-ish possibilities^5) — this bounds the retry loop, not a realistic ceiling. */
const MAX_CODE_ATTEMPTS = 5;

/** @returns {string} a short, human-typeable private room code. */
export function randomCode() {
    let s = "";
    for (let i = 0; i < CODE_LENGTH; i++) {
        s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    return s;
}
```

Replace the existing `_tryAnchor` method:

```js
    /**
     * Try to become the anchor of `roomId`. If the id is taken, join as a
     * client instead — the public-room slot search wants exactly this
     * "whoever's there is fine" behavior. Returns "anchored", "joined", or
     * "full"/"unreachable"/"no-broker".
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
```

with:

```js
    /**
     * Attempt to claim `roomId` as this peer's own anchor id. Returns
     * "anchored" | "taken" | "unreachable" — never auto-joins on "taken",
     * unlike `_tryAnchor` below, so a caller that must NOT accidentally join
     * a stranger's room on an id collision (private room creation) can
     * retry with a different id instead of ending up in the wrong room.
     */
    async _claimAnchor(roomId) {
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
        return claimed === "taken" ? "taken" : "unreachable";
    }

    /**
     * Try to become the anchor of `roomId`. If the id is taken, join as a
     * client instead — the public-room slot search wants exactly this
     * "whoever's there is fine" behavior. Returns "anchored", "joined", or
     * "full"/"unreachable"/"no-broker".
     */
    async _tryAnchor(roomId) {
        const claim = await this._claimAnchor(roomId);
        if (claim !== "taken") return claim;
        return this._joinAsClient(roomId);
    }

    /**
     * Create a new private room under a fresh, short, human-typeable code.
     * Unlike the public slot search, a code collision must never silently
     * join whatever stranger's room already holds that code — so this
     * claims anchor identity directly (`_claimAnchor`, not `_tryAnchor`)
     * and just picks a different code on "taken" instead of joining.
     * @returns {Promise<string>} the claimed code
     */
    async createPrivateRoom() {
        for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
            const code = randomCode();
            const claim = await this._claimAnchor(PRIVATE_PREFIX + code);
            if (claim === "anchored") {
                this.roomId = PRIVATE_PREFIX + code;
                this.isAnchor = true;
                return code;
            }
            if (claim === "unreachable") throw new Error("unreachable");
            // "taken" — vanishingly unlikely, but try a fresh code rather
            // than give up on the first collision.
        }
        throw new Error("create-failed");
    }

    /**
     * Join an existing private room by its code. Never attempts to claim
     * the id as anchor — the room's role split (one creator, N joiners) is
     * already decided by the time a code exists to type in.
     * @param {string} code
     * @returns {Promise<void>}
     */
    async joinPrivateRoom(code) {
        const roomId = PRIVATE_PREFIX + String(code).trim().toUpperCase();
        const outcome = await this._joinAsClient(roomId);
        if (outcome === "joined") {
            this.roomId = roomId;
            this.isAnchor = false;
            return;
        }
        if (outcome === "full") throw new Error("full");
        if (outcome === "no-broker") throw new Error("unreachable");
        throw new Error("not-found"); // "unreachable" from _joinAsClient's later, anchor-specific checks
    }
```

Then, in the existing `_joinAsClient` method, change its two early-failure return values from `"unreachable"` to `"no-broker"` — everything else in the method is unchanged:

```js
    async _joinAsClient(anchorId) {
        let peer;
        try {
            peer = new Peer();
        } catch {
            return "no-broker";
        }

        const opened = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
            peer.once("open", () => { clearTimeout(timer); resolve(true); });
            peer.once("error", () => { clearTimeout(timer); resolve(false); });
        });
        if (!opened) { peer.destroy(); return "no-broker"; }
```

(The rest of `_joinAsClient` — from `this.peer = peer;` through the final `return "joined";` — is unchanged. Its later `return "unreachable"` lines, for a non-responding or malformed anchor, stay exactly as they are.)

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/net/peerRoom.test.js`
Expected: PASS (all 3 tests)

- [ ] **Step 5: Manual verification of the private-room flow**

Run: `npm run dev`. Open `http://localhost:5173/` in three separate browser tabs, devtools console open in each.

In tab 1:
```js
const { PeerRoom } = await import("/src/net/peerRoom.js");
const room1 = new PeerRoom();
const code = await room1.createPrivateRoom();
console.log("created:", code, "isAnchor:", room1.isAnchor, "roomId:", room1.roomId);
```
Expected: a 5-character code logged, `isAnchor: true`.

In tab 2, using that code:
```js
const { PeerRoom } = await import("/src/net/peerRoom.js");
const room2 = new PeerRoom();
room2.onPeerJoined = (id) => console.log("tab2: joined by", id);
await room2.joinPrivateRoom("<the code from tab 1, any case>");
console.log("tab2 joined, isAnchor:", room2.isAnchor, "members:", room2.memberIds);
```
Expected: resolves without throwing; `isAnchor: false`; `members` includes tab 1's peer id. Tab 1's console (if `room1.onPeerJoined` was set beforehand) logs the join.

In tab 3, try a wrong code:
```js
const { PeerRoom } = await import("/src/net/peerRoom.js");
const room3 = new PeerRoom();
try {
    await room3.joinPrivateRoom("ZZZZZ");
} catch (err) {
    console.log("expected error:", err.message);
}
```
Expected: `expected error: not-found`.

- [ ] **Step 6: Commit**

```bash
git add src/net/peerRoom.js src/net/peerRoom.test.js
git commit -m "Add private room creation and joining to PeerRoom"
```

---

## Task 2: `initInput` — safe to call more than once

**Files:**
- Modify: `src/core/input.js`

**Interfaces:**
- `initInput(canvas, hooks)` keeps its exact existing signature and behavior on first call. On any subsequent call (same canvas, reused across a leave/rejoin cycle), it now only updates the `onToggleOverlay` hook — it does not re-attach any DOM listener a second time.

**Why this task exists:** once `src/main.js`'s boot sequence becomes re-enterable (Task 5), `initInput` will be called again every time a player leaves a room and enters a new one. Every listener it currently attaches (`click`, `pointerlockchange`, `mousemove`, `contextmenu`, `mousedown`, `mouseup`, `wheel`, `keydown`, `keyup`, `blur`) has no removal path and none of them reference anything that gets disposed between entries (the `input`/`keys` module state is a permanent singleton, and the canvas element itself is the same static `<canvas id="view">` every time) — so the *listeners* only ever need to be attached once, but the `onToggleOverlay` hook must still be refreshed to point at whatever `Overlay` instance the current session created, since the old one gets disposed.

- [ ] **Step 1: Implement the idempotency guard**

In `src/core/input.js`, change:

```js
/** @type {(() => void)|null} */
let onToggleOverlay = null;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ onToggleOverlay?: () => void }} [hooks]
 */
export function initInput(canvas, hooks) {
    onToggleOverlay = hooks?.onToggleOverlay ?? null;

    canvas.addEventListener("click", () => {
```

to:

```js
/** @type {(() => void)|null} */
let onToggleOverlay = null;
let _initialized = false;

/**
 * Safe to call more than once (e.g. after leaving a room and entering a new
 * one) — only the first call attaches DOM listeners; every call refreshes
 * `onToggleOverlay` to point at the current session's overlay.
 * @param {HTMLCanvasElement} canvas
 * @param {{ onToggleOverlay?: () => void }} [hooks]
 */
export function initInput(canvas, hooks) {
    onToggleOverlay = hooks?.onToggleOverlay ?? null;
    if (_initialized) return;
    _initialized = true;

    canvas.addEventListener("click", () => {
```

Every listener registration below that line (through the end of the function body) stays exactly as it is — only the two lines above it and the closing guard change.

- [ ] **Step 2: Manual verification**

Run: `npm run dev`, open the browser console.

```js
const { initInput } = await import("/src/core/input.js");
const canvas = document.getElementById("view");
let calls = 0;
initInput(canvas, { onToggleOverlay: () => { calls++; console.log("hook A fired, count:", calls); } });
initInput(canvas, { onToggleOverlay: () => { calls++; console.log("hook B fired, count:", calls); } });
```

Then press F1 once. Expected: exactly one log line, `"hook B fired, count: 1"` — confirming the second `initInput` call updated the hook rather than adding a second `keydown` listener (which would have logged both "hook A fired" and "hook B fired" for one keypress, since the first-registered listener's closure over the *old* `onToggleOverlay` variable would otherwise still fire independently — the guard prevents that second registration from ever happening).

- [ ] **Step 3: Commit**

```bash
git add src/core/input.js
git commit -m "Make initInput safe to call more than once"
```

---

## Task 3: `index.html` — lobby screen and leave-to-lobby button markup/CSS

**Files:**
- Modify: `index.html`

**Interfaces:** Produces DOM elements Task 4 (`src/ui/lobby.js`) and Task 5 (`src/main.js`) attach behavior to: `#lobby`, `#lobby-actions`, `#lobby-public`, `#lobby-create`, `#lobby-join`, `#lobby-code-input`, `#lobby-status`, `#lobby-code-display`, `#lobby-code-text`, `#lobby-start`, `#leave-room`.

- [ ] **Step 1: Add the CSS**

In `index.html`'s `<style>` block, after the `#net-note` rules (the last rule currently in the file), add:

```css
    /* ---------------------------------------------------------------- lobby */

    #lobby {
        position: fixed;
        inset: 0;
        z-index: 90;
        display: none;
        place-items: center;
        background:
            radial-gradient(120% 90% at 50% 42%, #16202e 0%, #0a1019 55%, #05080d 100%);
    }

    #lobby.show { display: grid; }

    .lobby-inner {
        position: relative;
        width: min(420px, 84vw);
        text-align: center;
    }

    .lobby-actions {
        display: flex;
        flex-direction: column;
        gap: 0.7em;
        margin-top: 3.2em;
    }

    .lobby-actions.lobby-hidden { display: none; }

    .lobby-btn {
        appearance: none;
        border: 1px solid rgba(219, 230, 242, 0.22);
        background: rgba(219, 230, 242, 0.04);
        color: var(--frost);
        font-family: inherit;
        font-size: 11px;
        font-weight: 400;
        letter-spacing: 0.18em;
        text-transform: uppercase;
        padding: 0.9em 1em;
        cursor: pointer;
        transition: border-color 220ms ease, background 220ms ease;
    }

    .lobby-btn:hover:not(:disabled) {
        border-color: var(--accent);
        background: rgba(143, 196, 232, 0.08);
    }

    .lobby-btn:disabled {
        opacity: 0.4;
        cursor: default;
    }

    .lobby-join-row {
        display: flex;
        gap: 0.5em;
    }

    .lobby-join-row .lobby-btn {
        flex: 0 0 auto;
    }

    .lobby-input {
        flex: 1 1 auto;
        min-width: 0;
        appearance: none;
        border: 1px solid rgba(219, 230, 242, 0.22);
        background: rgba(219, 230, 242, 0.04);
        color: var(--frost);
        font-family: inherit;
        font-size: 11px;
        letter-spacing: 0.18em;
        text-transform: uppercase;
        text-align: center;
        padding: 0.9em 0.6em;
    }

    .lobby-input:disabled { opacity: 0.4; }
    .lobby-input:focus { outline: none; border-color: var(--accent); }
    .lobby-input::placeholder { color: var(--frost-dim); text-transform: none; letter-spacing: 0.05em; }

    .lobby-status {
        margin-top: 1.4em;
        min-height: 1.4em;
        font-size: 10px;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        color: var(--frost-dim);
    }

    .lobby-status.error { color: #e8a08f; }

    .lobby-code-display {
        display: none;
        flex-direction: column;
        align-items: center;
        gap: 1em;
        margin-top: 3.2em;
    }

    .lobby-code-display.show { display: flex; }

    .lobby-code-text {
        font-size: clamp(28px, 5vw, 40px);
        font-weight: 200;
        letter-spacing: 0.3em;
        text-indent: 0.3em;
        color: var(--accent);
    }

    .lobby-code-hint {
        font-size: 10px;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        color: var(--frost-dim);
    }

    /* --------------------------------------------------------- leave room */

    #leave-room {
        position: fixed;
        left: 24px;
        top: 22px;
        z-index: 50;
        display: none;
        font-size: 10px;
        letter-spacing: 0.2em;
        text-transform: uppercase;
        color: rgba(219, 230, 242, 0.42);
        text-shadow: 0 1px 12px rgba(0, 0, 0, 0.8);
        cursor: pointer;
        transition: color 200ms ease;
    }

    #leave-room.show { display: block; }
    #leave-room:hover { color: var(--frost); }
```

- [ ] **Step 2: Add the markup**

Change:

```html
    <div id="hint">click to look &nbsp;·&nbsp; wasd to move &nbsp;·&nbsp; f1 for settings</div>
    <div id="net-note"></div>
```

to:

```html
    <div id="hint">click to look &nbsp;·&nbsp; wasd to move &nbsp;·&nbsp; f1 for settings</div>
    <div id="net-note"></div>
    <div id="leave-room">‹ leave to lobby</div>

    <div id="lobby">
        <div class="lobby-inner">
            <div class="wordmark">SNOWFLOW</div>

            <div class="lobby-actions" id="lobby-actions">
                <button class="lobby-btn" id="lobby-public" type="button">Play Public</button>
                <button class="lobby-btn" id="lobby-create" type="button">Create Private Room</button>
                <div class="lobby-join-row">
                    <input
                        class="lobby-input" id="lobby-code-input" type="text"
                        placeholder="room code" maxlength="6" autocomplete="off" spellcheck="false"
                    />
                    <button class="lobby-btn" id="lobby-join" type="button">Join</button>
                </div>
            </div>

            <div class="lobby-code-display" id="lobby-code-display">
                <div class="lobby-code-text" id="lobby-code-text"></div>
                <div class="lobby-code-hint">share this code, then</div>
                <button class="lobby-btn" id="lobby-start" type="button">Start ▶</button>
            </div>

            <div class="lobby-status" id="lobby-status"></div>
        </div>
    </div>
```

(`.wordmark` reuses the existing rule already defined for `#boot` — it's not scoped to `#boot` specifically, so the lobby's title gets the identical typography and entrance animation for free.)

- [ ] **Step 3: Verify**

Run: `npm run build` — confirms the HTML is well-formed enough for Vite's asset pipeline (it doesn't parse/validate HTML semantics, but catches gross malformation). Read the diff back once and confirm every `id` referenced in Step 2's markup matches exactly one CSS selector from Step 1 (no typos) — this file has no JS behavior yet, so a visual check isn't possible until Task 4/5 wire it up; a careful re-read is the available verification here.

- [ ] **Step 4: Commit**

```bash
git add index.html
git commit -m "Add lobby screen and leave-to-lobby button markup/CSS"
```

---

## Task 4: `src/ui/lobby.js` — the Lobby UI module

**Files:**
- Create: `src/ui/lobby.js`

**Interfaces:**
- Consumes: `PeerRoom` (Task 1's `createPrivateRoom`/`joinPrivateRoom`/`connect`), the DOM elements from Task 3.
- Produces: `class Lobby` — `new Lobby({onEnter: (room: PeerRoom) => void})`, `.show()`, `.hide()`, `.playPublic()` (programmatic equivalent of clicking "Play Public," for Task 5's `?peers=N` dev-flag wiring).

- [ ] **Step 1: Implement `src/ui/lobby.js`**

```js
/**
 * The pre-game lobby — choose public play, create a private room, or join
 * one by code, before any WebGPU/game state exists.
 *
 * Owns its own DOM interactions and a short-lived `PeerRoom` per attempt.
 * Public play and a successful private join/create hand that room straight
 * to `onEnter` and get out of the way — this module never touches the scene,
 * the engine, or anything game-related. For public play the handed-over
 * room hasn't even called `connect()` yet (that's `enterGame`'s job, in
 * `main.js` — see `playPublic()` below for why this module never calls it
 * itself); for private create/join, `connect()`-equivalent work has already
 * fully resolved by the time `onEnter` fires, per the design's "don't build
 * the auto-join trade-off silently, and don't leave a player unsure whether
 * their private room actually worked" reasoning.
 */

import { PeerRoom } from "../net/peerRoom.js";

const PRIVATE_ERROR_MESSAGES = {
    "not-found": "room not found — check the code",
    full: "that room is full (8/8)",
    unreachable: "multiplayer unreachable — try again",
};

export class Lobby {
    /** @param {{ onEnter: (room: PeerRoom) => void }} opts */
    constructor(opts) {
        this.onEnter = opts.onEnter;

        this.root = document.getElementById("lobby");
        this.actions = document.getElementById("lobby-actions");
        this.status = document.getElementById("lobby-status");
        this.codeDisplay = document.getElementById("lobby-code-display");
        this.codeText = document.getElementById("lobby-code-text");
        this.startBtn = document.getElementById("lobby-start");
        this.publicBtn = document.getElementById("lobby-public");
        this.createBtn = document.getElementById("lobby-create");
        this.joinBtn = document.getElementById("lobby-join");
        this.codeInput = /** @type {HTMLInputElement} */ (
            document.getElementById("lobby-code-input")
        );

        /** The room a successful `createPrivateRoom()` produced, waiting on the "Start" click. */
        this._pendingRoom = null;
        this._busy = false;

        this.publicBtn.addEventListener("click", () => this.playPublic());
        this.createBtn.addEventListener("click", () => this._createPrivate());
        this.joinBtn.addEventListener("click", () => this._joinPrivate());
        this.codeInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") this._joinPrivate();
        });
        this.startBtn.addEventListener("click", () => {
            const room = this._pendingRoom;
            this._pendingRoom = null;
            this._enter(room);
        });
    }

    show() {
        this._reset();
        this.root.classList.add("show");
    }

    hide() {
        this.root.classList.remove("show");
    }

    /**
     * Programmatic equivalent of clicking "Play Public" — public play never
     * waits on the network (see the module docstring), so this can fire
     * immediately without an async round-trip.
     *
     * Deliberately does NOT call `room.connect()` itself — it hands over a
     * freshly constructed, not-yet-connected room, and `enterGame` (in
     * `main.js`) is the one place that ever calls `connect()` on it. Calling
     * it here too would race a second, concurrent `connect()` attempt
     * against the same `PeerRoom` instance's internal state (`_conns`,
     * `this.peer`, its slot-search loop) — `PeerRoom` was never built to
     * have two `connect()` calls in flight on one instance at once.
     */
    playPublic() {
        const room = new PeerRoom();
        this._enter(room);
    }

    _reset() {
        this._busy = false;
        this._pendingRoom = null;
        this._setStatus("");
        this.actions.classList.remove("lobby-hidden");
        this.codeDisplay.classList.remove("show");
        this._setButtonsEnabled(true);
        this.codeInput.value = "";
    }

    _setButtonsEnabled(enabled) {
        this.publicBtn.disabled = !enabled;
        this.createBtn.disabled = !enabled;
        this.joinBtn.disabled = !enabled;
        this.codeInput.disabled = !enabled;
    }

    _setStatus(text, isError) {
        this.status.textContent = text;
        this.status.classList.toggle("error", !!isError);
    }

    async _createPrivate() {
        if (this._busy) return;
        this._busy = true;
        this._setButtonsEnabled(false);
        this._setStatus("creating room…");

        const room = new PeerRoom();
        try {
            const code = await room.createPrivateRoom();
            this._pendingRoom = room;
            this.actions.classList.add("lobby-hidden");
            this.codeText.textContent = code;
            this.codeDisplay.classList.add("show");
            this._setStatus("");
        } catch (err) {
            room.dispose();
            this._setStatus(
                err.message === "unreachable"
                    ? "multiplayer unreachable — try again"
                    : "couldn't create a room — try again",
                true
            );
            this._busy = false;
            this._setButtonsEnabled(true);
        }
    }

    async _joinPrivate() {
        if (this._busy) return;
        const code = this.codeInput.value.trim();
        if (!code) {
            this._setStatus("enter a room code first", true);
            return;
        }
        this._busy = true;
        this._setButtonsEnabled(false);
        this._setStatus("joining…");

        const room = new PeerRoom();
        try {
            await room.joinPrivateRoom(code);
            this._enter(room);
        } catch (err) {
            room.dispose();
            this._setStatus(PRIVATE_ERROR_MESSAGES[err.message] || "couldn't join — try again", true);
            this._busy = false;
            this._setButtonsEnabled(true);
        }
    }

    _enter(room) {
        this.hide();
        this.onEnter(room);
    }
}
```

- [ ] **Step 2: Manual verification**

Run: `npm run dev`, open `http://localhost:5173/` in the browser. This module isn't wired into `main.js` yet (Task 5), so exercise it directly from the console:

```js
const { Lobby } = await import("/src/ui/lobby.js");
const lobby = new Lobby({ onEnter: (room) => console.log("entered with room:", room) });
lobby.show();
```

Expected: the lobby screen appears (dark gradient, "SNOWFLOW" wordmark, three actions). Click "Create Private Room" — expect a brief "creating room…" status, then the actions row hides and a 5-character code appears with a "Start ▶" button. Click "Start" — expect `"entered with room:"` logged with a `PeerRoom` instance, and the lobby screen disappears. Reload and repeat, this time typing a nonexistent code into "Join" — expect the specific "room not found — check the code" error, buttons re-enabled, lobby still showing.

- [ ] **Step 3: Commit**

```bash
git add src/ui/lobby.js
git commit -m "Add the Lobby UI module"
```

---

## Task 5: Wire the lobby into `src/main.js` — re-enterable boot, leave-to-lobby

**Files:**
- Modify: `src/main.js`
- Modify: `src/core/loading.js`, `src/ui/overlay.js`, `src/net/peerRoom.js` (Steps 9-10, added after this task's own review found gaps only visible once `main.js` actually made the boot sequence re-enterable — see those steps for why each file needed a small change)

**Interfaces:**
- Consumes: `Lobby` (Task 4), `PeerRoom`'s methods (Task 1), the `#leave-room` element (Task 3).
- The module no longer auto-boots into the game on load — it shows the lobby first. `enterGame(room: PeerRoom)` replaces the body of the old `boot()`, taking an already-constructed `PeerRoom` (public: connecting in the background; private: already connected) instead of constructing its own. It is safely re-callable.

This is the most cross-cutting task in this plan — every engine/scene-scoped side effect the current `boot()` registers (`onChange` subscriptions, the `window.resize` listener) must be tracked and reversed on leave, or a second `enterGame()` call leaks a listener that still closes over the *previous*, disposed engine/scene/terrain/figure. `initInput` (Task 2) and the DOM elements (Task 3) are already safe to reuse across calls; this task is where the remaining leaks get closed.

- [ ] **Step 1: Restructure imports and top-level flow**

Change:

```js
import { registerShaders } from "./shaders/registry.js";
import { S, onChange } from "./core/settings.js";
```

(no change to this specific line — `onChange` is already imported) — but add, right after the existing `PeerRoom`/`NetSync`/`RemotePlayerManager` imports:

```js
import { PeerRoom } from "./net/peerRoom.js";
import { NetSync } from "./net/sync.js";
import { RemotePlayerManager } from "./net/remotePlayers.js";
import { Lobby } from "./ui/lobby.js";
```

- [ ] **Step 2: Rename `boot` to `enterGame`, parameterize on `room`, and remove the `?peers` block and the `PeerRoom`/`NetSync` construction line**

Change the function signature and its first lines:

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

    if (!navigator.gpu) {
        loading.fail("WebGPU is not available in this browser.");
        return;
    }

    await loading.phase("creating device", 0.05);
```

to:

```js
/**
 * Boot the WebGPU scene and enter a room. Safe to call more than once — see
 * `leaveToLobby()` below, which tears down everything this function creates.
 * @param {PeerRoom} room already-connected (private) or connecting (public).
 */
async function enterGame(room) {
    const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("view"));

    /** Cleanup callbacks for everything this call registers outside its own scope-local objects. */
    const cleanups = [];

    await loading.phase("creating device", 0.05);
```

(The `navigator.gpu` check moves out of this function entirely — see Step 6, it now gates whether the lobby is even shown.)

- [ ] **Step 3: Track the resize listener and settings subscriptions for cleanup**

Change:

```js
    const applyScale = () => engine.setHardwareScalingLevel(1 / S.resolutionScale);
    applyScale();
    onChange("resolutionScale", applyScale);
    window.addEventListener("resize", () => engine.resize());
```

to:

```js
    const applyScale = () => engine.setHardwareScalingLevel(1 / S.resolutionScale);
    applyScale();
    cleanups.push(onChange("resolutionScale", applyScale));
    const onResize = () => engine.resize();
    window.addEventListener("resize", onResize);
    cleanups.push(() => window.removeEventListener("resize", onResize));
```

Change:

```js
    onChange("showTerrain", (v) => (terrain.mesh.isVisible = v));
```

to:

```js
    cleanups.push(onChange("showTerrain", (v) => (terrain.mesh.isVisible = v)));
```

Change:

```js
    onChange("showCharacter", (v) => figure.setVisible(v));
```

to:

```js
    cleanups.push(onChange("showCharacter", (v) => figure.setVisible(v)));
```

Change:

```js
    onChange("showWake", (v) => wake.setEnabled(v));
```

to:

```js
    cleanups.push(onChange("showWake", (v) => wake.setEnabled(v)));
```

- [ ] **Step 4: Take `room` as a parameter instead of constructing it**

Change:

```js
    // ---------------------------------------------------------- multiplayer
    const room = new PeerRoom();
    const net = new NetSync(room);
```

to:

```js
    // ---------------------------------------------------------- multiplayer
    // `room` is passed in already-connected (private rooms) or connecting in
    // the background (public play) — see `Lobby`, which owns that decision.
    const net = new NetSync(room);
```

- [ ] **Step 5: Replace the old blocking-avoidance networking block with a leave-to-lobby-aware version**

Change:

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

to:

```js
    // ------------------------------------------------------------ networking
    // Private rooms arrive already connected (`Lobby` resolved `connect()`-
    // equivalent work before ever calling `onEnter`). Public rooms arrive
    // NOT yet connected — `Lobby.playPublic()` deliberately never calls
    // `room.connect()` itself (calling it twice on one `PeerRoom` would race
    // two concurrent slot searches against the same internal state), so this
    // is the one place `connect()` is triggered for the public path.
    // Deliberately not awaited: this function must not block the loading
    // screen on it (see the multiplayer plan's own history for why — an
    // unreachable broker used to freeze boot for up to ~30s here).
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
        // `room.roomId` is only ever set once `connect()` (or its private-
        // room equivalent) has actually succeeded — so its presence here
        // distinguishes "already connected by Lobby" (private) from "not
        // connected yet, needs triggering" (public) unambiguously.
        const reportOutcome = () => {
            const n = room.memberIds.length + 1;
            showNetNote(`multiplayer connected · ${n} player${n === 1 ? "" : "s"}`);
        };
        if (room.roomId) {
            // Already connected (private room, resolved in the lobby).
            reportOutcome();
        } else {
            room.connect().then(reportOutcome).catch((err) => {
                console.debug("[net] multiplayer unavailable:", err);
                showNetNote("multiplayer unreachable · playing solo");
            });
        }
    }
```

- [ ] **Step 6: Add teardown, `leaveToLobby`, and the new module-load entry point**

Change the very end of the file, from `await loading.done();` through the final `boot().catch(...)` call:

```js
    await loading.done();
    setTimeout(() => overlay.resetSpikes(), 800);

    globalThis.SNOWFLOW = {
        engine, scene, rig, character, figure, contact, spray, wake, spells,
        overlay, terrain, sky, shadows, post, depthPass,
        room, net, remotePlayers,
        S, input, perfStats: stats,
    };
}

boot().catch((err) => {
    console.error(err);
    loading.fail("Startup failed — see console.");
});
```

to:

```js
    await loading.done();
    setTimeout(() => overlay.resetSpikes(), 800);

    globalThis.SNOWFLOW = {
        engine, scene, rig, character, figure, contact, spray, wake, spells,
        overlay, terrain, sky, shadows, post, depthPass,
        room, net, remotePlayers,
        S, input, perfStats: stats,
    };

    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.add("show");

    currentSession = {
        cleanups, engine, scene, room, remotePlayers,
        stopRenderLoop: () => engine.stopRenderLoop(),
    };
}

/** @type {{cleanups: (() => void)[], engine: any, scene: any, room: PeerRoom, remotePlayers: RemotePlayerManager, stopRenderLoop: () => void}|null} */
let currentSession = null;

/** Tear down everything the current `enterGame()` call created. Safe to call when nothing is active. */
function teardownCurrentSession() {
    if (!currentSession) return;
    const { cleanups, engine, scene, room, remotePlayers, stopRenderLoop } = currentSession;
    stopRenderLoop();
    for (const fn of cleanups) fn();
    if (document.pointerLockElement) document.exitPointerLock();
    remotePlayers.dispose();
    room.dispose();
    scene.dispose();
    engine.dispose();
    globalThis.SNOWFLOW = undefined;
    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.remove("show");
    const netNote = document.getElementById("net-note");
    if (netNote) netNote.classList.remove("show");
    currentSession = null;
}

function leaveToLobby() {
    teardownCurrentSession();
    lobby.show();
}

const lobby = new Lobby({
    onEnter: (room) => {
        enterGame(room).catch((err) => {
            console.error(err);
            loading.fail("Startup failed — see console.");
        });
    },
});

document.getElementById("leave-room")?.addEventListener("click", leaveToLobby);

if (!navigator.gpu) {
    loading.fail("WebGPU is not available in this browser.");
} else {
    // Dev convenience: `?peers=N` auto-opens N-1 more windows to this same
    // page for fast multiplayer iteration, and auto-selects "Play Public"
    // in every window (including this one) so testing doesn't need N manual
    // clicks through the lobby. `autoopened=1` on the opened windows
    // prevents them from opening further windows of their own.
    const params = new URLSearchParams(location.search);
    const peerCount = parseInt(params.get("peers") || "1", 10);
    if (peerCount > 1 && !params.has("autoopened")) {
        for (let i = 1; i < peerCount; i++) {
            window.open(location.pathname + "?autoopened=1", "_blank");
        }
    }
    if (peerCount > 1) {
        lobby.playPublic();
    } else {
        lobby.show();
    }
}
```

Note this drops the `boot()` name and its top-level `.catch(...)` entirely — `enterGame` is now only ever invoked from `Lobby`'s `onEnter` callback, which already has its own `.catch(...)` wired at the call site above, matching what the removed top-level call used to do.

- [ ] **Step 7: Manual end-to-end verification**

Run: `npm run dev`, open `http://localhost:5173/`.

Expected: the lobby screen appears (not the WebGPU scene) — this is the biggest behavior change in the whole plan, confirm it first. Click "Play Public" — expect the existing loading-screen sequence to run, then the game world with the leave-to-lobby button visible in the top-left corner. Click it — expect the render loop to stop, the scene to visually clear/disappear, and the lobby screen to reappear. Click "Create Private Room" — expect a code, click "Start ▶" — expect the game to boot again (a **second** full loading sequence; this is expected, see the Known Risks note below) and enter as anchor of that private room.

Open a second tab, join the same code via "Join Room," confirm both tabs see each other's avatar (same cross-tab verification as the original multiplayer plan). In the first tab, leave to lobby again and click "Play Public" a third time — confirm no duplicated input behavior (mouse look isn't doubled in sensitivity, F1 toggles the overlay exactly once per press, WASD movement isn't doubled) — this is what Task 2's idempotency fix and this task's `cleanups` tracking are both protecting against; a third full boot cycle is the point in this sequence most likely to surface a leaked listener from either of the first two.

**Known risk, not fully verifiable in this environment:** disposing a `WebGPUEngine`/`Scene` and constructing fresh ones against the same `<canvas>` element is a supported Babylon.js pattern, but has not been exercised by any implementer or reviewer of this plan in a real browser (no browser is available in this environment, same limitation as the rest of this project's networking code). If entering a **second** room ever fails to render, hangs on the loading screen, or throws a WebGPU context error, that is the first thing to suspect — check `engine.dispose()`'s actual behavior and whether the WebGPU canvas context needs to be explicitly released/reconfigured before a new `WebGPUEngine` can claim it again.

- [ ] **Step 8: Commit**

```bash
git add src/main.js
git commit -m "Wire the lobby into main.js: re-enterable boot, leave-to-lobby"
```

---

### Fix round: boot-screen visibility and per-session cleanup gaps

The task reviewer traced every module `enterGame` touches (not just `main.js` itself) and found four real gaps Steps 1-8 didn't cover — three of them because the *default* page-load path (show the lobby, wait for a click) was never exercised by the brief's own reasoning, which focused on the `?peers=N` path that skips the lobby entirely.

- [ ] **Step 9: Fix boot-screen visibility, `loading.js`'s one-shot state, and `Overlay`'s missing cleanup**

**9a. `src/core/loading.js` — the boot screen (`#boot`, z-index 100) is never hidden before the lobby (`#lobby`, z-index 90) is shown, and its state can't be shown a second time.**

`loading.done()` only ever runs at the *end* of `enterGame()` — on the default page-load path, `enterGame()` hasn't run yet when `lobby.show()` is called, so `#boot` sits fully opaque over the lobby forever; the three buttons are rendered but neither visible nor clickable. Separately, `done()` physically removes `#boot` from the DOM 6 seconds after first use (`root?.remove()`), so even after fixing the first problem, a *second* `enterGame()` call would have no boot screen left to show progress on.

Change:

```js
export async function done() {
    await phase("ready", 1);
    // Let the bar visibly land before the fade starts.
    await new Promise((r) => setTimeout(r, 360));
    root?.classList.add("gone");
    hint?.classList.add("show");
    setTimeout(() => {
        root?.remove();
        hint?.classList.remove("show");
    }, 6000);
}
```

to:

```js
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

/** Hide the boot screen immediately, no fade — used once, before the lobby is first shown. */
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
```

(`fail()` is unchanged — a WebGPU-unavailable or fatal startup failure stays a terminal, physically-removed state; it was never reachable more than once per page load before this task and still isn't.)

**9b. `src/main.js` — call `loading.hide()` before the first `lobby.show()`, and `loading.reset()` at the start of every `enterGame()`.**

In `enterGame(room)`, right after the `cleanups` array is declared and before `await loading.phase("creating device", 0.05);`, add:

```js
    loading.reset();
```

In the module-load entry point (added in Step 6), change:

```js
if (!navigator.gpu) {
    loading.fail("WebGPU is not available in this browser.");
} else {
    // Dev convenience: `?peers=N` auto-opens N-1 more windows to this same
```

to:

```js
if (!navigator.gpu) {
    loading.fail("WebGPU is not available in this browser.");
} else {
    loading.hide();
    // Dev convenience: `?peers=N` auto-opens N-1 more windows to this same
```

**9c. `src/ui/overlay.js` — `Overlay` has no `dispose()`; every `enterGame()` call creates a new one that's never removed.**

`Overlay`'s constructor appends a `<style>` to `document.head` and a `<div id="ov">` (holding every widget) to `document.body`; neither is ever removed. Leaving to the lobby and entering a new room leaves the previous session's full settings-panel DOM subtree in the document — duplicate `id="ov"` elements accumulate, and each retains references to that session's disposed `CameraRig`/`CharacterController` via `this.rig`/`this.character`, keeping the whole prior scene's object graph reachable.

In the constructor, change:

```js
    constructor(refs) {
        const style = document.createElement("style");
        style.textContent = CSS;
        document.head.appendChild(style);

        const el = document.createElement("div");
```

to:

```js
    constructor(refs) {
        const style = document.createElement("style");
        style.textContent = CSS;
        document.head.appendChild(style);
        this._styleEl = style;

        const el = document.createElement("div");
```

Then add a `dispose()` method to the class (placement doesn't matter — anywhere at the class's top level, e.g. right after the constructor):

```js
    /** Remove every DOM node this instance created. No other cleanup is needed — confirmed via grep that this file registers no `window`/`document` listeners, timers, or rAF loops of its own; its per-frame `update()` is driven externally by the render loop, which already stops before this runs. */
    dispose() {
        this.el.remove();
        this._styleEl.remove();
    }
```

**9d. `src/main.js` — wire `overlay.dispose()` and the `#hint` element into teardown.**

Change the `currentSession = {...}` assignment at the end of `enterGame`:

```js
    currentSession = {
        cleanups, engine, scene, room, remotePlayers,
        stopRenderLoop: () => engine.stopRenderLoop(),
    };
```

to:

```js
    currentSession = {
        cleanups, engine, scene, room, remotePlayers, overlay,
        stopRenderLoop: () => engine.stopRenderLoop(),
    };
```

Change `teardownCurrentSession`:

```js
function teardownCurrentSession() {
    if (!currentSession) return;
    const { cleanups, engine, scene, room, remotePlayers, stopRenderLoop } = currentSession;
    stopRenderLoop();
    for (const fn of cleanups) fn();
    if (document.pointerLockElement) document.exitPointerLock();
    remotePlayers.dispose();
    room.dispose();
    scene.dispose();
    engine.dispose();
    globalThis.SNOWFLOW = undefined;
    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.remove("show");
    const netNote = document.getElementById("net-note");
    if (netNote) netNote.classList.remove("show");
    currentSession = null;
}
```

to:

```js
function teardownCurrentSession() {
    if (!currentSession) return;
    const { cleanups, engine, scene, room, remotePlayers, overlay, stopRenderLoop } = currentSession;
    stopRenderLoop();
    for (const fn of cleanups) fn();
    if (document.pointerLockElement) document.exitPointerLock();
    overlay.dispose();
    remotePlayers.dispose();
    room.dispose();
    scene.dispose();
    engine.dispose();
    globalThis.SNOWFLOW = undefined;
    const leaveBtn = document.getElementById("leave-room");
    if (leaveBtn) leaveBtn.classList.remove("show");
    const netNote = document.getElementById("net-note");
    if (netNote) netNote.classList.remove("show");
    const hint = document.getElementById("hint");
    if (hint) hint.classList.remove("show");
    currentSession = null;
}
```

(`#hint`'s own display cycle, from `loading.done()`, is a plain 6-second fade the user may or may not still be seeing when they leave — hiding it on teardown just prevents it lingering visibly over the lobby if they leave quickly.)

- [ ] **Step 10: Fix a ghost-anchor risk when leaving mid-connect**

**Why this belongs in `src/net/peerRoom.js`, a file from Task 1:** before this task, nothing ever disposed a `PeerRoom` while its `connect()`/`createPrivateRoom()`/`joinPrivateRoom()` call was still in flight — the room, once constructed, lived for the rest of the page's life. `enterGame`'s non-awaited `room.connect()` (Step 5) plus the new leave-to-lobby path (Step 6) together make that reachable for the first time: click "Play Public," then leave within the connect attempt's window (up to `maxSlots × CONNECT_TIMEOUT_MS`, around 30s worst case) and `room.dispose()` runs while `_claimAnchor`/`_joinAsClient` still has an in-flight `await`. `dispose()` only destroys whatever `this.peer` happens to be *at that moment* — if the claim/join succeeds *after* `dispose()` already ran, the newly-created `Peer` gets assigned to `this.peer` and wired up regardless, becoming a live anchor or mesh member nobody will ever destroy, one other real (unrelated) players' browsers could still connect to.

In the constructor, add a disposed flag right after `this._joinedPeers = new Set();`:

```js
        this._disposed = false;
```

In `connect()`, add a check at the top of the loop body:

```js
    async connect() {
        for (let slot = 0; slot < this.maxSlots; slot++) {
            if (this._disposed) throw new Error("solo");
            const roomId = this.roomPrefix + slot;
```

In `_claimAnchor`, add a guard right after the `claimed` promise resolves, before it's used:

```js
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

        if (this._disposed) {
            peer.destroy();
            return "unreachable";
        }

        if (claimed === true) {
```

(This replaces the existing `if (claimed === true) {` line with the disposed check plus that same line — nothing else in the method changes.)

In `_joinAsClient`, add the equivalent guard right after its first await (own-peer-open) resolves, before `this.peer = peer` is ever reached:

```js
        const opened = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
            peer.once("open", () => { clearTimeout(timer); resolve(true); });
            peer.once("error", () => { clearTimeout(timer); resolve(false); });
        });
        if (this._disposed) { peer.destroy(); return "no-broker"; }
        if (!opened) { peer.destroy(); return "no-broker"; }

        this.peer = peer;
        this._wireIncoming();
```

And, defensively, right after the later `helloResult` await resolves (by this point `this.peer` is already assigned, so `dispose()` will have already destroyed it if it ran during this window — this check just avoids proceeding to register handlers on an already-torn-down room rather than preventing a new ghost):

```js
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

        if (this._disposed) return "unreachable";
        if (!helloResult) return "unreachable";
```

`dispose()` itself needs one change — set the flag first, before anything else:

```js
    dispose() {
        for (const { events, state } of this._conns.values()) {
            events && events.close();
            state && state.close();
        }
        this._conns.clear();
        if (this.peer) this.peer.destroy();
    }
```

to:

```js
    dispose() {
        this._disposed = true;
        for (const { events, state } of this._conns.values()) {
            events && events.close();
            state && state.close();
        }
        this._conns.clear();
        if (this.peer) this.peer.destroy();
    }
```

`createPrivateRoom()`/`joinPrivateRoom()` need no direct changes — they inherit this protection entirely through `_claimAnchor`/`_joinAsClient`.

- [ ] **Step 11: Verify and commit the fix round**

Run: `npm run build`, `npx vitest run` (existing `peerRoom.test.js` suite — should stay 3/3 passing, unaffected). Re-trace: confirm `loading.hide()` runs before the very first `lobby.show()`/`lobby.playPublic()` call on every code path through the module-load entry point; confirm `loading.reset()` runs at the start of every `enterGame()` call including the first; confirm `overlay.dispose()` is called exactly once per `teardownCurrentSession()` run and never on an already-disposed `Overlay`; confirm every `_disposed` check in `peerRoom.js` sits between an `await` and the next line that would assign `this.peer` or proceed to wire up handlers, not after such a line.

```bash
git add src/main.js src/core/loading.js src/ui/overlay.js src/net/peerRoom.js
git commit -m "Fix boot-screen visibility, per-session cleanup gaps, and a ghost-anchor risk on leave-mid-connect"
```

### Fix round 2: a fifth ghost-anchor path `_disposed` didn't cover

The re-review of Step 10's fix found that `_maybeBecomeAnchor` — the existing (pre-this-plan) anchor-failover logic, unrelated to any of Steps 9-10's edits — is a fifth instance of the exact same shape Step 10 exists to close, and it's a *more* dangerous one: `dispose()`'s own connection-close loop can trigger it *synchronously*, during `dispose()` itself.

Trace: `dispose()` sets `this._disposed = true` first, then closes every tracked connection (`events.close()`/`state.close()`). PeerJS can fire a `"close"` event synchronously from that call, which reaches `_handlePeerLeft` → `_maybeBecomeAnchor(departedId)` — still inside the same `dispose()` call. `_maybeBecomeAnchor` has no `_disposed` check, so it can register a brand-new `Peer` under the well-known room id and, once its own `"open"` event fires (asynchronously, after `dispose()` has already returned), assign it to `this.peer` and wire it up — producing exactly the "ghost anchor nobody will ever destroy" outcome Step 10 was built to prevent, this time via the *anchor-failover* path rather than the join path.

- [ ] **Step 12: Close the `_maybeBecomeAnchor` gap and re-verify**

In `src/net/peerRoom.js`, change:

```js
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
```

to:

```js
    _maybeBecomeAnchor(departedId) {
        if (this._disposed) return;
        if (departedId !== this.roomId) return; // anchor's peer id == the room id
        const candidates = [this.selfId, ...this.memberIds].sort();
        if (candidates[0] !== this.selfId) return;
        const anchor = new Peer(this.roomId);
        anchor.once("open", () => {
            if (this._disposed) {
                anchor.destroy();
                return;
            }
            this.isAnchor = true;
            // Route future incoming connections through the new anchor peer.
            this.peer = anchor;
            this._wireIncoming();
        });
        anchor.once("error", () => anchor.destroy());
    }
```

The entry guard covers the synchronous-cascade-during-`dispose()` case (`_disposed` is already `true` by the time `_handlePeerLeft` could reach this method, since `dispose()` sets it before closing any connection); the guard inside `once("open")` covers the case where `dispose()` happens later, while this claim attempt is still asynchronously in flight — the same pattern Step 10 already established for `_claimAnchor`/`_joinAsClient`.

Run: `npm run build`, `npx vitest run` (still 3/3 for `peerRoom.test.js`, unaffected — this method has no dedicated test, matching the rest of this file's WebRTC-dependent convention). Re-trace: confirm the entry guard sits before the existing `if (departedId !== this.roomId) return;` line, and confirm the `once("open")` guard sits as the very first statement inside that callback, before `this.isAnchor = true`.

```bash
git add src/net/peerRoom.js
git commit -m "Close _maybeBecomeAnchor's ghost-anchor path, found during Step 10's re-review"
```

### Fix round 3: final whole-branch review findings

The final review (after all 5 tasks and both prior fix rounds) traced the full lobby → enterGame → leave → enterGame-again cycle end to end and found four Important, cross-task issues no single task's scoped review could see — plus two cheap items worth doing in the same pass. All four Important findings share a root cause: every prior review looked at one task's diff; this is the first pass that read `enterGame`, `Lobby`, and `input.js` together as one system.

- [ ] **Step 13: Reset stale input state on leave (`src/core/input.js`, `src/main.js`)**

`initInput`'s listeners are permanent (Task 2) and `input.spellPressed` is cleared only by `endFrame()`, which only runs inside the render loop. So: leave to lobby (no render loop running), press a digit key for any reason — including typing part of a room code, since `2`-`9` are valid code characters — and `input.spellPressed` latches with nothing to clear it. The next `enterGame()`'s very first `spells.update()` call reads it and casts a spell nobody asked for, complete with camera shake, terrain deformation, and a broadcast to every peer in the new room.

In `src/core/input.js`, add after `let _initialized = false;`:

```js
/**
 * Clear all held/latched input state — called when leaving a room. Without
 * this, a key held or a digit pressed while the lobby is showing (the
 * `window` listeners `initInput` attaches are permanent, per the
 * idempotency guard above) survives into the next `enterGame()`'s first
 * frame: a stray `spellPressed` would cast a spell unprompted the instant
 * the new session's render loop starts polling it. Also clears
 * `onToggleOverlay` so F1 in the lobby is a no-op instead of toggling a
 * disposed session's `Overlay`.
 */
export function resetInput() {
    for (const k in keys) keys[k] = false;
    input.moveX = 0;
    input.moveZ = 0;
    input.moving = false;
    input.lookX = 0;
    input.lookY = 0;
    input.zoomDelta = 0;
    input.surf = false;
    input.sprint = false;
    input.spellPressed = 0;
    input.spellHeld2 = false;
    onToggleOverlay = null;
}
```

In `src/main.js`, add `resetInput` to the existing import:

```js
import { initInput, pollInput, endFrame, input } from "./core/input.js";
```

becomes:

```js
import { initInput, pollInput, endFrame, input, resetInput } from "./core/input.js";
```

Then in `teardownCurrentSession()`, add the call — right after the `if (document.pointerLockElement) document.exitPointerLock();` line reads well:

```js
    if (document.pointerLockElement) document.exitPointerLock();
    resetInput();
    overlay.dispose();
```

- [ ] **Step 14: Guard against a stale session's abandoned `connect()` writing into the next session's UI (`src/main.js`)**

`room.connect()` is deliberately not awaited, so leaving to the lobby mid-connect doesn't cancel it — it just runs until its own internal timeout (up to ~12s across the `_claimAnchor`/`_joinAsClient` chain) before the new `_disposed` guards (Steps 10/12) make it bail out with `Error("solo")`. That rejection still reaches the *old* session's `.catch`, which calls the *old* session's `showNetNote` closure against the shared `#net-note` element — which by then may be showing (or about to show) the *new* session's own note. A session generation counter makes any such stale callback a no-op.

Add a module-scope counter near the `currentSession` declaration:

```js
let sessionGen = 0;
```

At the top of `enterGame(room)`, right after `const cleanups = [];`, capture this call's generation:

```js
    const cleanups = [];
    const mySessionGen = ++sessionGen;
```

Change the `showNetNote` definition:

```js
    const netNote = document.getElementById("net-note");
    const showNetNote = (text) => {
        if (!netNote) return;
        netNote.textContent = text;
        netNote.classList.add("show");
        setTimeout(() => netNote.classList.remove("show"), 4000);
    };
```

to:

```js
    const netNote = document.getElementById("net-note");
    const showNetNote = (text) => {
        if (mySessionGen !== sessionGen) return; // a later enterGame() has already superseded this one
        if (!netNote) return;
        netNote.textContent = text;
        netNote.classList.add("show");
        setTimeout(() => {
            if (mySessionGen !== sessionGen) return;
            netNote.classList.remove("show");
        }, 4000);
    };
```

- [ ] **Step 15: Add the pre-game "multiplayer unavailable" state the spec requires (`src/ui/lobby.js`)**

The design spec's Error handling section requires a pre-game "multiplayer unavailable — you can still play solo" state, detected the same way the in-game note already does (`!window.RTCPeerConnection`). No task in this plan was ever assigned this — Task 4 built the lobby before Task 5's `RTCPeerConnection` check existed, and Task 5's reviewer only looked at `main.js`. Without it, a browser without WebRTC lets a player click Create/Join, wait out the full timeout, and see a generic "try again" with no indication the whole feature is unavailable.

In the `Lobby` constructor, after the existing listener wiring (after the `startBtn` click handler, still inside the constructor body), add:

```js
        /** Detected once; `!window.RTCPeerConnection` can't change over the page's lifetime. */
        this._multiplayerAvailable = !!window.RTCPeerConnection;
```

Change `_reset()`:

```js
    _reset() {
        this._busy = false;
        this._pendingRoom?.dispose();
        this._pendingRoom = null;
        this._setStatus("");
        this.actions.classList.remove("lobby-hidden");
        this.codeDisplay.classList.remove("show");
        this._setButtonsEnabled(true);
        this.codeInput.value = "";
    }
```

to:

```js
    _reset() {
        this._busy = false;
        this._pendingRoom?.dispose();
        this._pendingRoom = null;
        this.actions.classList.remove("lobby-hidden");
        this.codeDisplay.classList.remove("show");
        this.codeInput.value = "";
        if (this._multiplayerAvailable) {
            this._setStatus("");
            this._setButtonsEnabled(true);
        } else {
            // Public play still works (it degrades to solo the same way it
            // already does mid-game) — only the two paths that require a
            // real connection are disabled.
            this.publicBtn.disabled = false;
            this.createBtn.disabled = true;
            this.joinBtn.disabled = true;
            this.codeInput.disabled = true;
            this._setStatus("multiplayer unavailable — play public to continue solo");
        }
    }
```

And add a defensive early-return to both async handlers, in case anything ever re-enables the buttons without going through `_reset()`:

```js
    async _createPrivate() {
        if (this._busy) return;
```

becomes:

```js
    async _createPrivate() {
        if (this._busy || !this._multiplayerAvailable) return;
```

and identically for `_joinPrivate()`:

```js
    async _joinPrivate() {
        if (this._busy) return;
```

becomes:

```js
    async _joinPrivate() {
        if (this._busy || !this._multiplayerAvailable) return;
```

- [ ] **Step 16: Apply `showTerrain`/`showWake` eagerly at subscribe time (`src/main.js`)**

`resolutionScale` (`applyScale()`) and `showCharacter` (applied inside `Character`'s own constructor) are already applied immediately when `enterGame` subscribes to them — `showTerrain` and `showWake` were not, so toggling either off, leaving to the lobby, and re-entering shows them on again in the new session while the new overlay's checkbox still reads "off" (and the first click just re-sets the same value, which `settings.js`'s `set()` silently no-ops on, so the user has to click twice to resync).

Change:

```js
    await terrain.build();
    cleanups.push(onChange("showTerrain", (v) => (terrain.mesh.isVisible = v)));
```

to:

```js
    await terrain.build();
    terrain.mesh.isVisible = S.showTerrain;
    cleanups.push(onChange("showTerrain", (v) => (terrain.mesh.isVisible = v)));
```

Change:

```js
    const wake = new SurfWake(scene, sky, shadows, character, spray, terrain);
    cleanups.push(onChange("showWake", (v) => wake.setEnabled(v)));
```

to:

```js
    const wake = new SurfWake(scene, sky, shadows, character, spray, terrain);
    wake.setEnabled(S.showWake);
    cleanups.push(onChange("showWake", (v) => wake.setEnabled(v)));
```

- [ ] **Step 17: Two cheap fixes — stop the boot screen's grain layer animating forever, and dispose an abandoned room on early failure (`index.html`, `src/core/loading.js`, `src/main.js`)**

`done()` no longer detaches `#boot` from the DOM (Step 9a), so its animated grain overlay (`#boot::after`, a full-viewport `mix-blend-mode: screen` layer with a 24s drift animation) keeps compositing for the entire session even though `.gone` sets `opacity: 0`. In a demo built around precise frame-time measurement, an invisible-but-still-animating compositor layer is the wrong default.

In `index.html`, right after the existing `#boot.gone { opacity: 0; pointer-events: none; }` rule, add:

```css
    #boot.gone::after { animation: none; }
```

Separately, in `src/core/loading.js`, fix `hide()`'s docstring — it currently claims "no fade," but `#boot` carries a 900ms opacity transition (`index.html`'s `#boot` rule), so it visually cross-fades even though `pointer-events: none` (part of the same `.gone` class) applies instantly, which is what actually makes the lobby clickable right away. Change:

```js
/** Hide the boot screen immediately, no fade — used once, before the lobby is first shown. */
export function hide() {
    root?.classList.add("gone");
}
```

to:

```js
/**
 * Hide the boot screen — used once, before the lobby is first shown. The
 * element still visually cross-fades (`#boot`'s own 900ms opacity
 * transition), but `.gone` also sets `pointer-events: none` immediately, so
 * the lobby underneath is clickable from the very first frame regardless.
 */
export function hide() {
    root?.classList.add("gone");
}
```

Finally, `enterGame`'s two early-failure paths never dispose the `room` they were handed — for a freshly created private room, that leaves its anchor id claimed on the public PeerJS broker, reachable by real strangers, for as long as the tab stays open on a now-dead page. Change:

```js
    try {
        await engine.initAsync();
    } catch (err) {
        console.error(err);
        loading.fail("WebGPU device initialisation failed.");
        return;
    }
```

to:

```js
    try {
        await engine.initAsync();
    } catch (err) {
        console.error(err);
        loading.fail("WebGPU device initialisation failed.");
        room.dispose();
        return;
    }
```

And change:

```js
const lobby = new Lobby({
    onEnter: (room) => {
        enterGame(room).catch((err) => {
            console.error(err);
            loading.fail("Startup failed — see console.");
        });
    },
});
```

to:

```js
const lobby = new Lobby({
    onEnter: (room) => {
        enterGame(room).catch((err) => {
            console.error(err);
            loading.fail("Startup failed — see console.");
            room.dispose();
        });
    },
});
```

(This outer `.catch` covers any throw from anywhere later in `enterGame` — the `initAsync` catch needs its own explicit `room.dispose()` because it `return`s rather than throwing, so the outer `.catch` never sees that particular failure.)

- [ ] **Step 18: Verify and commit**

Run: `npm run build`, `npx vitest run` (still 49/49 — none of Steps 13-17 touch anything under test). Re-trace: confirm `resetInput()` genuinely zeroes every field `spells.update()`/`character.update()` read off `input`; confirm `mySessionGen` is captured before any `await` in `enterGame` (so it reflects *this* call, not a value some other concurrent call already bumped); confirm `Lobby`'s `_multiplayerAvailable` is read-only after construction (never reassigned) so the disabled state can't accidentally flip mid-session; confirm both new `room.dispose()` calls are reachable exactly on the failure paths described, not on the success path.

```bash
git add src/core/input.js src/main.js src/ui/lobby.js src/core/loading.js index.html
git commit -m "Fix stray input bleed, stale net-note, missing offline lobby state, and settings desync on room re-entry"
```

### Fix round 4: `resetInput()` was called at the wrong end of the lifecycle

The re-review of round 3 found that Step 13's fix, though implemented exactly as written, doesn't close the failure mode it describes: `resetInput()` runs at *leave* time (inside `teardownCurrentSession`), but the stray keypress that causes the bug happens *after* that — while the lobby is showing, e.g. while typing a room code (codes use `2`-`9`, all live spell-cast digits). Nothing clears `spellPressed` between that keypress and the next session's first frame, since `endFrame()` only runs inside a live render loop and `initInput`'s second-call-onward early return (Task 2) clears nothing.

The teardown call still has independent value — it nulls `onToggleOverlay` so F1 in the lobby can't reach a disposed `Overlay` — so it stays. The missing half is a second call, at the *start* of `enterGame`, flushing out anything the player did while the lobby had focus.

- [ ] **Step 19: Also reset input at the start of `enterGame`, before `initInput` re-arms the overlay hook**

In `src/main.js`, add a `resetInput()` call near the top of `enterGame`, right after capturing `mySessionGen` and before `loading.reset()`:

```js
    const cleanups = [];
    const mySessionGen = ++sessionGen;
    resetInput();

    loading.reset();
```

**Placement matters and is easy to get backwards:** this call must land *before* `initInput(canvas, { onToggleOverlay: () => overlay.toggle() })` (further down the same function, where it already exists from Task 5's original Step 6) — `resetInput()` nulls `onToggleOverlay`, and if it ran after `initInput` had already set it for this session, it would immediately break F1 for the session that's just starting. Since `resetInput()` is being added near the very top of the function and `initInput(...)` stays where it already is (after the scene/character/spell systems are built), this ordering falls out naturally — just don't move either call.

Run: `npm run build`, `npx vitest run` (still 49/49). Re-trace: confirm the new call sits before `initInput(...)`'s call site later in the same function, and manually walk the repro — leave a room, "press" `Digit3` conceptually (i.e. confirm `input.spellPressed` would be 3 at that point), enter a new room, and confirm `resetInput()` on this path zeroes it before `spells.update()` ever runs on the new session's first frame.

```bash
git add src/main.js
git commit -m "Also reset input at enterGame start -- the stray keypress happens while the lobby is showing, after teardown's own reset already ran"
```

---

## Self-Review Notes

- **Spec coverage:** lobby screen with three actions (Tasks 3, 4), public play unchanged (Task 5 Step 4-5), private rooms via short codes (Task 1), distinct not-found/full/create-failed/unreachable errors surfaced pre-entry (Tasks 1, 4), leave-to-lobby without reload (Tasks 3, 5) — all covered. Non-goals (room browser, URL links, passwords) confirmed absent from every task.
- **Placeholder scan:** an earlier draft of Task 5 Step 5 left a stray thinking-out-loud fragment (a `Promise.resolve(...)` line that did nothing) with a note in Step 6 telling the implementer to delete it later — a confusing "write it wrong, fix it two steps later" pattern. Removed during self-review; Step 5's code block is now the direct, complete logic with nothing to delete afterward. No other placeholders found.
- **Type consistency:** `PeerRoom.createPrivateRoom()`/`joinPrivateRoom()` error `.message` values (`"not-found"`, `"full"`, `"unreachable"`, `"create-failed"`) are consumed identically in `Lobby`'s `PRIVATE_ERROR_MESSAGES` map and its two `catch` blocks — verified consistent. `Lobby`'s `onEnter(room)` contract matches `main.js`'s `enterGame(room)` signature exactly.
- **Cross-cutting risk:** Task 5 is the only task with a real, unverifiable-in-this-environment technical risk (WebGPU engine disposal/recreation) — flagged prominently in its own verification step rather than buried in a Minor note, since it's the one thing that could make the whole feature not work despite every other piece being individually correct.
- **Scope:** deliberately avoids `src/ui/overlay.js` (parallel-session conflict, live at planning time) by using a standalone leave button instead of adding a menu item to the existing settings overlay — a scope-narrowing choice made during planning, not an oversight; noted in Global Constraints. That parallel session's work merged before Task 5 executed, so the conflict no longer applies — but the design choice (standalone leave button, no menu item added to the settings overlay) stands on its own merits and wasn't revisited. Task 5's fix round did add one narrow, mechanical method to `overlay.js` (a `dispose()` — see Step 9c) once the file was no longer under active parallel modification; this is a cleanup addition, not new UI surface, and doesn't reopen the original scope decision.
- **Task 5 fix round (2026-07-29):** the task reviewer, tracing every module `enterGame` touches rather than just `main.js`'s own diff, found four real gaps the brief's Steps 1-8 didn't cover — all four traceable to the same root cause: nothing in the original plan's reasoning ever exercised the *default* page-load path (show the lobby, wait for a click), since the `?peers=N` dev-flag path the brief's own examples lean on skips the lobby entirely via `playPublic()`. Fixed directly in the plan (Task 5 Steps 9-11) and then applied:
  1. **(Critical)** `#boot` (z-index 100, fully opaque) was never hidden before `#lobby` (z-index 90) was shown on the default path — the app appeared permanently stuck on "initialising" with an invisible, unclickable lobby underneath. Fixed with new `loading.hide()`/`loading.reset()` functions, called at the right points in `main.js`.
  2. **(Important)** `loading.done()` physically removed `#boot` from the DOM after its first use, so even after fixing #1, no *second* `enterGame()` call could show a loading sequence at all. Folded into the same `loading.js` fix — `done()` now only hides via class, never detaches.
  3. **(Important)** `Overlay` (the F1 settings panel) had no `dispose()` — every room switch left the previous session's full settings-panel DOM subtree (and, transitively, its disposed scene's object graph) in the document forever. Fixed by adding `Overlay.dispose()` and wiring it into `teardownCurrentSession()`.
  4. **(Important)** Leaving to the lobby while a `room.connect()` attempt was still in flight (non-awaited, can take up to ~30s) could let that attempt succeed *after* `room.dispose()` already ran, producing a live anchor or mesh member nobody would ever destroy — a "ghost" other real players' browsers could connect to. Fixed with a `_disposed` flag in `PeerRoom`, checked at every point between an await and the next `this.peer` assignment.
- **Fix round 2 (2026-07-29):** re-reviewing round 1's `_disposed` fix, the re-reviewer found a fifth instance of the same ghost-anchor shape in `_maybeBecomeAnchor` (pre-existing anchor-failover logic, untouched by round 1) — and a more dangerous one, since `dispose()`'s own connection-close loop can trigger it *synchronously*, inside `dispose()` itself, before it returns. Judged worth fixing immediately rather than deferring to the ledger: it directly undermines the exact property round 1 was built to guarantee, in the exact "leave to lobby" scenario this task exists to support, and the fix is one line plus one matching guard inside an existing callback — see Step 12.
- **Final whole-branch review, fix round 3 (2026-07-29):** with all five tasks and two Task-5 fix rounds individually clean, the final review read `enterGame`, `Lobby`, and `input.js` together as one system for the first time and found four Important, genuinely cross-task issues — each one invisible from any single task's own diff — plus two cheap items worth bundling in. All six fixed directly in the plan (Steps 13-17) and then applied:
  1. **(Important)** `initInput`'s listeners are permanent (Task 2) and nothing ever cleared latched key/spell state on leave — a digit pressed while the lobby was showing (including while typing a room code) would cast a spell, unprompted, on the very first frame of the next room. Fixed with a new `resetInput()`, called from `teardownCurrentSession()`.
  2. **(Important)** An abandoned, non-awaited `room.connect()` from a session the player already left could still resolve/reject up to ~12s later, writing a stale note into the *next* session's shared `#net-note` element — up to a 12-second window, not the "narrow, self-correcting" races the Task 5 ledger entries described (those were real, but this was a third, worse one they missed). Fixed with a session-generation counter.
  3. **(Important)** The design spec's required pre-game "multiplayer unavailable — you can still play solo" state was never assigned to any task — Task 4 built the lobby before Task 5's `RTCPeerConnection` detection existed, and Task 5's reviewer only looked at `main.js`. A plan gap, not an implementation gap. Fixed by detecting it in `Lobby`'s own constructor and disabling Create/Join (not Play Public, which already degrades to solo).
  4. **(Important)** `showTerrain`/`showWake` were the only two `onChange`-subscribed settings never applied at subscribe time (unlike `resolutionScale`/`showCharacter`) — toggling either off, leaving, and re-entering silently desynced the new session's checkbox from the actual (reverted) visibility state. Fixed by applying both eagerly, matching the existing pattern.
  5. **(Minor, bundled in)** The boot screen's animated grain layer kept compositing forever once `done()` stopped detaching `#boot` (round 1) — a live, invisible, full-viewport blend-mode layer is the wrong default for a frame-time-sensitive demo. One CSS line stops the animation once `.gone`.
  6. **(Minor, bundled in)** Neither of `enterGame`'s two early-failure paths disposed the `room` they were handed — for a freshly created private room, that left its anchor id claimed on the public broker, reachable by strangers, for as long as a now-dead tab stayed open. Both paths now dispose it.
  - **Explicitly not escalated, after forming an independent view (not just accepting the ledger's deferral):** the reviewer specifically re-examined "`joinPrivateRoom`'s user-typed code is unvalidated before use as a connection target" (deferred since Task 1) and concluded it's genuinely fine, not merely tolerated — the `snowflow-priv-` prefix is unconditionally applied so there's no namespace escape, and every downstream consumer already validates untrusted shapes (the anchor's `members` array, all `onEvent`/`onState` payloads). Left as-is.
  - **Still deferred, unchanged:** the WebGPU engine dispose/recreate-on-second-entry risk remains the single largest unvalidated surface in this whole plan — explicitly named by the final reviewer as "the single most likely thing to actually be broken" the first time a real person tries a second room entry in a real browser. No implementer or reviewer in this plan has ever run any of this code in a browser.
- **Fix round 4 (2026-07-29):** re-reviewing round 3, the re-reviewer found finding #1's fix (`resetInput()`) was implemented exactly as specified but specified at the wrong point in the lifecycle — it ran at *leave* time, but the failure mode it describes (a stray digit keypress, e.g. while typing a room code) happens *after* leaving, while the lobby is showing. A controller-authored planning mistake, not an implementer error: the fix needed a second call site (at the *start* of `enterGame`, before `initInput` re-arms `onToggleOverlay`), not a relocation of the first. See Step 19.
