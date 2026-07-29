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
        this.onEnter(room);
    }
}
