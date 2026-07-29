# Combat Mechanics — Design

## Goal

Turn the five existing spells from pure cosmetic VFX into weapons players can
use against each other in the shared multiplayer world — the second of three
planned pieces toward a racing/battle-royale hybrid (lobby/private rooms is
done; the racing structure — track, checkpoints, laps, win condition — is a
separate, later design effort that will build on this).

## Scope

- Every spell hit does damage and a spell-specific effect (knockback, freeze,
  or damage-over-time) to any other player it connects with.
- Health depletes per hit; reaching zero knocks the player out (brief
  can't-move/can't-cast state), then they respawn at full health.
- Self-hits are excluded — a spell never affects its own caster.
- Land themes only (snow, sand). The water map's swim/dive physics are
  explicitly out of scope for this pass — spells stay purely cosmetic there,
  unchanged.
- A small always-visible health HUD for the local player, plus a brief
  on-screen "knocked out" message.
- Non-goals: a race/match/round structure or win condition (the next
  sub-project), a spectate camera mode, remote players' health being shown to
  anyone but themselves, teams/friendly-fire toggles, persistent stats.

## Architecture

### `src/combat/` — a new module

**`health.js`** owns the local player's combat state: current HP, whether
they're currently knocked out (and for how much longer), and the tunable
per-spell damage/knockback constants (surfaced as settings sliders, matching
this project's existing convention of exposing every gameplay parameter as a
live-tunable value rather than a hardcoded constant). This is local-only
state — there is no server, and only a player's own client is ever allowed to
move or modify their own character, so HP for *other* players is never
tracked or rendered; only "was I just hit, and by how much" matters locally.

**`hitDetection.js`** runs once per frame, only for the local player's own
active spells (never for the replayed copies `RemotePlayer` instances drive
for visuals — those must stay pure VFX, since a receiving peer's own replica
of a caster's spell must not *also* independently decide it hit someone).
For each of the five spells' currently-active effect zones — Sweep's
evolving crescent spine, Bloom's crater center, Ribbon's live tip,
Crystallize's plant point, Vortex's column around its caster — it checks
proximity against every entry in `RemotePlayerManager.players`' current
(interpolated) position. A hit is a radius check against data these spells
already compute every frame for their own VFX; no new geometry or collision
system is introduced.

### Networking: one new message type, same trust model as everything else

The multiplayer layer's existing posture (established by brush and spell
relay) is: whichever peer's client detects something happening broadcasts it,
and every other peer trusts the broadcast. Combat follows the identical
pattern rather than inventing a new one:

- The **caster's** client detects a hit locally (via `hitDetection.js`) and
  broadcasts a new `MSG.HIT` event — target peer id, spell key, damage,
  and the spell-specific effect (a knockback vector, or a freeze flag) —
  over the same reliable channel `MSG.SPELL` already uses.
- Every peer's `NetSync` receives it through the same `onEvent` dispatch
  pattern already used for `MSG.BRUSH`/`MSG.SPELL`.
- **Only the receiving peer whose own id matches the target applies it** —
  to their own `CharacterController`, the same way every other piece of
  local-authoritative movement in this codebase already works. Every other
  peer simply ignores an `MSG.HIT` that isn't addressed to them.
- If the target is already knocked out when the message arrives, they ignore
  it (no new sync field needed for "am I invulnerable right now" — this is
  purely a local check on the receiving end, the same idempotency style
  `PeerRoom`'s own connection-lifecycle code already leans on elsewhere).

A knocked-out player simply stops sending normal motion (they can't move),
which is exactly what a remote player watching them already renders via the
existing motion-sync path — no new visual-sync mechanism is needed for other
players to see someone go down.

## Elimination & respawn

Health starts at a tunable default (100 to start). Reaching zero:
- Knocks the player out for a few seconds (movement and casting disabled).
- Restores health to full and repositions them near the world origin with a
  small random offset — enough that several players respawning in the same
  stretch don't literally stack on top of each other — once the knockout
  timer elapses.

No formal "match" exists yet (that's the racing sub-project), so this is
designed to work fine in the current always-on free-roam world: getting
knocked out and respawning is just something that happens during play, not
tied to any round boundary.

## Error handling / trust

This inherits the same low-stakes trust posture the whole multiplayer layer
already accepts (documented in the original multiplayer design spec): a
misbehaving client could broadcast a fake `MSG.HIT`, the same way it could
already broadcast a fake brush or spell event. Values in the payload are
clamped the same way every other inbound network value already is
(`protocol.js`'s existing `clamp*` pattern), so a hostile payload can't
apply absurd damage or a wild knockback vector — it can only lie about
*whether* a hit happened, not push the game into an invalid state.

## Testing

No live browser is available to anyone working on this (same limitation as
the rest of this project's networking/rendering code) — verification stays
manual: two-tab testing to confirm a hit registers on the target's client
only, knockback/freeze/damage-over-time each look and feel distinct, health
HUD updates correctly, and knockout → respawn works. Any pure-logic pieces
(damage clamping, the respawn-offset calculation) get real unit tests,
matching this project's existing convention of testing what's actually
testable and verifying the rest by hand.
