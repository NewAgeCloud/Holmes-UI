from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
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


def _organizations() -> list[dict[str, Any]]:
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
            datasource_uids = entry.get("alertmanager_datasource_uids", [])
            discover_alertmanagers = "alertmanager_datasource_uids" not in entry
            include_grafana = entry.get("include_grafana_alertmanager", True)
            if (not isinstance(include_grafana, bool) or not isinstance(datasource_uids, list)
                    or not all(isinstance(uid, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,40}", uid) for uid in datasource_uids)
                    or len(set(datasource_uids)) != len(datasource_uids)
                    or (not include_grafana and not datasource_uids and not discover_alertmanagers)):
                raise ValueError("invalid alertmanager sources")
            seen.add(identifier)
            organizations.append({"id": identifier, "grafana_url": url, "token_env": token_env,
                                  "include_grafana_alertmanager": include_grafana,
                                  "discover_alertmanagers": discover_alertmanagers,
                                  "alertmanager_datasource_uids": datasource_uids})
        return organizations
    except (OSError, UnicodeError, json.JSONDecodeError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=503, detail="Invalid or unreadable Grafana configuration")


async def _fetch_source(client: httpx.AsyncClient, url: str, token: str, source: str, semaphore: asyncio.Semaphore, fallback_url: str | None = None) -> dict[str, Any]:
    if not token:
        return {"id": source, "status": "error", "error": "missing_token", "alerts": []}
    try:
        async with semaphore:
            response = await client.get(
                url,
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            )
            if response.status_code == 404 and fallback_url:
                response = await client.get(
                    fallback_url,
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
                "source": source,
            })
        return {"id": source, "status": "ok", "alerts": alerts}
    except httpx.HTTPStatusError as exc:
        return {"id": source, "status": "error", "error": f"http_{exc.response.status_code}", "alerts": []}
    except (httpx.HTTPError, OSError, ValueError):
        return {"id": source, "status": "error", "error": "unavailable", "alerts": []}


async def _discover_alertmanagers(client: httpx.AsyncClient, base: str, token: str, semaphore: asyncio.Semaphore) -> tuple[list[str], str | None]:
    if not token:
        return [], "missing_token"
    try:
        async with semaphore:
            response = await client.get(f"{base}/api/datasources", headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, list):
            raise ValueError("invalid datasource response")
        uids = set()
        for datasource in payload:
            if not isinstance(datasource, dict):
                raise ValueError("invalid datasource")
            if datasource.get("type") != "alertmanager":
                continue
            uid = datasource.get("uid")
            if not isinstance(uid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", uid):
                raise ValueError("invalid alertmanager datasource uid")
            uids.add(uid)
        return sorted(uids), None
    except httpx.HTTPStatusError as exc:
        return [], f"http_{exc.response.status_code}"
    except (httpx.HTTPError, OSError, ValueError):
        return [], "unavailable"


async def _fetch_organization(client: httpx.AsyncClient, organization: dict[str, Any], semaphore: asyncio.Semaphore) -> dict[str, Any]:
    token = os.getenv(organization["token_env"], "").strip()
    base = organization["grafana_url"]
    sources = []
    discovery_error = None
    datasource_uids = organization.get("alertmanager_datasource_uids", [])
    if organization.get("discover_alertmanagers", False):
        datasource_uids, discovery_error = await _discover_alertmanagers(client, base, token, semaphore)
    if organization.get("include_grafana_alertmanager", True):
        sources.append(("grafana", f"{base}/api/alertmanager/grafana/api/v2/alerts", None))
    for uid in datasource_uids:
        proxy_url = f"{base}/api/datasources/proxy/uid/{uid}/api/v2/alerts"
        source_url = proxy_url if uid == "grafana" else f"{base}/api/alertmanager/{uid}/api/v2/alerts"
        sources.append((f"datasource:{uid}", source_url, None if uid == "grafana" else proxy_url))
    results = await asyncio.gather(*(_fetch_source(client, url, token, source, semaphore, fallback) for source, url, fallback in sources))
    if discovery_error:
        results.append({"id": "datasource-discovery", "status": "error", "error": discovery_error, "alerts": []})
    elif not results:
        results.append({"id": "datasource-discovery", "status": "error", "error": "no_sources", "alerts": []})
    successful = sum(result["status"] == "ok" for result in results)
    status = "ok" if successful == len(results) else "partial" if successful else "error"
    source_statuses = [{key: value for key, value in result.items() if key != "alerts"} for result in results]
    if organization.get("discover_alertmanagers", False) and not discovery_error and sources:
        source_statuses.append({"id": "datasource-discovery", "status": "ok", "count": len(datasource_uids)})
    response = {
        "id": organization["id"],
        "status": status,
        "alerts": [alert for result in results for alert in result["alerts"]],
        "sources": source_statuses,
    }
    if status == "error" and results:
        response["error"] = results[0]["error"]
    return response


@router.get("")
async def list_alerts(refresh: bool = False) -> JSONResponse:
    global _cache_key, _cache_expires, _cache_results
    organizations = _organizations()
    key = tuple((item["id"], item["grafana_url"], item["token_env"], item.get("include_grafana_alertmanager", True),
                 item.get("discover_alertmanagers", False),
                 tuple(item.get("alertmanager_datasource_uids", [])),
                 hashlib.sha256(os.getenv(item["token_env"], "").encode()).digest()) for item in organizations)
    async with _cache_lock:
        if refresh or key != _cache_key or time.monotonic() >= _cache_expires:
            async with httpx.AsyncClient(timeout=httpx.Timeout(10, connect=5), follow_redirects=False) as client:
                semaphore = asyncio.Semaphore(8)
                _cache_results = await asyncio.gather(*(_fetch_organization(client, organization, semaphore) for organization in organizations))
            _cache_key = key
            _cache_expires = time.monotonic() + 30
        return JSONResponse({"organizations": _cache_results}, headers={"Cache-Control": "no-store"})