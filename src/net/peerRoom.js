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

        this._disposed = false;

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
            if (this._disposed) throw new Error("solo");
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

        if (this._disposed) {
            peer.destroy();
            return "unreachable";
        }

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

    /** Join an existing room by connecting to its anchor and requesting the member list. */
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
        if (this._disposed) { peer.destroy(); return "no-broker"; }
        if (!opened) { peer.destroy(); return "no-broker"; }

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

        if (this._disposed) return "unreachable";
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
            // the earlier bug here: it left two `data` listeners on the same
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
                // directly (see `_connectToPeer`), and `msg` is its first
                // real event. `_connectToPeer` fires `onPeerJoined` on the
                // *initiating* side; this is the receiving side, and without
                // firing it here too, any room with 3+ members would leave
                // non-anchor members silently blind to new joiners who
                // connect to them but aren't the anchor or the initiator —
                // the anchor and the joiner itself would both know, but a
                // third member would never spawn that joiner's avatar. A
                // 2-person room never exercises this path (the only "join"
                // in a 2-person room is the anchor <-> joiner pair, both of
                // which already fire onPeerJoined elsewhere), which is why
                // this needs a 3-tab test, not a 2-tab one, to catch.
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
        this._disposed = true;
        for (const { events, state } of this._conns.values()) {
            events && events.close();
            state && state.close();
        }
        this._conns.clear();
        if (this.peer) this.peer.destroy();
    }
}
