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
import { CHARACTER_VARIANTS } from "../character/variants.js";
import { CHAR_PALETTES } from "../character/palette.js";
import { SAGE_CLASSES } from "../character/classes.js";

const PRIVATE_ERROR_MESSAGES = {
    "not-found": "room not found — check the code",
    full: "that room is full (8/8)",
    unreachable: "multiplayer unreachable — try again",
};

/** Clamp a persisted index into range, defaulting to 0 for anything bogus. */
function loadIndex(key, length) {
    try {
        const v = parseInt(localStorage.getItem(key), 10);
        return Number.isInteger(v) && v >= 0 && v < length ? v : 0;
    } catch {
        return 0;
    }
}

function saveIndex(key, value) {
    try {
        localStorage.setItem(key, String(value));
    } catch {
        // Private-browsing / storage-disabled: the pick just doesn't survive a reload.
    }
}

/**
 * A UI-only preview colour per palette — approximates the in-game hue
 * rotation (see `character/palette.js`) around the robe's base hue so the
 * swatch reads as "this palette", without pulling the actual (deliberately
 * very dark, physically-linear) albedo values into a swatch nobody could see.
 */
const PALETTE_BASE_HUE = 230; // the default Indigo robe's approximate on-screen hue
function previewColor(angleDeg) {
    const hue = (PALETTE_BASE_HUE + angleDeg) % 360;
    return `hsl(${hue}, 55%, 45%)`;
}

export class Lobby {
    /** @param {{ onEnter: (room: PeerRoom, profile: {variant: number, paletteIndex: number, sageClass: number}) => void }} opts */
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

        // ------------------------------------------------------- look picker
        // Lives on the same screen as the entry buttons, never a separate
        // gated step — so it can't block `playPublic()`'s immediate-enter
        // behaviour or the `?peers=N` dev flag's auto-click.
        this._variant = loadIndex("snowflow.charVariant", CHARACTER_VARIANTS.length);
        this._paletteIndex = loadIndex("snowflow.charPalette", CHAR_PALETTES.length);
        this._sageClass = loadIndex("snowflow.sageClass", SAGE_CLASSES.length);

        this._variantBtns = Array.from(document.querySelectorAll(".lobby-variant-btn[data-variant]"));
        for (const btn of this._variantBtns) {
            btn.addEventListener("click", () => {
                this._variant = parseInt(btn.dataset.variant, 10);
                saveIndex("snowflow.charVariant", this._variant);
                this._renderLookPicker();
            });
        }

        // Which surface themes this character can surf on — see
        // `character/classes.js`. Cosmetic-adjacent (same picker screen as
        // the look), but it is the one choice here that changes gameplay.
        this._sageBtns = Array.from(document.querySelectorAll(".lobby-variant-btn[data-sage]"));
        for (const btn of this._sageBtns) {
            btn.addEventListener("click", () => {
                this._sageClass = parseInt(btn.dataset.sage, 10);
                saveIndex("snowflow.sageClass", this._sageClass);
                this._renderLookPicker();
            });
        }

        this._paletteRow = document.getElementById("lobby-palette-row");
        this._paletteBtns = CHAR_PALETTES.map((p, i) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "lobby-swatch-btn";
            btn.title = p.name;
            btn.style.setProperty("--swatch-color", previewColor(p.angle));
            btn.addEventListener("click", () => {
                this._paletteIndex = i;
                saveIndex("snowflow.charPalette", i);
                this._renderLookPicker();
            });
            this._paletteRow.appendChild(btn);
            return btn;
        });
        this._renderLookPicker();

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

        /** Detected once; `!window.RTCPeerConnection` can't change over the page's lifetime. */
        this._multiplayerAvailable = !!window.RTCPeerConnection;
    }

    show() {
        this._reset();
        this.root.classList.add("show");
    }

    hide() {
        this.root.classList.remove("show");
    }

    _renderLookPicker() {
        for (const btn of this._variantBtns) {
            btn.classList.toggle("active", parseInt(btn.dataset.variant, 10) === this._variant);
        }
        for (let i = 0; i < this._paletteBtns.length; i++) {
            this._paletteBtns[i].classList.toggle("active", i === this._paletteIndex);
        }
        for (const btn of this._sageBtns) {
            btn.classList.toggle("active", parseInt(btn.dataset.sage, 10) === this._sageClass);
        }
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
        if (this._busy || !this._multiplayerAvailable) return;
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
        if (this._busy || !this._multiplayerAvailable) return;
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
        this.onEnter(room, {
            variant: this._variant, paletteIndex: this._paletteIndex, sageClass: this._sageClass,
        });
    }
}
