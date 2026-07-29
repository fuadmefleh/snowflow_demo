# Multiplayer — Design

## Goal

Turn Snowflow from a solo tech demo into a shared-world experience: players see
each other's characters, spells, and snow deformation in the same field, with
no backend server to run or maintain.

## Scope

- One public default room, auto-joined on load, capped at 8 players.
- Full sync: remote player positions/animation, spell casts, and terrain
  deformation (footprints, wakes, spell craters) are all visible to everyone.
- Pure peer-to-peer (WebRTC data channels), using PeerJS and its free hosted
  signaling broker. No server process of ours to run, deploy, or pay for.
- Non-goals: voice/text chat, anti-cheat beyond basic input clamping,
  cross-room spectating, reconnect/session resume, accounts, persistence.

## Architecture

### Room bootstrap without a server

WebRTC still needs a signaling step to exchange connection info before two
peers can talk directly — PeerJS's public cloud broker provides that, so there
is no persistent process of ours in the loop, just a third-party hosted
service.

Room membership discovery (who else is in the room) has no server to ask, so
it's solved with a well-known-ID trick:

1. On load, a client tries to register itself with PeerJS under a fixed ID,
   `snowflow-room-0`.
2. If registration succeeds, that client is the room's bootstrap anchor. It
   does nothing special beyond accepting connections and answering "who's
   here" queries — it is not an authority over game state, just a rendezvous
   point.
3. If registration fails (ID already taken), the client knows someone is
   already anchoring room 0. It connects to `snowflow-room-0`, requests the
   current member list, and opens a direct WebRTC connection to every member
   — producing a full mesh.
4. If the anchor reports the room is full (8 members), the client tries
   `snowflow-room-1`, then `-2`, up to 5 attempts before giving up and
   falling back to solo play.
5. If the anchor disconnects, the remaining member with the lowest peer ID
   re-registers under the room's well-known ID, becoming the new anchor. This
   only matters for *accepting new joiners* — the existing mesh keeps working
   for everyone already connected, since it was never routed through the
   anchor.

### Module layout

New code lives under `src/net/`:

- `peerRoom.js` — PeerJS setup, room-slot bootstrap/failover, connection
  lifecycle (connect/disconnect events).
- `sync.js` — outbound serialization of local state, inbound dispatch of
  received messages to the right handler (motion update, brush event, spell
  trigger).
- `remotePlayers.js` — spawn/despawn of remote `Character`/`Figure` instances,
  interpolation buffer, palette assignment.

No existing single-player module needs to change its public behavior; `net/`
observes and feeds data into existing systems (`DeformationField.brush()`,
the spell modules, `Figure.update()`) through their existing APIs.

### Remote player representation

Each remote peer gets a full local `Character` + `Figure` instance, driven by
a "shadow controller" object shaped like `CharacterController`'s public
motion-state fields (`position`, `facing`, `surf`, `gaitPhase`, `footIndex`,
`footPos`, `footImpact`, `lean`, `carve`, `cast`, `castAimX/Y/Z`, etc.) but
populated from received network data instead of local `input`. Because
`Figure.update()` already treats its controller argument as a read-only data
source, this requires no changes to character rendering — only a new data
source.

Remote players are visually distinguished with a per-instance palette/tint
override, keyed off a hash of their peer ID (new: today the material palette
is a single hardcoded module constant; this becomes a constructor parameter
on `Character`).

Remote character cost is not free — materials, shadow casters, and fur draws
are per-instance. To bound draw calls, only the first 4 remote players
(by join order) are registered as shadow casters; beyond that, remote
characters still render and animate but don't cast shadows, matching the
existing cost-driven exclusion pattern already used for fur.

### Spell casting for remote players

Rather than instantiating a full `SpellSystem` (which is built around polling
local `input`) per remote peer, remote casts trigger the five spell modules
(sweep/ribbon/bloom/crystallize/vortex) directly via a thin per-peer wrapper
that supplies the trigger parameters from the network event instead of from
`aimPoint()`/`input`. `castAimX/Y/Z` arrive for free as part of the synced
motion state, so the casting arm pose on remote figures is already correct
without extra plumbing.

