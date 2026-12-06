import asyncio
import json
import logging
import time
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from .config import Settings, get_settings
from .db import SessionFactory, get_db
from .models import (
    AdminUser,
    Device,
    DeviceHealthLog,
    PotholeCluster,
    ProcessedEvent,
    Report,
    SensorEvent,
    SystemSetting,
)
from .processing import (
    ProcessingResult,
    cluster_broadcast_payload,
    event_broadcast_payload,
    point_for,
    process_event,
)
from .realtime import manager
from .reports import build_report, period_bounds, render_csv, render_pdf
from .schemas import (
    AdminLoginRequest,
    AdminLoginResponse,
    AnalyticsOverview,
    BulkEventRequest,
    BulkIngestResponse,
    DeviceHeartbeatRequest,
    DeviceRegisterRequest,
    DeviceRegisterResponse,
    DeviceResponse,
    EventIngestRequest,
    EventResponse,
    HotspotResponse,
    IngestResponse,
    LiveSyncResponse,
    ReportSummary,
    SettingsResponse,
    SettingsUpdateRequest,
)
from .security import (
    create_access_token,
    hash_secret,
    new_device_key,
    require_admin,
    require_device,
    require_registration_token,
    verify_secret,
)
from .storage import get_storage

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")
admin_router = APIRouter(prefix="/api/v1/admin", dependencies=[Depends(require_admin)])
_request_buckets: dict[str, list[float]] = defaultdict(list)
_analytics_tasks: dict[bool, asyncio.Task[None]] = {}


@dataclass(frozen=True)
class _IngestedRecord:
    event: SensorEvent
    result: ProcessingResult


def utc_now() -> datetime:
    return datetime.now(UTC)


def normalize_timestamp(value: datetime) -> datetime:
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)


async def _require_simulation_mode(db: AsyncSession) -> None:
    setting = await db.get(SystemSetting, "simulation_mode_enabled")
    enabled = get_settings().simulation_mode_enabled or (
        setting is not None and setting.value.lower() == "true"
    )
    if not enabled:
        raise HTTPException(status_code=403, detail="Simulation mode is disabled")


def _device_status(device: Device, settings: Settings) -> str:
    if not device.last_communication:
        return "offline"
    age = (utc_now() - device.last_communication).total_seconds()
    if age > settings.device_offline_seconds:
        return "offline"
    if not device.network_registered or not device.gps_fix:
        return "degraded"
    return "online"


def device_broadcast_payload(
    device: Device,
    settings: Settings | None = None,
    *,
    total_detections: int | None = None,
) -> dict[str, Any]:
    return {
        "device_id": device.device_id,
        "status": _device_status(device, settings or get_settings()),
        "registered_at": device.registered_at.isoformat() if device.registered_at else None,
        "last_communication": device.last_communication.isoformat() if device.last_communication else None,
        "last_successful_upload": device.last_successful_upload.isoformat() if device.last_successful_upload else None,
        "firmware_version": device.firmware_version,
        "network_registered": device.network_registered,
        "gps_fix": device.gps_fix,
        "signal_strength": device.signal_strength,
        "uptime_seconds": device.uptime_seconds,
        "latitude": device.last_latitude,
        "longitude": device.last_longitude,
        "total_detections": total_detections,
        "is_simulated": device.is_simulated,
    }


def _schedule_analytics_broadcast(include_simulated: bool) -> None:
    existing = _analytics_tasks.get(include_simulated)
    if existing and not existing.done():
        return

    async def _publish_overview() -> None:
        try:
            await asyncio.sleep(0.25)
            async with SessionFactory() as bg_db:
                overview = await _build_overview(bg_db, include_simulated=include_simulated)
            manager.publish(
                "live",
                "analytics.updated",
                {
                    "include_simulated": include_simulated,
                    "overview": overview.model_dump(mode="json"),
                },
            )
        except asyncio.CancelledError:
            return
        except (SQLAlchemyError, OSError, RuntimeError) as exc:
            logger.debug("background analytics broadcast skipped: %s", exc)
        finally:
            _analytics_tasks.pop(include_simulated, None)

    try:
        _analytics_tasks[include_simulated] = asyncio.create_task(_publish_overview())
    except RuntimeError:
        pass


