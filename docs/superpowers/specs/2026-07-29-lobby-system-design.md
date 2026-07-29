# Lobby System & Private Rooms — Design

## Goal

Gate entry to Snowflow's multiplayer behind a lobby screen, so a player can
choose to play in the existing public room pool, create a private room for
friends, or join one via a short code — instead of always auto-joining the
public pool on load. This is the first of three planned pieces toward turning
Snowflow into a racing/battle-royale hybrid; combat mechanics and the racing
structure are separate, later design efforts and out of scope here.

## Scope

- A pre-game lobby screen with three actions: **Play Public**, **Create
  Private Room**, **Join Room** (code entry).
- Public play behavior is unchanged from the existing design (auto-assigned
  to the first public room with space, overflow to the next slot) — it just
  now starts from a menu click instead of automatically on page load.
- Private rooms, identified by a short human-typeable code (e.g. `BLIZ42`),
  created by one player and joined by others who type the code in.
- A way to leave a room and return to the lobby without reloading the page.
- Non-goals: a public-room browser (player counts, room picker), URL-based
  room links (`?room=CODE`), spectating, room passwords beyond the code
  itself, persistence of rooms across a page reload.

## Architecture

### Lobby screen and re-entrant boot

Today, `src/main.js`'s `boot()` runs once on page load: it creates the
WebGPU engine, builds the scene, and (as of the multiplayer work) attempts
`room.connect()` for the public pool. This becomes re-entrant: the lobby
screen is shown first, and picking an action calls `enterGame(strategy)`,
where `strategy` is one of `{mode: 'public'}`, `{mode: 'create-private'}`, or
`{mode: 'join-private', code}`. Leaving a room tears the current session
down (stop the render loop, `room.dispose()`, dispose the Babylon
engine/scene, clear the canvas) and shows the lobby again — `enterGame` can
then be called again for a different room without a page reload.

The lobby screen itself follows the existing boot screen's visual language
(`index.html`'s `#boot` — dark radial gradient, thin wordmark, accent-lined
divider) rather than introducing a new visual style, so entry feels
continuous with the rest of the page.

### `PeerRoom` extensions for private rooms

The existing `connect()` method (used for public play) tries a sequence of
well-known slot IDs (`snowflow-room-0`, `-1`, …), racing to become anchor or
falling back to joining whichever slot is already claimed — appropriate when
nobody has decided in advance who's hosting. Private rooms don't have that
ambiguity: one player is explicitly creating, others are explicitly joining
a code they were given. Two new methods reflect that:

- **`createPrivateRoom()`** — generates a short code (uppercase alphanumeric,
  5–6 characters, excluding visually ambiguous characters like `0`/`O` and
  `1`/`I`/`L`), and attempts to claim `snowflow-priv-<CODE>` as anchor (the
  same underlying claim mechanism `connect()`'s slot search already uses).
  On the rare collision (another live room already holds that code), it
  regenerates and retries a small, bounded number of times before surfacing
  a "couldn't create a room, try again" error. Resolves with the code to
  show the host.
- **`joinPrivateRoom(code)`** — connects directly as a client to
  `snowflow-priv-<CODE>`, never attempting to claim it as anchor. Distinct
  outcomes: **room not found** (nothing is registered at that code — most
  likely a mistyped or expired code) versus **room full** (the anchor
  responds, but the room is at its 8-player cap) versus a generic
  unreachable/broker failure. Each gets a distinct, specific message on the
  lobby screen — conflating "doesn't exist" with "is full" would leave a
  player unsure whether to try a different code or just wait.

Public and private rooms share every other `PeerRoom` mechanic unchanged:
the 8-player cap, the reliable/unreliable channel split, anchor failover,
and all the connection-lifecycle fixes already in place.

## Error handling

All of the following are surfaced on the lobby screen itself (not the
existing small in-game transient note, which is for failures *after*
already being in a room):

- Room not found (private join): clear, distinct wording from "full."
- Room full (private or public): shows the cap (e.g. "8/8").
- Code collision on create: retried a bounded number of times, then a clear
  "try again" error rather than a silent hang.
- Broker unreachable / no `RTCPeerConnection`: same underlying detection the
  in-game note already uses, phrased for the pre-game context ("multiplayer
  unavailable — you can still play solo" with a way to proceed anyway).

## Testing

No browser is available in this environment (same limitation as the rest of
the networking code) — verification is manual, multi-tab, plus careful
tracing of the connection-outcome branches, consistent with how the rest of
this project's networking code has been built and reviewed. Manual test plan
to include: create a private room in one tab, join it by code from a second
and third tab, confirm a wrong/expired code shows "not found," confirm a
full private room shows "full," and confirm leaving a room and picking a
different lobby action works without a reload.