## Data flow / protocol

Each peer connection carries two logical data channels:

**Unreliable, unordered, ~15–20 Hz** — continuous motion state. Payload is
the controller's public motion-state struct (position, facing, surf,
surfActive, lean, carve, gaitPhase, stepping, footfall, footIndex, footPos,
footImpact, cast, castAimX/Y/Z, speed01, streak01). Packet loss is fine here;
the next packet supersedes it. Receivers keep a short buffer (last 2–3
snapshots) per peer and interpolate; if no packet arrives for ~150ms they
extrapolate from last known velocity, and if a peer goes silent for 5s their
avatar is despawned.

**Reliable, ordered, event-driven** — discrete stamps that must not be
dropped:
- `brush(x, z, radius, depth, berm, compression, ice, yaw, elongation, edge)`
  calls, forwarded verbatim whenever a local call fires (footsteps, surf
  wake, spell craters). `brush()` is confirmed as the *only* write path into
  `DeformationField` — nothing else touches the accumulation buffer — so
  relaying these calls (not the buffer itself) is sufficient for every peer's
  local terrain to converge to an equivalent-looking state. The buffer itself
  never crosses the wire.
- Spell trigger events: `{spellId, casterId, ...params}` for one-shot spells
  (Sweep, Bloom, Crystallise), and `{spellId, casterId, event: hold_start |
  hold_tick | release, aim}` for the two continuous spells (Ribbon, Vortex).
- Room lifecycle: `HELLO {peerId}` on connect (triggers palette assignment
  and remote avatar spawn), disconnect (triggers despawn).

Remote-sourced values passed into `brush()` or spell triggers are clamped to
the same bounds local input already respects, so a misbehaving peer can't
inject an oversized crater or an out-of-range spell.

### Late joiners and terrain state

A newly joined peer starts with a **blank local terrain**, not a snapshot of
existing deformation. Transferring the deformation buffer (a 2048² multi-channel
GPU texture, tens of MB) over a data channel isn't practical. Since
deformation already decays (~71% of trail depth survives a minute, per the
existing sim), a joiner missing terrain state from before they connected is
close to indistinguishable from one who was present but looking elsewhere —
this is a simplification, not a compromise unique to multiplayer.

## Error handling

- No `RTCPeerConnection` support, or the PeerJS broker is unreachable →
  fail silently into solo play, same posture as the existing `navigator.gpu`
  hard-gate.
- Room-slot search is capped at 5 attempts before giving up and falling back
  to solo, with a small non-blocking UI note.
- A peer disconnecting mid-session doesn't interrupt anyone else — the mesh
  is already fully connected peer-to-peer; only the anchor role needs
  failover (see Room bootstrap above).
- All remote-sourced values are clamped before touching shared systems
  (`brush()`, spell triggers) — see Data flow above.

## Known trade-offs worth being deliberate about

- **Auto-joining one public room means strangers can appear next to anyone
  loading the public demo link.** Acceptable for a tech demo, but a real
  UX/trust surface — not something to build silently.
- PeerJS's public broker is a third-party dependency outside this project's
  control (could be down, rate-limited, or deprecated). The failure mode is
  graceful (falls back to solo), so this is an availability risk, not a
  correctness one.
- Remote character rendering cost (materials, shadow casters, fur) scales
  with room size; the 8-player cap and 4-shadow-caster cap keep this bounded,
  but haven't been measured against the existing performance budget
  (3.22ms GPU frame headroom) — this should be profiled during
  implementation, not assumed safe.

## Testing

No existing automated test suite (this is a visual tech demo); verification
stays manual:
- Two browser tabs/windows joining the same default room locally, confirming
  avatars, spells, and deformation are visible cross-tab.
- Disconnect and anchor-handoff behavior (kill the anchor tab, confirm a new
  joiner can still get in).
- Optional: a `?peers=2` dev flag to spin up two local peer instances in one
  tab, for faster iteration without needing two windows.
