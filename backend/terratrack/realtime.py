from __future__ import annotations

import asyncio
import logging
from collections import defaultdict, deque
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from fastapi import WebSocket
from pydantic import BaseModel

from .schemas import WS_PROTOCOL_VERSION, WSMessageType

logger = logging.getLogger(__name__)


def build_envelope(
    msg_type: WSMessageType | str,
    payload: dict[str, Any] | BaseModel,
    seq: int,
    timestamp: datetime | None = None,
) -> dict[str, Any]:
    data = payload.model_dump(mode="json") if isinstance(payload, BaseModel) else payload
    ts = (timestamp or datetime.now(UTC)).isoformat()
    return {
        "version": WS_PROTOCOL_VERSION,
        "type": msg_type,
        "seq": seq,
        "timestamp": ts,
        "payload": data,
    }


@dataclass(eq=False)
class ClientSession:
    websocket: WebSocket
    channel: str
    queue: asyncio.Queue[dict[str, Any]]
    send_timeout: float = 5.0
    max_drops: int = 64
    dropped_messages: int = 0
    closed: bool = False
    sender_task: asyncio.Task[None] | None = field(default=None, repr=False)


class ConnectionManager:
    """Non-blocking, bounded-memory WebSocket broadcast manager.

    Device ingestion calls `publish(...)`, which performs only fast in-memory
    `put_nowait` operations into per-client bounded queues. Slow or disconnected
    clients have oldest queued messages dropped and are evicted once they fall
    too far behind, preventing both ingestion blocking and unbounded memory growth.
    """

    def __init__(
        self,
        *,
        max_queue_size: int = 256,
        history_size: int = 500,
        send_timeout: float = 5.0,
        max_drops: int = 64,
    ) -> None:
        self._max_queue_size = max_queue_size
        self._send_timeout = send_timeout
        self._max_drops = max_drops
        self._connections: dict[str, dict[WebSocket, ClientSession]] = defaultdict(dict)
        self._history: dict[str, deque[dict[str, Any]]] = defaultdict(lambda: deque(maxlen=history_size))
        self._lock = asyncio.Lock()
        self._seq = 0
        self._total_dropped = 0

    @property
    def current_seq(self) -> int:
        return self._seq

    async def _sender_loop(self, session: ClientSession) -> None:
        try:
            while not session.closed:
                message = await session.queue.get()
                if session.closed:
                    break
                try:
                    await asyncio.wait_for(
                        session.websocket.send_json(message),
                        timeout=session.send_timeout,
                    )
                except (TimeoutError, RuntimeError, ConnectionError, OSError) as exc:
                    logger.debug("websocket send failed/timed out on channel=%s: %s", session.channel, exc)
                    break
        except asyncio.CancelledError:
            return
        finally:
            await self.disconnect(session.websocket, session.channel)

    async def connect(self, websocket: WebSocket, channel: str) -> ClientSession:
        await websocket.accept()
        session = ClientSession(
            websocket=websocket,
            channel=channel,
            queue=asyncio.Queue(maxsize=self._max_queue_size),
            send_timeout=self._send_timeout,
            max_drops=self._max_drops,
        )
        session.sender_task = asyncio.create_task(self._sender_loop(session))
        async with self._lock:
            self._connections[channel][websocket] = session
        return session

    async def disconnect(self, websocket: WebSocket, channel: str) -> None:
        async with self._lock:
            session = self._connections[channel].pop(websocket, None)
        if session is None:
            return
        session.closed = True
        current = None
        try:
            current = asyncio.current_task()
        except RuntimeError:
            current = None
        if session.sender_task and session.sender_task is not current and not session.sender_task.done():
            session.sender_task.cancel()
        try:
            await websocket.close(code=1000)
        except (RuntimeError, ConnectionError, OSError) as exc:
            logger.debug("websocket close ignored on channel=%s: %s", channel, exc)

    def _evict_later(self, session: ClientSession) -> None:
        if session.closed:
            return
        session.closed = True
        try:
            loop = asyncio.get_running_loop()
            loop.create_task(self.disconnect(session.websocket, session.channel))
        except RuntimeError:
            self._connections[session.channel].pop(session.websocket, None)

    def publish(
        self,
        channel: str,
        msg_type: WSMessageType | str,
        payload: dict[str, Any] | BaseModel,
    ) -> dict[str, Any]:
        """Synchronously enqueue a typed, versioned envelope without awaiting network I/O."""
        self._seq += 1
        envelope = build_envelope(msg_type, payload, self._seq)
        self._history[channel].append(envelope)

        sessions = list(self._connections[channel].values())
        for session in sessions:
            if session.closed:
                continue
            try:
                session.queue.put_nowait(envelope)
            except asyncio.QueueFull:
                # Drop oldest buffered frame so queue memory stays strictly bounded.
                try:
                    session.queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                session.dropped_messages += 1
                self._total_dropped += 1
                if session.dropped_messages >= session.max_drops:
                    logger.warning(
                        "evicting slow websocket client on channel=%s after %d dropped messages",
                        channel,
                        session.dropped_messages,
                    )
                    self._evict_later(session)
                    continue
                try:
                    session.queue.put_nowait(envelope)
                except asyncio.QueueFull:
                    pass
        return envelope

    def enqueue_direct(
        self,
        websocket: WebSocket,
        channel: str,
        msg_type: WSMessageType | str,
        payload: dict[str, Any] | BaseModel,
    ) -> dict[str, Any] | None:
        session = self._connections[channel].get(websocket)
        if session is None or session.closed:
            return None
        envelope = build_envelope(msg_type, payload, self._seq)
        try:
            session.queue.put_nowait(envelope)
        except asyncio.QueueFull:
            try:
                session.queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
            try:
                session.queue.put_nowait(envelope)
            except asyncio.QueueFull:
                return None
        return envelope

    def replay_since(self, channel: str, since_seq: int) -> list[dict[str, Any]]:
        if since_seq < 0:
            return []
        return [item for item in self._history[channel] if item["seq"] > since_seq]

    async def broadcast(self, channel: str, message: dict[str, Any]) -> None:
        """Backward-compatible wrapper around non-blocking publish."""
        msg_type = str(message.get("type", "event.processed"))
        payload = message.get("payload") if isinstance(message.get("payload"), dict) else message
        self.publish(channel, msg_type, payload)

    def stats(self, channel: str = "live") -> dict[str, int]:
        return {
            "connections": len(self._connections[channel]),
            "seq": self._seq,
            "total_dropped": self._total_dropped,
        }


manager = ConnectionManager()
