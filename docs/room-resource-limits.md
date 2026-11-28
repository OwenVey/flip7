# Room resource limits

## Chat & Log retention

A Room keeps the newest 1,000 entries at most, with a shared budget of 256 KiB for entries and reactions. The budget measures UTF-8 JSON bytes for the log array and the reactions keyed by message and player. It conservatively rounds up for separators. The first retained ID travels with snapshots and incremental updates, so clients drop the same entries as the Worker. Trimming keeps the original IDs and removes reactions to discarded messages. A player's reactions remain while they are offline and disappear when they leave or are kicked.

The Room saves `StoredRoom` under one key in a SQLite-backed Durable Object. Cloudflare allows 8 MB for the key and value combined. The storage API serializes structured-clone values, so the JSON budget serves as an application measure and leaves headroom for the encoded history, game state, rejoin tokens, and move confirmations. [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/#sqlite-backed-durable-objects-general-limits) · [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#asynchronous-kv-api)

## WebSocket requests

The Worker rejects text messages above 48 KiB of UTF-8 before parsing JSON. A chat message can contain 6,400 UTF-16 code units. Escaping every unit takes at most 38,400 bytes plus the message envelope. Cloudflare documents a 32 MiB receive limit. Its `send()` reference gives no outbound size limit. [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/#sqlite-backed-durable-objects-general-limits) · [Workers WebSocket API](https://developers.cloudflare.com/workers/runtime-apis/websockets/)

In each five-second window a player can send four chat requests and 12 reaction requests across all their seats. Excess chat requests show a notice and excess reactions leave the displayed count unchanged. Each connection can request three resyncs, including repeated join or watch requests after admission. A connection that exceeds this limit closes with code `1013` so the client can reconnect and receive its admission snapshot. The windows live in Worker memory and can reset on hibernation. Initial admission, rejoining by token, and ordinary moves bypass these limits.
