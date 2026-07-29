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

        this._conns.set(anchorId, { events: anchorEvents, state: null });
        this._attachEvents(anchorId, anchorEvents);
        this._openStateChannel(anchorId);
        if (this.onPeerJoined) this.onPeerJoined(anchorId);

        // Connect to every other member the anchor told us about.
        for (const memberId of helloResult.members) {
            if (memberId === peer.id || memberId === anchorId) continue;
            this._connectToPeer(memberId);
        }
        return "joined";
    }

    /** Anchor-side: react to incoming connections (both roles use this). */
    _wireIncoming() {
        this.peer.on("connection", (conn) => {
            if (conn.label === "state") {
                const existing = this._conns.get(conn.peer) || { events: null, state: null };
                existing.state = conn;
                this._conns.set(conn.peer, existing);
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
                if (this.isAnchor && msg && msg.type === "hello") {
                    if (this._conns.size >= this.maxPeers) {
                        conn.send({ type: "full" });
                        return;
                    }
                    const members = Array.from(this._conns.keys());
                    conn.send({ type: "welcome", members });
                    this._conns.set(conn.peer, { events: conn, state: null });
                    this._attachEvents(conn.peer, conn);
                    this._openStateChannel(conn.peer);
                    if (this.onPeerJoined) this.onPeerJoined(conn.peer);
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
                const isNewPeer = !this._conns.has(conn.peer);
                if (isNewPeer) this._conns.set(conn.peer, { events: conn, state: null });
                this._attachEvents(conn.peer, conn);
                if (isNewPeer && this.onPeerJoined) this.onPeerJoined(conn.peer);
                if (this.onEvent) this.onEvent(conn.peer, msg.type, msg.payload);
            });
        });
    }

    /** Open a direct connection to a fellow member discovered via the anchor's member list. */
    _connectToPeer(peerId) {
        const events = this.peer.connect(peerId, { reliable: true, label: "events" });
        events.once("open", () => {
            this._conns.set(peerId, { events, state: this._conns.get(peerId)?.state || null });
            this._attachEvents(peerId, events);
            this._openStateChannel(peerId);
            if (this.onPeerJoined) this.onPeerJoined(peerId);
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
        const entry = this._conns.get(peerId) || { events: null, state: null };
        entry.state = state;
        this._conns.set(peerId, entry);
    }

    _attachEvents(peerId, conn) {
        conn.on("data", (msg) => {
            if (msg && msg.type === "hello") return; // handled in _wireIncoming for the anchor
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
