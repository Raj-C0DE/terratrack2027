# TerraTrack Real-Time Architecture & WebSocket Protocol

## Architecture Overview

TerraTrack keeps every dashboard view (`Overview`, `Live Events`, `Pothole Map`, `Analytics`, `Devices`, `Reports`, and `Settings`) and every open browser tab synchronized in real time without manual page refreshes:

1. **Non-blocking backend fanout (`backend/terratrack/realtime.py`)**:
   - Device ingestion (`POST /api/v1/events`, `/api/v1/events/bulk`) and heartbeats (`POST /api/v1/devices/heartbeat`) commit to PostgreSQL/PostGIS first and then call `manager.publish(...)`.
   - `publish(...)` only performs synchronous `queue.put_nowait(...)` calls into per-client bounded `asyncio.Queue(maxsize=256)` instances—it never awaits socket I/O on the device request path.
   - Each connected WebSocket client has a dedicated background sender task with a 5s send timeout. If a client falls behind and its queue fills up, the oldest buffered frame is dropped (`max_drops = 64`) before evicting the slow client, preventing unbounded memory growth.
   - `analytics.updated` broadcasts are coalesced in a background task (~250ms debounce) so bursts of device events never block ingestion.
2. **Single app-level frontend connection (`frontend/src/realtime/RealtimeProvider.tsx`)**:
   - One shared WebSocket connection per browser tab connects to `/api/v1/live/ws?token=<jwt>&include_simulated=<bool>&since_seq=<int>`.
   - Exponential backoff with jitter (`1s` base up to `30s` cap + up to 30% jitter) handles reconnects.
   - A 25s heartbeat (`{"type": "ping"}` → `system.pong`, 10s pong timeout) detects stale half-open connections.
   - While disconnected (`reconnecting` or `offline`), the client polls `GET /api/v1/live/sync?since=<iso>&include_simulated=<bool>` every 12 seconds. Upon reconnecting, it catches up on missed messages via `since_seq` replay and `/api/v1/live/sync`.
3. **Central TanStack Query cache & batching (`frontend/src/realtime/realtimeCache.ts`)**:
   - Incoming WebSocket messages are buffered in a `MessageBatcher` and flushed at most once every `1000 ms`, patching/invalidating the central `QueryClient` cache without causing re-render storms.
   - `BroadcastChannel("terratrack-ui")` synchronizes sign-out and simulation-mode toggle state across open tabs while each tab maintains its own live WebSocket stream.

---

## WebSocket Endpoint & Authentication

- **URL**: `WS /api/v1/live/ws?token=<admin_jwt>&include_simulated=<true|false>&since_seq=<int>`
- **Authentication**: Validates the HS256 JWT (`scope == "admin"` and non-empty `sub`) and confirms the corresponding `AdminUser` is active in PostgreSQL. Invalid or inactive credentials close the socket with WebSocket code `4401`.
- **Client Heartbeat**: Client sends `"ping"` or `{"type": "ping"}` every 25 seconds; server replies directly with `system.pong`.

---

## Versioned Message Envelope (v1)

Every server-to-client WebSocket frame uses this JSON envelope (`WS_PROTOCOL_VERSION = 1`):

```json
{
  "version": 1,
  "type": "<message_type>",
  "seq": 42,
  "timestamp": "2026-12-06T12:00:00.000000+00:00",
  "payload": {}
}
```

| Field | Type | Description |
|---|---|---|
| `version` | `1` (int literal) | Protocol schema version. |
| `type` | `string` | Dotted event identifier (listed below). |
| `seq` | `integer` (>= 0) | Monotonic sequence number for ordering and `since_seq` replay. |
| `timestamp` | `ISO 8601 string` | UTC server emission timestamp. |
| `payload` | `object` | Typed payload specific to `type`. |

### Message Types & Payloads

| `type` | Trigger | Payload Summary |
|---|---|---|
| `system.hello` | Immediately on connect | `{ server_time, seq, heartbeat_interval_seconds, snapshot }` where `snapshot` carries `{ include_simulated, overview, devices, hotspots, recent_events, reports, settings }`. |
| `system.pong` | Reply to client `ping` | `{ server_time, seq }`. |
| `event.processed` | Event ingested & processed | `{ event_id, device_id, latitude, longitude, vibration_magnitude, classification, severity, confidence, processing_status, cluster_id, timestamp, received_at, is_simulated }`. |
| `event.created` | Reserved raw-ingest event | Same shape as `event.processed`. |
| `cluster.created` | New PostGIS cluster formed | `{ cluster_id, latitude, longitude, detection_count, unique_device_count, average_vibration, maximum_vibration, severity, confidence, first_detected, last_detected, is_simulated }`. |
| `cluster.updated` | Existing cluster updated | Same shape as `cluster.created`. |
| `device.updated` | Device registered or event received | `{ device_id, status, registered_at, last_communication, last_successful_upload, firmware_version, network_registered, gps_fix, signal_strength, uptime_seconds, latitude, longitude, total_detections, is_simulated }`. |
| `device.heartbeat` | `POST /api/v1/devices/heartbeat` | Same shape as `device.updated`. |
| `report.status` | Manual or scheduled report job | `{ status: "generating" | "completed" | "failed", period_type, period_start, period_end, report?, error? }`. |
| `analytics.updated` | Coalesced after event ingestion | `{ include_simulated, overview }` (`AnalyticsOverview`). |
| `settings.updated` | `PATCH /api/v1/admin/settings` | Full `SettingsResponse` object. |

### REST Catch-Up Endpoint

`GET /api/v1/live/sync?since=<iso>&limit=100&include_simulated=false` (Admin JWT required) returns `{ server_time, seq, events, hotspots, devices, overview, reports }` in a single request for 12s offline fallback polling and reconnect catch-up.

---

## Multi-Instance Scaling Design (Not Implemented)

The current `ConnectionManager` keeps client queues and sequence numbers in process memory, which assumes **1 API instance**. To scale horizontally across multiple FastAPI/Uvicorn workers or containers:

1. **Redis Pub/Sub Fanout**:
   - Have each API worker publish serialized envelopes to a shared Redis Pub/Sub channel (e.g. `terratrack:live`) or Redis Stream (for cross-instance `since_seq` replay) instead of only enqueueing locally.
   - Each API instance subscribes to `terratrack:live` in a background task and forwards incoming messages into its local per-client bounded `asyncio.Queue`s.
2. **Global Sequence Numbers & Replay**:
   - Replace the in-process `_seq` integer with a Redis `INCR terratrack:live:seq` or Redis Stream ID (`XADD`) so `since_seq` replay remains consistent regardless of which instance a client reconnects to.
3. **Single Scheduler Worker & Shared Rate Limiting**:
   - Run `scheduler.py` (`run_due_reports`) as a dedicated single-replica worker (`SCHEDULER_ENABLED=false` on web replicas) and move `_request_buckets` rate limiting into Redis (`INCR` + `EXPIRE`) so limits apply evenly across replicas.
