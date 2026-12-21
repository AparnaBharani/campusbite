from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from payments import load_local_env

log = logging.getLogger("campusbite.redis")

_redis_client: Any = None
_redis_error: str | None = None
_MEM_CACHE: dict[str, tuple[float, str]] = {}
_MEM_RATE_LIMITS: dict[str, tuple[int, float]] = {}
_LOCAL_LOCKS: dict[str, asyncio.Lock] = {}


def get_redis_url() -> str | None:
    local_env = load_local_env()
    url = (os.environ.get("REDIS_URL") or local_env.get("REDIS_URL") or "").strip()
    return url or None


def init_redis(redis_url: str | None = None) -> bool:
    global _redis_client, _redis_error
    url = redis_url if redis_url is not None else get_redis_url()
    if not url:
        _redis_client = None
        _redis_error = "REDIS_URL not configured"
        return False
    try:
        import redis.asyncio as aioredis

        client = aioredis.from_url(url, decode_responses=True, socket_connect_timeout=2.0, socket_timeout=2.0)
        _redis_client = client
        _redis_error = None
        log.info("Redis client configured (%s)", url)
        return True
    except Exception as exc:
        _redis_client = None
        _redis_error = str(exc)
        log.warning("Redis unavailable; using local in-memory cache/limits: %s", exc)
        return False


async def verify_redis_connection() -> bool:
    global _redis_client, _redis_error
    if _redis_client is None:
        return False
    try:
        await _redis_client.ping()
        _redis_error = None
        return True
    except Exception as exc:
        _redis_error = str(exc)
        log.warning("Redis ping failed; falling back to in-memory cache/limits: %s", exc)
        try:
            await _redis_client.aclose()
        except Exception:
            pass
        _redis_client = None
        return False


async def close_redis() -> None:
    global _redis_client
    if _redis_client is not None:
        try:
            await _redis_client.aclose()
        except Exception:
            pass
        _redis_client = None


def redis_status() -> dict[str, Any]:
    return {
        "backend": "redis" if _redis_client is not None else "memory",
        "connected": _redis_client is not None,
        "error": _redis_error,
    }


async def cache_get(key: str) -> Any | None:
    full_key = f"campus-connect:{key}"
    if _redis_client is not None:
        try:
            raw = await _redis_client.get(full_key)
            return json.loads(raw) if raw else None
        except Exception as exc:
            log.debug("Redis get fallback for %s: %s", key, exc)
    entry = _MEM_CACHE.get(full_key)
    if not entry:
        return None
    expires_at, raw = entry
    if time.monotonic() >= expires_at:
        _MEM_CACHE.pop(full_key, None)
        return None
    return json.loads(raw)


async def cache_set(key: str, value: Any, ttl_seconds: int) -> None:
    full_key = f"campus-connect:{key}"
    raw = json.dumps(value)
    if _redis_client is not None:
        try:
            await _redis_client.set(full_key, raw, ex=ttl_seconds)
            return
        except Exception as exc:
            log.debug("Redis set fallback for %s: %s", key, exc)
    _MEM_CACHE[full_key] = (time.monotonic() + ttl_seconds, raw)


async def cache_delete_prefix(prefix: str) -> None:
    full_prefix = f"campus-connect:{prefix}"
    if _redis_client is not None:
        try:
            keys = [k async for k in _redis_client.scan_iter(match=f"{full_prefix}*", count=100)]
            if keys:
                await _redis_client.delete(*keys)
        except Exception as exc:
            log.debug("Redis delete prefix fallback for %s: %s", prefix, exc)
    for k in [k for k in _MEM_CACHE if k.startswith(full_prefix)]:
        _MEM_CACHE.pop(k, None)


async def enforce_rate_limit(key: str, limit: int, window_seconds: int) -> bool:
    full_key = f"campus-connect:ratelimit:{key}"
    if _redis_client is not None:
        try:
            pipe = _redis_client.pipeline()
            pipe.incr(full_key)
            pipe.expire(full_key, window_seconds, nx=True)
            count, _ = await pipe.execute()
            return int(count) <= limit
        except Exception as exc:
            log.debug("Redis rate limit fallback for %s: %s", key, exc)
    now = time.monotonic()
    count, expires_at = _MEM_RATE_LIMITS.get(full_key, (0, 0.0))
    if now >= expires_at:
        _MEM_RATE_LIMITS[full_key] = (1, now + window_seconds)
        return True
    next_count = count + 1
    _MEM_RATE_LIMITS[full_key] = (next_count, expires_at)
    return next_count <= limit


@asynccontextmanager
async def distributed_lock(name: str, ttl_seconds: int = 10) -> AsyncIterator[bool]:
    """Coordinate multi-worker dispatch via Redis SET NX EX, with local asyncio fallback."""
    lock = _LOCAL_LOCKS.setdefault(name, asyncio.Lock())
    async with lock:
        if _redis_client is None:
            yield True
            return
        lock_key = f"campus-connect:lock:{name}"
        token = f"{os.getpid()}:{time.monotonic()}"
        acquired = False
        try:
            acquired = bool(await _redis_client.set(lock_key, token, nx=True, ex=ttl_seconds))
        except Exception:
            acquired = True
        try:
            yield acquired
        finally:
            if acquired:
                try:
                    current = await _redis_client.get(lock_key)
                    if current == token:
                        await _redis_client.delete(lock_key)
                except Exception:
                    pass


async def publish_dispatch_event(event: dict[str, Any]) -> None:
    if _redis_client is not None:
        try:
            await _redis_client.publish("campus-connect:dispatch:events", json.dumps(event))
        except Exception:
            pass


WORKER_ID = f"{os.getpid()}-{int(time.time() * 1000)}"
_CALL_CHANNEL = "campus-connect:calls:signals"
_call_sub_task: asyncio.Task[None] | None = None


async def publish_call_signal(envelope: dict[str, Any]) -> None:
    if _redis_client is not None:
        try:
            await _redis_client.publish(_CALL_CHANNEL, json.dumps({**envelope, "_worker": WORKER_ID}))
        except Exception:
            pass


async def start_call_signal_listener(handler: Any) -> None:
    global _call_sub_task
    if _redis_client is None or _call_sub_task is not None:
        return

    async def _listen() -> None:
        pubsub = None
        try:
            pubsub = _redis_client.pubsub()
            await pubsub.subscribe(_CALL_CHANNEL)
            async for item in pubsub.listen():
                if not isinstance(item, dict) or item.get("type") != "message":
                    continue
                raw = item.get("data")
                if not isinstance(raw, str):
                    continue
                data = json.loads(raw)
                if data.get("_worker") == WORKER_ID:
                    continue
                await handler(data)
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            log.debug("Redis call pub/sub listener stopped: %s", exc)
        finally:
            if pubsub is not None:
                try:
                    await pubsub.unsubscribe(_CALL_CHANNEL)
                    await pubsub.aclose()
                except Exception:
                    pass

    _call_sub_task = asyncio.create_task(_listen(), name="campus-call-signal-sub")


async def stop_call_signal_listener() -> None:
    global _call_sub_task
    if _call_sub_task is not None:
        _call_sub_task.cancel()
        try:
            await _call_sub_task
        except asyncio.CancelledError:
            pass
        _call_sub_task = None
