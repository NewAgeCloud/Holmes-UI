from __future__ import annotations

import asyncio
import json
import os
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .config import COPILOT_HEADERS, GITHUB_CLIENT_ID, LITELLM_HOME

router = APIRouter(prefix="/api/auth/copilot", tags=["copilot"])
DEVICE_URL = "https://github.com/login/device/code"
TOKEN_URL = "https://github.com/login/oauth/access_token"
COPILOT_USER_URL = "https://api.github.com/copilot_internal/user"
COPILOT_TOKEN_URL = "https://api.github.com/copilot_internal/v2/token"
_devices: dict[str, dict[str, Any]] = {}


class PollRequest(BaseModel):
    device_code: str


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent, text=True)
    try:
        os.fchmod(handle, 0o600)
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent, text=True)
    try:
        os.fchmod(handle, 0o600)
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, separators=(",", ":"))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _copilot_api_base(value: Any) -> str:
    if isinstance(value, str):
        try:
            parsed = urlsplit(value)
            if (
                parsed.scheme == "https"
                and parsed.hostname == "api.githubcopilot.com"
                and not parsed.username
                and not parsed.password
                and parsed.port in (None, 443)
            ):
                return "https://api.githubcopilot.com"
        except ValueError:
            pass
    return "https://api.githubcopilot.com"


async def _fetch_copilot_api_key(oauth_token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15) as client:
        user_response = await client.get(
            COPILOT_USER_URL,
            headers={
                "Authorization": f"token {oauth_token}",
                "Accept": "application/json",
                **COPILOT_HEADERS,
            },
        )
        if user_response.is_error:
            raise HTTPException(status_code=502, detail="Could not verify the GitHub Copilot account")
        user_payload = user_response.json()
        endpoints = user_payload.get("endpoints", {})
        api_base = _copilot_api_base(endpoints.get("api") if isinstance(endpoints, dict) else None)

        response = await client.get(
            COPILOT_TOKEN_URL,
            headers={
                "Authorization": f"token {oauth_token}",
                "Accept": "application/json",
                **COPILOT_HEADERS,
            },
        )
        if response.is_error:
            raise HTTPException(status_code=502, detail="GitHub could not issue a Copilot API token")
        result = response.json()

    token = result.get("token")
    if not isinstance(token, str) or not token:
        raise HTTPException(status_code=502, detail="Copilot returned an invalid API token")
    try:
        expires_at = float(result.get("expires_at", time.time() + 1800))
    except (TypeError, ValueError):
        expires_at = time.time() + 1800
    return {"token": token, "expires_at": expires_at, "endpoints": {"api": api_base}}


def _write_litellm_tokens(oauth_token: str, api_key: dict[str, Any]) -> None:
    LITELLM_HOME.mkdir(parents=True, exist_ok=True)
    _atomic_write(LITELLM_HOME / "access-token", oauth_token)
    _atomic_write(LITELLM_HOME / "oauth-token", oauth_token)
    _atomic_write_json(LITELLM_HOME / "api-key.json", api_key)
    _atomic_write(LITELLM_HOME / "expires-at", str(api_key["expires_at"]))


@router.post("/device-code")
async def request_device_code() -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.post(
            DEVICE_URL,
            data={"client_id": GITHUB_CLIENT_ID, "scope": "read:user"},
            headers={"Accept": "application/json"},
        )
    if response.is_error:
        raise HTTPException(status_code=502, detail="GitHub device authorization is unavailable")
    payload = response.json()
    device_code = payload.get("device_code")
    if not device_code:
        raise HTTPException(status_code=502, detail="GitHub returned an invalid device authorization response")
    interval = int(payload.get("interval", 5))
    expires_in = int(payload.get("expires_in", 900))
    _devices[device_code] = {"interval": interval, "expires_at": time.monotonic() + expires_in}
    return {
        "device_code": device_code,
        "user_code": payload.get("user_code"),
        "verification_uri": payload.get("verification_uri", "https://github.com/login/device"),
        "interval": interval,
        "expires_in": expires_in,
    }


@router.post("/poll")
async def poll_device_code(request: PollRequest) -> dict[str, Any]:
    device = _devices.get(request.device_code)
    if device is None or time.monotonic() >= device["expires_at"]:
        _devices.pop(request.device_code, None)
        return {"status": "expired"}
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.post(
            TOKEN_URL,
            data={
                "client_id": GITHUB_CLIENT_ID,
                "device_code": request.device_code,
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            },
            headers={"Accept": "application/json"},
        )
    payload = response.json()
    error = payload.get("error")
    if error == "authorization_pending":
        return {"status": "pending", "interval": device["interval"]}
    if error == "slow_down":
        device["interval"] += 5
        return {"status": "pending", "interval": device["interval"]}
    if error:
        _devices.pop(request.device_code, None)
        return {"status": "denied" if error == "access_denied" else "expired"}
    if response.is_error or not payload.get("access_token"):
        raise HTTPException(status_code=502, detail="GitHub token exchange failed")

    oauth_token = str(payload["access_token"])
    copilot_api_key = await _fetch_copilot_api_key(oauth_token)
    _write_litellm_tokens(oauth_token, copilot_api_key)
    _devices.pop(request.device_code, None)
    from .model_sync import sync_copilot_models

    model_sync = await sync_copilot_models()
    return {"status": "connected", "model_sync": model_sync}


@router.get("/status")
async def copilot_status() -> dict[str, Any]:
    access_token = LITELLM_HOME / "access-token"
    oauth_token_path = LITELLM_HOME / "oauth-token"
    api_key_path = LITELLM_HOME / "api-key.json"
    if not oauth_token_path.is_file() and not access_token.is_file():
        return {"connected": False}
    oauth_token = (
        oauth_token_path.read_text(encoding="utf-8").strip()
        if oauth_token_path.is_file()
        else access_token.read_text(encoding="utf-8").strip()
    )
    if not oauth_token:
        return {"connected": False}

    try:
        if not access_token.is_file() or access_token.read_text(encoding="utf-8").strip() != oauth_token:
            _atomic_write(access_token, oauth_token)
        if api_key_path.is_file():
            cached = json.loads(api_key_path.read_text(encoding="utf-8"))
            if (
                isinstance(cached, dict)
                and isinstance(cached.get("token"), str)
                and float(cached.get("expires_at", 0)) > time.time() + 60
            ):
                return {"connected": True}
        api_key = await _fetch_copilot_api_key(oauth_token)
        _write_litellm_tokens(oauth_token, api_key)
        return {"connected": True}
    except HTTPException as error:
        return {"connected": False, "expired": error.status_code in (401, 403), "unavailable": True}
    except (httpx.HTTPError, OSError, ValueError) as error:
        return {"connected": False, "unavailable": True}
