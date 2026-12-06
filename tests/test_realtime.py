from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from terratrack import api as api_module
from terratrack.main import app
from terratrack.processing import cluster_broadcast_payload, event_broadcast_payload
from terratrack.realtime import ConnectionManager, build_envelope
from terratrack.schemas import WS_PROTOCOL_VERSION, WSMessageEnvelope
from terratrack.security import create_access_token


class _FakeWebSocket:
    def __init__(self, *, delay: float = 0.0) -> None:
        self.accepted = False
        self.closed_code: int | None = None
        self.sent: list[dict] = []
        self.delay = delay

    async def accept(self) -> None:
        self.accepted = True

    async def send_json(self, data: dict) -> None:
        if self.delay > 0:
            await asyncio.sleep(self.delay)
        self.sent.append(data)

    async def close(self, code: int = 1000) -> None:
        self.closed_code = code


def test_build_envelope_matches_versioned_schema() -> None:
    envelope = build_envelope("event.processed", {"event_id": "evt-1"}, seq=7)
    validated = WSMessageEnvelope.model_validate(envelope)
    assert validated.version == WS_PROTOCOL_VERSION
    assert validated.type == "event.processed"
    assert validated.seq == 7
    assert validated.payload == {"event_id": "evt-1"}


def test_broadcast_payload_helpers_include_cluster_and_simulated_flags() -> None:
    now = datetime.now(UTC)
    cluster_id = uuid4()
    event = SimpleNamespace(
        event_id="evt-123",
        device_id="DEV-01",
        latitude=12.9716,
        longitude=77.5946,
        vibration_magnitude=8.5,
        observed_at=now,
        received_at=now,
        processing_status="processed",
        is_simulated=True,
    )
    processed = SimpleNamespace(
        classification="possible_pothole",
        severity="high",
        confidence=0.91,
        cluster_id=cluster_id,
    )
    ev_payload = event_broadcast_payload(event, processed)
    assert ev_payload["cluster_id"] == str(cluster_id)
    assert ev_payload["is_simulated"] is True
    assert ev_payload["processing_status"] == "processed"

    cluster = SimpleNamespace(
        id=cluster_id,
        latitude=12.9716,
        longitude=77.5946,
        detection_count=4,
        unique_device_count=2,
        average_vibration=6.5,
        maximum_vibration=8.5,
        severity="high",
        confidence=0.91,
        first_detected=now,
        last_detected=now,
        is_simulated=True,
    )
    cl_payload = cluster_broadcast_payload(cluster)
    assert cl_payload["cluster_id"] == str(cluster_id)
    assert cl_payload["detection_count"] == 4
    assert cl_payload["is_simulated"] is True


async def test_connection_manager_publishes_to_multiple_clients_without_blocking() -> None:
    mgr = ConnectionManager(max_queue_size=16, send_timeout=1.0)
    ws_fast = _FakeWebSocket()
    ws_other = _FakeWebSocket()
    await mgr.connect(ws_fast, "live")
    await mgr.connect(ws_other, "live")

    for i in range(5):
        mgr.publish("live", "event.processed", {"index": i})

    await asyncio.sleep(0.05)
    assert len(ws_fast.sent) == 5
    assert len(ws_other.sent) == 5
    assert [m["seq"] for m in ws_fast.sent] == [1, 2, 3, 4, 5]
    assert mgr.replay_since("live", 3) == ws_fast.sent[3:]

    await mgr.disconnect(ws_fast, "live")
    await mgr.disconnect(ws_other, "live")


async def test_connection_manager_drops_oldest_and_evicts_slow_client() -> None:
    mgr = ConnectionManager(max_queue_size=2, send_timeout=0.5, max_drops=3)
    ws_slow = _FakeWebSocket(delay=0.3)
    ws_fast = _FakeWebSocket()
    await mgr.connect(ws_slow, "live")
    await mgr.connect(ws_fast, "live")
    await asyncio.sleep(0)

    for i in range(10):
        mgr.publish("live", "event.processed", {"index": i})
        await asyncio.sleep(0.005)

    await asyncio.sleep(0.05)
    assert mgr.stats("live")["total_dropped"] >= 3
    assert len(ws_fast.sent) == 10
    assert mgr.stats("live")["connections"] == 1

    await mgr.disconnect(ws_fast, "live")


