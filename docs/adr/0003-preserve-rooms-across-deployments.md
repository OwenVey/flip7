# Preserve active Rooms across deployments

Every `StoredRoom` carries an integer `format` version, and WebSocket upgrades carry a `protocol` version query parameter so deployments never silently delete active Rooms or drop players' rejoin tokens. Format changes move forward with one `N-1 -> N` migration (falling back to the lobby with players, scores, tokens, Host, and Room settings intact when a mid-round migration is infeasible), while records written in an unsupported format are preserved untouched rather than deleted.

## Considered Options

- **Two-step expand/contract releases**: always rollback-safe, but doubles the release count and forces schemas to accept partial/unknown shapes, conflicting with strict schema validation.
- **Drain Rooms before breaking changes**: Durable Objects cannot be enumerated, so waiting for active Rooms to drain is hard to observe and still loses stragglers.

## Consequences

- **Unsupported records**: when `load()` encounters an integer `format` this release does not support, it leaves the `"room"` record untouched, records `unsupportedSince` on the first failed read, sets the alarm to `unsupportedSince + IDLE_EXPIRY_MS`, reports `exists() === true` (blocking `create` collisions), and closes connecting sockets with `4003` (`ROOM_UPDATING`) so clients keep their token and retry. Once `IDLE_EXPIRY_MS` passes with the record still unsupported, the alarm deletes it; time spent unsupported counts toward idle expiry (`lastActiveAt` is not bumped on recovery). Corrupt records (missing/non-integer `format`, or the current format failing validation) are still deleted.
- **Rollback**: releases that do not bump `format` roll back freely. Rolling back a format-bumping release pauses Rooms already saved in the newer format until a roll-forward (or a two-step release is chosen explicitly for a high-risk change).
- **Protocol mismatch**: Room availability (`4003`) is checked before protocol version. When a readable Room receives a mismatched or missing `?protocol=`, the Worker accepts the socket and closes it with `4004` (`RELOAD_REQUIRED`) before admission. The browser keeps its token, bypasses the Room's PWA update hold, checks/applies any waiting service worker, and reloads once (guarded in `sessionStorage` against reload loops; if the guard trips, it stops reconnecting and offers a manual reload).
