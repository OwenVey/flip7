# Preserve active Rooms across deployments

Every `StoredRoom` carries an integer `format` version, and WebSocket upgrades carry a `protocol` version query parameter so deployments never silently delete active Rooms or drop players' rejoin tokens. Format changes move forward with one `N-1 -> N` migration (falling back to the lobby with players, scores, tokens, Host, and Room settings intact when a mid-round migration is infeasible), while records written in an unsupported format are preserved untouched rather than deleted.

## Considered Options

- **Two-step expand/contract releases**: always rollback-safe, but doubles the release count and forces schemas to accept partial/unknown shapes, conflicting with strict schema validation.
- **Drain Rooms before breaking changes**: Durable Objects cannot be enumerated, so waiting for active Rooms to drain is hard to observe and still loses stragglers.

## Consequences

- **Unsupported records**: when `load()` encounters an integer `format` this release does not support, it leaves the `"room"` record untouched, records `unsupportedSince` on the first failed read, sets the alarm to `unsupportedSince + IDLE_EXPIRY_MS`, reports `exists() === true` (blocking `create` collisions), and closes connecting sockets with `4003` (`ROOM_UPDATING`) so clients keep their token and retry. Once `IDLE_EXPIRY_MS` passes with the record still unsupported, the alarm deletes it; time spent unsupported counts toward idle expiry (`lastActiveAt` is not bumped on recovery). Corrupt records (missing/non-integer `format`, or the current format failing validation) are still deleted.
- **First rollout**: deploy format 1 and protocol 1 before opening the site to live Rooms. Refresh any open pre-launch tabs after deploying. Those tabs predate the `4004` reload handler and can keep retrying with the old client until refreshed.
- **Rollback**: format 1 is the oldest supported rollback target once live Rooms exist. Earlier Workers can save a record without `format`, which a versioned Worker deletes as corrupt. Within that boundary, releases sharing a format can roll back freely. Rolling back a format bump pauses Rooms saved in the newer format until a roll-forward. Use a two-step release for a high-risk change that needs those Rooms to stay playable under rollback.
- **Protocol mismatch**: Room availability (`4003`) is checked before protocol version. A readable Room closes mismatched sockets with `4004` (`RELOAD_REQUIRED`) before admission or, for sockets restored after hibernation, before reconciling Seats. A version-aware browser keeps its token and stops reconnecting. It reloads automatically once per protocol version, recorded in session storage, so a tab served stale assets can't loop. If this version already reloaded or storage is unavailable, it waits until the player chooses Reload.