def test_websocket_auth_hello_and_ping_pong(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_verify(subject: str) -> bool:
        return subject == "admin@example.com"

    async def fake_snapshot(_include_sim: bool):
        return None

    monkeypatch.setattr(api_module, "_verify_ws_admin", fake_verify)
    monkeypatch.setattr(api_module, "_build_ws_snapshot", fake_snapshot)

    client = TestClient(app)

    # Missing token rejected before accept
    with pytest.raises(WebSocketDisconnect) as exc_info, client.websocket_connect(
        "/api/v1/live/ws"
    ):
        pass
    assert exc_info.value.code in (1008, 4401)

    # Invalid token rejected before accept
    with pytest.raises(WebSocketDisconnect) as exc_info_bad, client.websocket_connect(
        "/api/v1/live/ws?token=not-a-jwt"
    ):
        pass
    assert exc_info_bad.value.code in (1008, 4401)

    # Valid admin JWT receives system.hello and responds to ping with system.pong
    token, _ = create_access_token("admin@example.com")
    with client.websocket_connect(f"/api/v1/live/ws?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["version"] == 1
        assert hello["type"] == "system.hello"
        assert "server_time" in hello["payload"]
        assert hello["payload"]["heartbeat_interval_seconds"] == 25

        ws.send_text('{"type":"ping"}')
        pong = ws.receive_json()
        assert pong["version"] == 1
        assert pong["type"] == "system.pong"
        assert "server_time" in pong["payload"]


async def test_overview_date_trunc_group_by_uses_single_bind_param() -> None:
    from sqlalchemy.dialects import postgresql

    compiled_sqls: list[str] = []
    dialect = postgresql.dialect(paramstyle="numeric")

    class _FakeResult:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    class _FakeDB:
        async def scalar(self, _stmt):
            return 0

        async def execute(self, stmt):
            sql = str(stmt.compile(dialect=dialect))
            compiled_sqls.append(sql)
            return _FakeResult([])

    overview = await api_module._build_overview(_FakeDB(), include_simulated=False)
    assert overview.total_detections == 0
    day_sql = next(sql for sql in compiled_sqls if "date_trunc" in sql)
    assert day_sql.count("date_trunc(:1::VARCHAR") == 3


async def test_report_download_regenerates_when_storage_file_missing(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    from terratrack.config import Settings

    now = datetime.now(UTC)
    report_id = uuid4()
    fake_report = SimpleNamespace(
        id=report_id,
        period_type="daily",
        period_start=now,
        period_end=now,
        total_events=5,
        total_valid_events=4,
        total_clusters=1,
        pdf_key="reports/daily/missing.pdf",
        csv_key="reports/daily/missing.csv",
        metrics={"active_devices": 1, "comparison": {}, "top_hotspots": [], "note": "test"},
    )

    class _FakeDB:
        def __init__(self) -> None:
            self.committed = False

        async def get(self, _model, _id):
            return fake_report

        async def commit(self) -> None:
            self.committed = True

    monkeypatch.setattr(
        api_module,
        "get_settings",
        lambda: Settings(report_storage_backend="local", report_storage_path=str(tmp_path)),
    )

    db = _FakeDB()
    pdf_resp = await api_module.report_pdf(report_id, SimpleNamespace(), db)
    assert pdf_resp.media_type == "application/pdf"
    assert pdf_resp.body.startswith(b"%PDF")
    assert db.committed

    csv_resp = await api_module.report_csv(report_id, SimpleNamespace(), db)
    assert csv_resp.media_type == "text/csv"
    assert csv_resp.body.startswith(b"TerraTrack report")

