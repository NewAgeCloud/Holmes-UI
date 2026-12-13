from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from . import config

router = APIRouter(prefix="/api/alerts", tags=["alerts"])
_cache_lock = asyncio.Lock()
_cache_key: tuple[Any, ...] | None = None
_cache_expires = 0.0
_cache_results: list[dict[str, Any]] = []


def _organizations() -> list[dict[str, str]]:
    configured_path = os.getenv("HOLMES_UI_GRAFANA_CONFIG")
    path = Path(configured_path).expanduser() if configured_path else config.APP_HOME / "grafana.json"
    if not configured_path and not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        entries = payload["organizations"]
        if not isinstance(entries, list):
            raise ValueError("organizations must be a list")
        organizations = []
        seen = set()
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError("invalid organization")
            identifier, url, token_env = (entry.get(key) for key in ("id", "grafana_url", "token_env"))
            if not all(isinstance(value, str) and value.strip() for value in (identifier, url, token_env)):
                raise ValueError("missing organization fields")
            identifier, url, token_env = identifier.strip(), url.strip().rstrip("/"), token_env.strip()
            parsed = urlsplit(url)
            if (identifier in seen or parsed.scheme not in ("http", "https") or not parsed.hostname
                    or parsed.username or parsed.password or parsed.query or parsed.fragment):
                raise ValueError("invalid organization URL or duplicate id")
            parsed.port
            seen.add(identifier)
            organizations.append({"id": identifier, "grafana_url": url, "token_env": token_env})
        return organizations
    except (OSError, UnicodeError, json.JSONDecodeError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=503, detail="Invalid or unreadable Grafana configuration")


async def _fetch_organization(client: httpx.AsyncClient, organization: dict[str, str], semaphore: asyncio.Semaphore) -> dict[str, Any]:
    identifier = organization["id"]
    token = os.getenv(organization["token_env"], "").strip()
    if not token:
        return {"id": identifier, "status": "error", "error": "missing_token", "alerts": []}
    try:
        async with semaphore:
            response = await client.get(
                f'{organization["grafana_url"]}/api/alertmanager/grafana/api/v2/alerts',
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            )
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, list):
            raise ValueError("invalid alert response")
        alerts = []
        for alert in payload:
            if not isinstance(alert, dict) or not isinstance(alert.get("labels"), dict):
                raise ValueError("invalid alert")
            status = alert.get("status")
            annotations = alert.get("annotations", {})
            if (not isinstance(status, dict) or not isinstance(status.get("state"), str)
                    or not isinstance(annotations, dict)
                    or not all(isinstance(key, str) and isinstance(value, str) for key, value in alert["labels"].items())
                    or not all(isinstance(key, str) and isinstance(value, str) for key, value in annotations.items())):
                raise ValueError("invalid alert fields")
            if status["state"] not in ("active", "suppressed", "unprocessed"):
                continue
            alerts.append({
                "fingerprint": alert.get("fingerprint") if isinstance(alert.get("fingerprint"), str) else "",
                "labels": alert["labels"],
                "annotations": annotations,
                "startsAt": alert.get("startsAt") if isinstance(alert.get("startsAt"), str) else None,
                "status": {"state": status["state"]},
            })
        return {"id": identifier, "status": "ok", "alerts": alerts}
    except httpx.HTTPStatusError as exc:
        return {"id": identifier, "status": "error", "error": f"http_{exc.response.status_code}", "alerts": []}
    except (httpx.HTTPError, OSError, ValueError):
        return {"id": identifier, "status": "error", "error": "unavailable", "alerts": []}


@router.get("")
async def list_alerts(refresh: bool = False) -> JSONResponse:
    global _cache_key, _cache_expires, _cache_results
    organizations = _organizations()
    key = tuple((item["id"], item["grafana_url"], item["token_env"],
                 hashlib.sha256(os.getenv(item["token_env"], "").encode()).digest()) for item in organizations)
    async with _cache_lock:
        if refresh or key != _cache_key or time.monotonic() >= _cache_expires:
            async with httpx.AsyncClient(timeout=httpx.Timeout(10, connect=5), follow_redirects=False) as client:
                semaphore = asyncio.Semaphore(8)
                _cache_results = await asyncio.gather(*(_fetch_organization(client, organization, semaphore) for organization in organizations))
            _cache_key = key
            _cache_expires = time.monotonic() + 30
        return JSONResponse({"organizations": _cache_results}, headers={"Cache-Control": "no-store"})