async def _register_device(
    payload: DeviceRegisterRequest,
    db: AsyncSession,
) -> DeviceRegisterResponse:
    simulation_setting = await db.get(SystemSetting, "simulation_mode_enabled")
    simulation_enabled = get_settings().simulation_mode_enabled or (
        simulation_setting is not None and simulation_setting.value.lower() == "true"
    )
    if payload.is_simulated and not simulation_enabled:
        raise HTTPException(status_code=403, detail="Simulation mode must be explicitly enabled by an administrator")
    existing = await db.scalar(select(Device).where(Device.device_id == payload.device_id))
    if existing:
        raise HTTPException(status_code=409, detail="Device ID is already registered")
    api_key = new_device_key()
    device = Device(
        device_id=payload.device_id,
        api_key_hash=hash_secret(api_key),
        api_key_prefix=api_key[:16],
        firmware_version=payload.firmware_version,
        is_simulated=payload.is_simulated,
        status="offline",
    )
    db.add(device)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="Device ID is already registered")
    manager.publish("live", "device.updated", device_broadcast_payload(device, total_detections=0))
    return DeviceRegisterResponse(
        device_id=device.device_id,
        api_key=api_key,
        message="Store this key securely; it is shown only once.",
    )


@router.post("/auth/login", response_model=AdminLoginResponse)
async def login(payload: AdminLoginRequest, db: Annotated[AsyncSession, Depends(get_db)]) -> AdminLoginResponse:
    admin = await db.scalar(select(AdminUser).where(AdminUser.email == payload.email.lower()))
    if not admin or not admin.is_active or not verify_secret(payload.password, admin.password_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials")
    admin.last_login = utc_now()
    await db.commit()
    token, expires_in = create_access_token(admin.email)
    return AdminLoginResponse(access_token=token, expires_in=expires_in)


@router.post(
    "/devices/register",
    response_model=DeviceRegisterResponse,
    dependencies=[Depends(require_registration_token)],
)
async def register_device(
    payload: DeviceRegisterRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> DeviceRegisterResponse:
    return await _register_device(payload, db)


@admin_router.post("/devices/register", response_model=DeviceRegisterResponse)
async def admin_register_device(
    payload: DeviceRegisterRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> DeviceRegisterResponse:
    return await _register_device(payload, db)


@admin_router.post("/devices/{device_id}/rotate-key")
async def rotate_device_api_key(
    device_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, str]:
    """Generate a new API key for an existing device.

    The old key becomes invalid immediately after this transaction commits.
    The new key is returned only in this response.
    """
    device = await db.scalar(
        select(Device).where(Device.device_id == device_id)
    )

    if device is None:
        raise HTTPException(status_code=404, detail="Device not found")

    api_key = new_device_key()
    device.api_key_hash = hash_secret(api_key)
    device.api_key_prefix = api_key[:16]

    await db.commit()

    return {
        "device_id": device.device_id,
        "api_key": api_key,
        "message": "Store this key securely. It will only be shown once.",
    }


async def _ingest_event(
    payload: EventIngestRequest,
    device: Device,
    db: AsyncSession,
) -> tuple[IngestResponse, _IngestedRecord | None]:
    if payload.device_id != device.device_id:
        raise HTTPException(status_code=403, detail="Payload device_id does not match API key")
    existing = await db.scalar(select(SensorEvent).where(SensorEvent.event_id == payload.event_id))
    if existing:
        processed = await db.scalar(select(ProcessedEvent).where(ProcessedEvent.event_id == existing.event_id))
        return IngestResponse(
            accepted=False,
            duplicate=True,
            event_id=payload.event_id,
            classification=processed.classification if processed else None,
            cluster_id=processed.cluster_id if processed else None,
            message="Event already accepted",
        ), None
    observed_at = normalize_timestamp(payload.timestamp)
    if observed_at > utc_now() + timedelta(minutes=10):
        raise HTTPException(status_code=422, detail="Event timestamp cannot be more than 10 minutes in the future")
    event = SensorEvent(
        event_id=payload.event_id,
        device_id=device.device_id,
        location=point_for(payload.latitude, payload.longitude),
        latitude=payload.latitude,
        longitude=payload.longitude,
        acceleration_x=payload.acceleration_x,
        acceleration_y=payload.acceleration_y,
        acceleration_z=payload.acceleration_z,
        gyroscope_x=payload.gyroscope_x,
        gyroscope_y=payload.gyroscope_y,
        gyroscope_z=payload.gyroscope_z,
        vibration_magnitude=payload.vibration_magnitude,
        event_type=payload.event_type,
        gps_accuracy=payload.gps_accuracy,
        observed_at=observed_at,
        received_at=utc_now(),
        firmware_version=payload.firmware_version or device.firmware_version,
        is_simulated=device.is_simulated,
    )
    db.add(event)
    device.last_communication = event.received_at
    device.last_successful_upload = event.received_at
    device.last_latitude = payload.latitude
    device.last_longitude = payload.longitude
    device.status = "online"
    await db.flush()
    result = await process_event(db, event, get_settings())
    await db.flush()
    return IngestResponse(
        accepted=True,
        event_id=payload.event_id,
        classification=result.processed.classification,
        cluster_id=result.processed.cluster_id,
        message="Event accepted and processed",
    ), _IngestedRecord(event=event, result=result)


def _publish_ingested_records(records: list[_IngestedRecord], device: Device) -> None:
    if not records:
        return
    clusters_touched: dict[str, tuple[Any, bool]] = {}
    for record in records:
        manager.publish(
            "live",
            "event.processed",
            event_broadcast_payload(record.event, record.result.processed),
        )
        cluster = record.result.cluster
        if cluster is not None:
            cid = str(cluster.id)
            prev_created = clusters_touched[cid][1] if cid in clusters_touched else False
            clusters_touched[cid] = (cluster, prev_created or record.result.cluster_created)

    for cluster, was_created in clusters_touched.values():
        manager.publish(
            "live",
            "cluster.created" if was_created else "cluster.updated",
            cluster_broadcast_payload(cluster),
        )

    manager.publish("live", "device.updated", device_broadcast_payload(device))
    _schedule_analytics_broadcast(device.is_simulated)


@router.post("/events", response_model=IngestResponse)
async def ingest_event(
    payload: EventIngestRequest,
    device: Annotated[Device, Depends(require_device)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> IngestResponse:
    result, record = await _ingest_event(payload, device, db)
    await db.commit()
    if record:
        _publish_ingested_records([record], device)
    return result


@router.post("/events/bulk", response_model=BulkIngestResponse)
async def ingest_bulk(
    payload: BulkEventRequest,
    device: Annotated[Device, Depends(require_device)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BulkIngestResponse:
    results: list[IngestResponse] = []
    accepted_records: list[_IngestedRecord] = []
    for item in payload.events:
        result, record = await _ingest_event(item, device, db)
        results.append(result)
        if record:
            accepted_records.append(record)
    await db.commit()
    if accepted_records:
        _publish_ingested_records(accepted_records, device)
    return BulkIngestResponse(
        accepted=sum(1 for result in results if result.accepted),
        duplicates=sum(1 for result in results if result.duplicate),
        rejected=0,
        results=results,
    )


@router.post("/devices/heartbeat")
async def heartbeat(
    payload: DeviceHeartbeatRequest,
    device: Annotated[Device, Depends(require_device)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    if payload.device_id != device.device_id:
        raise HTTPException(status_code=403, detail="Payload device_id does not match API key")
    now = utc_now()
    device.last_communication = now
    device.network_registered = payload.network_registered
    device.gps_fix = payload.gps_fix
    device.signal_strength = payload.signal_strength
    device.last_successful_upload = payload.last_successful_upload or device.last_successful_upload
    device.firmware_version = payload.firmware_version or device.firmware_version
    device.uptime_seconds = payload.uptime_seconds
    if payload.latitude is not None:
        device.last_latitude = payload.latitude
    if payload.longitude is not None:
        device.last_longitude = payload.longitude
    device.status = "online" if payload.network_registered else "degraded"
    db.add(DeviceHealthLog(
        device_id=device.device_id,
        network_registered=payload.network_registered,
        gps_fix=payload.gps_fix,
        signal_strength=payload.signal_strength,
        last_successful_upload=payload.last_successful_upload,
        uptime_seconds=payload.uptime_seconds,
    ))
    await db.commit()
    manager.publish("live", "device.heartbeat", device_broadcast_payload(device))
    return {"accepted": True, "server_time": now.isoformat()}


async def _device_response(device: Device, db: AsyncSession, settings: Settings) -> DeviceResponse:
    total = await db.scalar(select(func.count(SensorEvent.id)).where(SensorEvent.device_id == device.device_id))
    return DeviceResponse(
        device_id=device.device_id,
        status=_device_status(device, settings),
        registered_at=device.registered_at,
        last_communication=device.last_communication,
        last_successful_upload=device.last_successful_upload,
        firmware_version=device.firmware_version,
        network_registered=device.network_registered,
        gps_fix=device.gps_fix,
        signal_strength=device.signal_strength,
        total_detections=int(total or 0),
        is_simulated=device.is_simulated,
    )


async def _list_devices(db: AsyncSession, *, include_simulated: bool) -> list[DeviceResponse]:
    settings = get_settings()
    query = select(Device).order_by(Device.device_id)
    if not include_simulated:
        query = query.where(Device.is_simulated.is_(False))
    devices = (await db.scalars(query)).all()
    return [await _device_response(device, db, settings) for device in devices]


@router.get("/devices", response_model=list[DeviceResponse])
async def list_devices(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    include_simulated: bool = Query(default=False),
) -> list[DeviceResponse]:
    if include_simulated:
        await _require_simulation_mode(db)
    return await _list_devices(db, include_simulated=include_simulated)


@router.get("/devices/{device_id}", response_model=DeviceResponse)
async def get_device(
    device_id: str,
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> DeviceResponse:
    device = await db.scalar(select(Device).where(Device.device_id == device_id))
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    return await _device_response(device, db, get_settings())


async def _cluster_response(cluster: PotholeCluster) -> HotspotResponse:
    return HotspotResponse(
        cluster_id=cluster.id,
        latitude=cluster.latitude,
        longitude=cluster.longitude,
        detection_count=cluster.detection_count,
        unique_device_count=cluster.unique_device_count,
        average_vibration=cluster.average_vibration,
        maximum_vibration=cluster.maximum_vibration,
        severity=cluster.severity,
        confidence=cluster.confidence,
        first_detected=cluster.first_detected,
        last_detected=cluster.last_detected,
    )


async def _build_overview(db: AsyncSession, *, include_simulated: bool) -> AnalyticsOverview:
    event_scope = [] if include_simulated else [SensorEvent.is_simulated.is_(False)]
    device_scope = [] if include_simulated else [Device.is_simulated.is_(False)]
    cluster_scope = [] if include_simulated else [PotholeCluster.is_simulated.is_(False)]
    today = datetime.now(UTC).date()
    today_start = datetime.combine(today, datetime.min.time(), tzinfo=UTC)
    total = int(await db.scalar(select(func.count(SensorEvent.id)).where(*event_scope)) or 0)
    clusters = int(await db.scalar(select(func.count(PotholeCluster.id)).where(*cluster_scope)) or 0)
    active = int(
        await db.scalar(
            select(func.count(Device.id)).where(
                Device.last_communication >= utc_now() - timedelta(minutes=5), *device_scope
            )
        )
        or 0
    )
    critical = int(
        await db.scalar(
            select(func.count(PotholeCluster.id)).where(PotholeCluster.severity == "critical", *cluster_scope)
        )
        or 0
    )
    today_events = int(
        await db.scalar(select(func.count(SensorEvent.id)).where(SensorEvent.observed_at >= today_start, *event_scope))
        or 0
    )
    day_bucket = func.date_trunc("day", SensorEvent.observed_at)
    day_rows = (
        await db.execute(
            select(day_bucket, func.count(SensorEvent.id))
            .where(SensorEvent.observed_at >= utc_now() - timedelta(days=30), *event_scope)
            .group_by(day_bucket)
            .order_by(day_bucket)
        )
    ).all()
    severity_rows = (
        await db.execute(
            select(ProcessedEvent.severity, func.count(ProcessedEvent.id))
            .join(SensorEvent, SensorEvent.event_id == ProcessedEvent.event_id)
            .where(*event_scope)
            .group_by(ProcessedEvent.severity)
            .order_by(ProcessedEvent.severity)
        )
    ).all()
    return AnalyticsOverview(
        total_detections=total,
        total_clusters=clusters,
        active_devices=active,
        critical_hotspots=critical,
        today_events=today_events,
        system_status="healthy",
        daily_series=[{"date": row[0].date().isoformat(), "count": row[1]} for row in day_rows],
        severity_distribution=[{"severity": row[0], "count": row[1]} for row in severity_rows],
    )


@router.get("/analytics/overview", response_model=AnalyticsOverview)
async def analytics_overview(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    include_simulated: bool = Query(default=False),
) -> AnalyticsOverview:
    if include_simulated:
        await _require_simulation_mode(db)
    return await _build_overview(db, include_simulated=include_simulated)


async def _list_hotspots(
    db: AsyncSession,
    *,
    days: int = 30,
    severity: str | None = None,
    device_id: str | None = None,
    include_simulated: bool = False,
    since: datetime | None = None,
) -> list[HotspotResponse]:
    query = select(PotholeCluster).where(
        PotholeCluster.last_detected >= utc_now() - timedelta(days=days),
    )
    if not include_simulated:
        query = query.where(PotholeCluster.is_simulated.is_(False))
    if since is not None:
        query = query.where(PotholeCluster.last_detected >= normalize_timestamp(since))
    if device_id:
        query = (
            query.join(ProcessedEvent, ProcessedEvent.cluster_id == PotholeCluster.id)
            .join(SensorEvent, SensorEvent.event_id == ProcessedEvent.event_id)
            .where(SensorEvent.device_id == device_id)
            .distinct()
        )
    if severity:
        query = query.where(PotholeCluster.severity == severity.lower())
    query = query.order_by(PotholeCluster.detection_count.desc()).limit(500)
    return [await _cluster_response(cluster) for cluster in (await db.scalars(query)).all()]


@router.get("/analytics/hotspots", response_model=list[HotspotResponse])
async def hotspots(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    days: int = Query(default=30, ge=1, le=3650),
    severity: str | None = Query(default=None),
    device_id: str | None = Query(default=None, max_length=80),
    include_simulated: bool = Query(default=False),
) -> list[HotspotResponse]:
    if include_simulated:
        await _require_simulation_mode(db)
    return await _list_hotspots(
        db,
        days=days,
        severity=severity,
        device_id=device_id,
        include_simulated=include_simulated,
    )


@router.get("/analytics/trends")
async def analytics_trends(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period: str = Query(default="daily", pattern="^(hourly|daily|weekly|monthly|device)$"),
    days: int = Query(default=30, ge=1, le=3650),
    include_simulated: bool = Query(default=False),
) -> dict[str, Any]:
    if include_simulated:
        await _require_simulation_mode(db)
    scope = [] if include_simulated else [SensorEvent.is_simulated.is_(False)]
    if period == "device":
        rows = (await db.execute(
            select(SensorEvent.device_id, func.count(SensorEvent.id))
            .where(SensorEvent.observed_at >= utc_now() - timedelta(days=days), *scope)
            .group_by(SensorEvent.device_id)
            .order_by(func.count(SensorEvent.id).desc())
            .limit(100)
        )).all()
        return {"period": period, "series": [{"label": row[0], "count": row[1]} for row in rows]}
    truncation = {"hourly": "hour", "daily": "day", "weekly": "week", "monthly": "month"}[period]
    bucket = func.date_trunc(truncation, SensorEvent.observed_at)
    rows = (await db.execute(
        select(bucket, func.count(SensorEvent.id))
        .where(SensorEvent.observed_at >= utc_now() - timedelta(days=days), *scope)
        .group_by(bucket)
        .order_by(bucket)
    )).all()
    return {
        "period": period,
        "series": [{"label": row[0].isoformat(), "count": row[1]} for row in rows],
    }


@router.get("/analytics/roads")
async def roads(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    days: int = Query(default=30, ge=1, le=3650),
    include_simulated: bool = Query(default=False),
) -> list[dict[str, Any]]:
    if include_simulated:
        await _require_simulation_mode(db)
    cluster_scope = [] if include_simulated else [PotholeCluster.is_simulated.is_(False)]
    clusters = (await db.scalars(
        select(PotholeCluster)
        .where(PotholeCluster.last_detected >= utc_now() - timedelta(days=days), *cluster_scope)
        .order_by(PotholeCluster.detection_count.desc())
        .limit(100)
    )).all()
    # Without a road-network provider, the safe label is a coordinate-based
    # problem location rather than an invented street name.
    return [
        {"rank": index, "road_location": f"{cluster.latitude:.6f}, {cluster.longitude:.6f}", **(await _cluster_response(cluster)).model_dump(mode="json")}
        for index, cluster in enumerate(clusters, start=1)
    ]


async def _list_events(
    db: AsyncSession,
    *,
    limit: int = 50,
    include_simulated: bool = False,
    since: datetime | None = None,
) -> list[EventResponse]:
    filters = [] if include_simulated else [SensorEvent.is_simulated.is_(False)]
    if since is not None:
        filters.append(SensorEvent.received_at > normalize_timestamp(since))
    rows = (
        await db.execute(
            select(SensorEvent, ProcessedEvent)
            .join(ProcessedEvent, ProcessedEvent.event_id == SensorEvent.event_id)
            .where(*filters)
            .order_by(SensorEvent.received_at.desc())
            .limit(limit)
        )
    ).all()
    return [
        EventResponse(
            event_id=event.event_id,
            device_id=event.device_id,
            latitude=event.latitude,
            longitude=event.longitude,
            vibration_magnitude=event.vibration_magnitude,
            classification=processed.classification,
            severity=processed.severity,
            confidence=processed.confidence,
            timestamp=event.observed_at,
            received_at=event.received_at,
            is_simulated=event.is_simulated,
        )
        for event, processed in rows
    ]


@router.get("/live/events", response_model=list[EventResponse])
async def live_events(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(default=50, ge=1, le=500),
    include_simulated: bool = Query(default=False),
) -> list[EventResponse]:
    if include_simulated:
        await _require_simulation_mode(db)
    return await _list_events(db, limit=limit, include_simulated=include_simulated)


@router.get("/live/devices", response_model=list[DeviceResponse])
async def live_devices(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    include_simulated: bool = Query(default=False),
) -> list[DeviceResponse]:
    if include_simulated:
        await _require_simulation_mode(db)
    return await _list_devices(db, include_simulated=include_simulated)


@router.get("/live/sync", response_model=LiveSyncResponse)
async def live_sync(
    _: Annotated[AdminUser, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db)],
    since: Annotated[datetime | None, Query()] = None,
    limit: int = Query(default=100, ge=1, le=500),
    include_simulated: bool = Query(default=False),
) -> LiveSyncResponse:
    if include_simulated:
        await _require_simulation_mode(db)
    events = await _list_events(db, limit=limit, include_simulated=include_simulated, since=since)
    hotspots_list = await _list_hotspots(db, days=30, include_simulated=include_simulated, since=since)
    devices_list = await _list_devices(db, include_simulated=include_simulated)
    overview = await _build_overview(db, include_simulated=include_simulated)
    reports = (await db.scalars(select(Report).order_by(Report.generated_at.desc()).limit(30))).all()
    return LiveSyncResponse(
        server_time=utc_now(),
        seq=manager.current_seq,
        events=events,
        hotspots=hotspots_list,
        devices=devices_list,
        overview=overview,
        reports=[ReportSummary.model_validate(report) for report in reports],
    )


async def _report_list(period_type: str, db: AsyncSession) -> list[ReportSummary]:
    reports = (await db.scalars(
        select(Report).where(Report.period_type == period_type).order_by(Report.period_start.desc()).limit(100)
    )).all()
    return [ReportSummary.model_validate(report) for report in reports]


@router.get("/reports/daily", response_model=list[ReportSummary])
async def daily_reports(_: Annotated[AdminUser, Depends(require_admin)], db: Annotated[AsyncSession, Depends(get_db)]) -> list[ReportSummary]:
    return await _report_list("daily", db)


@router.get("/reports/weekly", response_model=list[ReportSummary])
async def weekly_reports(_: Annotated[AdminUser, Depends(require_admin)], db: Annotated[AsyncSession, Depends(get_db)]) -> list[ReportSummary]:
    return await _report_list("weekly", db)


@router.get("/reports/monthly", response_model=list[ReportSummary])
async def monthly_reports(_: Annotated[AdminUser, Depends(require_admin)], db: Annotated[AsyncSession, Depends(get_db)]) -> list[ReportSummary]:
    return await _report_list("monthly", db)


@router.get("/reports/{report_id}/pdf")
async def report_pdf(report_id: UUID, _: Annotated[AdminUser, Depends(require_admin)], db: Annotated[AsyncSession, Depends(get_db)]) -> Response:
    report = await db.get(Report, report_id)
    if not report:
        raise HTTPException(status_code=404, detail="PDF report not found")
    storage = get_storage(get_settings())
    content: bytes | None = None
    if report.pdf_key:
        try:
            content = storage.read(report.pdf_key)
        except (FileNotFoundError, OSError):
            content = None
    if content is None:
        content = render_pdf(report)
        if storage.backend == "local":
            prefix = f"reports/{report.period_type}/{report.period_start.date().isoformat()}-{report.id}"
            report.pdf_key = storage.save(f"{prefix}.pdf", content, "application/pdf")
            await db.commit()
    return Response(content=content, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="terratrack-{report_id}.pdf"'})


@router.get("/reports/{report_id}/csv")
async def report_csv(report_id: UUID, _: Annotated[AdminUser, Depends(require_admin)], db: Annotated[AsyncSession, Depends(get_db)]) -> Response:
    report = await db.get(Report, report_id)
    if not report:
        raise HTTPException(status_code=404, detail="CSV report not found")
    storage = get_storage(get_settings())
    content: bytes | None = None
    if report.csv_key:
        try:
            content = storage.read(report.csv_key)
        except (FileNotFoundError, OSError):
            content = None
    if content is None:
        content = render_csv(report)
        if storage.backend == "local":
            prefix = f"reports/{report.period_type}/{report.period_start.date().isoformat()}-{report.id}"
            report.csv_key = storage.save(f"{prefix}.csv", content, "text/csv")
            await db.commit()
    return Response(content=content, media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="terratrack-{report_id}.csv"'})


@router.get("/reports/{report_id}", response_model=ReportSummary)
async def get_report(report_id: UUID, _: Annotated[AdminUser, Depends(require_admin)], db: Annotated[AsyncSession, Depends(get_db)]) -> ReportSummary:
    report = await db.get(Report, report_id)
    if not report:
        raise HTTPException(status_code=404, detail="Report not found")
    return ReportSummary.model_validate(report)


async def _read_settings(db: AsyncSession) -> SettingsResponse:
    settings = get_settings()
    values = {row.key: row.value for row in (await db.scalars(select(SystemSetting))).all()}
    return SettingsResponse(
        event_threshold_mps2=float(values.get("event_threshold_mps2", settings.event_threshold_mps2)),
        max_gps_accuracy_meters=float(values.get("max_gps_accuracy_meters", settings.max_gps_accuracy_meters)),
        cluster_radius_meters=float(values.get("cluster_radius_meters", settings.cluster_radius_meters)),
        min_unique_device_confirmations=int(values.get("min_unique_device_confirmations", settings.min_unique_device_confirmations)),
        event_cooldown_seconds=int(values.get("event_cooldown_seconds", settings.event_cooldown_seconds)),
        report_time=values.get("report_time", settings.report_time),
        report_timezone=settings.report_timezone,
        data_retention_days=int(values.get("data_retention_days", settings.data_retention_days)),
        simulation_mode_enabled=(values.get("simulation_mode_enabled", str(settings.simulation_mode_enabled)).lower() == "true"),
    )


@admin_router.get("/settings", response_model=SettingsResponse)
async def get_settings_endpoint(
    db: Annotated[AsyncSession, Depends(get_db)],
) -> SettingsResponse:
    return await _read_settings(db)


@admin_router.patch("/settings", response_model=SettingsResponse)
async def update_settings(
    payload: SettingsUpdateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> SettingsResponse:
    for key, value in payload.model_dump(exclude_none=True).items():
        setting = await db.get(SystemSetting, key)
        if setting:
            setting.value = str(value)
        else:
            db.add(SystemSetting(key=key, value=str(value)))
    await db.commit()
    updated = await _read_settings(db)
    manager.publish("live", "settings.updated", updated.model_dump(mode="json"))
    return updated


@admin_router.post("/reports/generate", response_model=ReportSummary)
async def generate_report(
    db: Annotated[AsyncSession, Depends(get_db)],
    period_type: str = Query(..., pattern="^(daily|weekly|monthly)$"),
    anchor: Annotated[date | None, Query()] = None,
) -> ReportSummary:
    settings = get_settings()
    anchor = anchor or (datetime.now(ZoneInfo(settings.report_timezone)).date() - timedelta(days=1))
    start, end = period_bounds(period_type, anchor, settings)
    manager.publish("live", "report.status", {
        "status": "generating",
        "period_type": period_type,
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
    })
    try:
        report = await build_report(db, period_type, start, end, settings, get_storage(settings))
        await db.commit()
    except Exception as exc:
        await db.rollback()
        manager.publish("live", "report.status", {
            "status": "failed",
            "period_type": period_type,
            "period_start": start.isoformat(),
            "period_end": end.isoformat(),
            "error": str(exc),
        })
        raise
    summary = ReportSummary.model_validate(report)
    manager.publish("live", "report.status", {
        "status": "completed",
        "period_type": period_type,
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "report": summary.model_dump(mode="json"),
    })
    return summary


async def _verify_ws_admin(subject: str) -> bool:
    try:
        async with SessionFactory() as db:
            admin = await db.scalar(select(AdminUser).where(AdminUser.email == subject, AdminUser.is_active.is_(True)))
            return admin is not None
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        logger.warning("websocket admin db verification failed: %s", exc)
        return False


async def _build_ws_snapshot(include_simulated: bool) -> dict[str, Any] | None:
    try:
        async with SessionFactory() as db:
            sim_ok = False
            if include_simulated:
                setting = await db.get(SystemSetting, "simulation_mode_enabled")
                sim_ok = get_settings().simulation_mode_enabled or (
                    setting is not None and setting.value.lower() == "true"
                )
            overview = await _build_overview(db, include_simulated=sim_ok)
            devices = await _list_devices(db, include_simulated=sim_ok)
            hotspots_list = await _list_hotspots(db, days=30, include_simulated=sim_ok)
            recent_events = await _list_events(db, limit=50, include_simulated=sim_ok)
            reports = (await db.scalars(select(Report).order_by(Report.generated_at.desc()).limit(30))).all()
            current_settings = await _read_settings(db)
            return {
                "include_simulated": sim_ok,
                "overview": overview.model_dump(mode="json"),
                "devices": [d.model_dump(mode="json") for d in devices],
                "hotspots": [h.model_dump(mode="json") for h in hotspots_list],
                "recent_events": [e.model_dump(mode="json") for e in recent_events],
                "reports": [ReportSummary.model_validate(r).model_dump(mode="json") for r in reports],
                "settings": current_settings.model_dump(mode="json"),
            }
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        logger.debug("websocket snapshot skipped: %s", exc)
        return None


async def websocket_admin(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token")
    if not token:
        await websocket.close(code=4401)
        return
    from jose import JWTError, jwt

    try:
        payload = jwt.decode(token, get_settings().jwt_secret, algorithms=["HS256"])
        subject = payload.get("sub")
        if payload.get("scope") != "admin" or not subject:
            raise ValueError
    except (ValueError, JWTError):
        await websocket.close(code=4401)
        return

    if not await _verify_ws_admin(str(subject)):
        await websocket.close(code=4401)
        return

    include_simulated = websocket.query_params.get("include_simulated", "false").lower() == "true"
    since_seq_raw = websocket.query_params.get("since_seq")
    since_seq: int | None = None
    if since_seq_raw is not None:
        try:
            since_seq = int(since_seq_raw)
        except ValueError:
            since_seq = None

    await manager.connect(websocket, "live")
    snapshot = await _build_ws_snapshot(include_simulated)
    manager.enqueue_direct(websocket, "live", "system.hello", {
        "server_time": utc_now().isoformat(),
        "seq": manager.current_seq,
        "heartbeat_interval_seconds": 25,
        "snapshot": snapshot,
    })
    if since_seq is not None:
        for missed in manager.replay_since("live", since_seq):
            manager.enqueue_direct(websocket, "live", missed["type"], missed["payload"])

    try:
        while True:
            raw = await websocket.receive_text()
            is_ping = raw == "ping"
            if not is_ping and raw.startswith("{"):
                try:
                    parsed = json.loads(raw)
                    is_ping = isinstance(parsed, dict) and parsed.get("type") == "ping"
                except ValueError:
                    is_ping = False
            if is_ping:
                manager.enqueue_direct(websocket, "live", "system.pong", {
                    "server_time": utc_now().isoformat(),
                    "seq": manager.current_seq,
                })
    except WebSocketDisconnect:
        await manager.disconnect(websocket, "live")
    except (RuntimeError, ConnectionError):
        await manager.disconnect(websocket, "live")


def rate_limit_middleware(max_requests: int = 300, window_seconds: int = 60):
    async def middleware(request: Request, call_next):
        if request.url.path in {"/health", "/ready"} or request.url.path.startswith("/docs"):
            return await call_next(request)
        now = time.monotonic()
        client = request.client.host if request.client else "unknown"
        bucket = [timestamp for timestamp in _request_buckets[client] if timestamp > now - window_seconds]
        if len(bucket) >= max_requests:
            return Response("Rate limit exceeded", status_code=429, headers={"Retry-After": str(window_seconds)})
        bucket.append(now)
        _request_buckets[client] = bucket
        started = time.perf_counter()
        response = await call_next(request)
        logger.info(
            "http_request method=%s path=%s status=%s duration_ms=%.2f",
            request.method,
            request.url.path,
            response.status_code,
            (time.perf_counter() - started) * 1000,
        )
        return response

    return middleware
