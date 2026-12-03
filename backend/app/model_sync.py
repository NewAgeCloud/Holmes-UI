from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
from pathlib import Path
from typing import Any

import httpx

from . import config
from .config import COPILOT_HEADERS, atomic_yaml, read_yaml

LOGGER = logging.getLogger(__name__)
COPILOT_MODELS_URL = "https://api.githubcopilot.com/models"
SYNC_MANIFEST = config.APP_HOME / "copilot-models.yaml"
SYNC_INTERVAL_SECONDS = 24 * 60 * 60
_sync_lock = asyncio.Lock()


def _model_ids(payload: Any) -> list[str]:
    if isinstance(payload, dict):
        entries = payload.get("data", payload.get("models", []))
        if isinstance(entries, dict):
            entries = entries.get("data", entries.get("models", []))
    else:
        entries = payload
    if not isinstance(entries, list):
        return []

    model_ids: set[str] = set()
    for entry in entries:
        if isinstance(entry, str):
            model_id = entry
        elif isinstance(entry, dict):
            model_id = entry.get("id") or entry.get("model") or entry.get("name")
        else:
            continue
        if not isinstance(model_id, str):
            continue
        model_id = model_id.strip()
        if model_id.startswith("github_copilot/"):
            model_id = model_id.removeprefix("github_copilot/")
        if model_id and not any(character.isspace() for character in model_id):
            model_ids.add(model_id)
    return sorted(model_ids)


def _model_entry(model_name: str) -> dict[str, Any]:
    return {"model": model_name, "extra_headers": dict(COPILOT_HEADERS)}


def _normalize_legacy_models(model_data: dict[str, Any]) -> dict[str, Any]:
    entries = model_data.pop("model_list", None)
    if not isinstance(entries, list):
        return model_data
    for item in entries:
        if not isinstance(item, dict) or not item.get("model_name"):
            continue
        model_name = str(item["model_name"])
        params = item.get("litellm_params", {})
        model_data.setdefault(model_name, params if isinstance(params, dict) else {})
    return model_data


async def _holmes_has_models(client: httpx.AsyncClient, expected_models: set[str]) -> bool:
    try:
        response = await client.get(f"{config.holmes_base_url()}/api/model")
        response.raise_for_status()
        available: Any = response.json().get("model_name", [])
        if isinstance(available, str):
            available = json.loads(available)
        if not isinstance(available, list):
            return False
        active_models = {str(model) for model in available}
        return expected_models.issubset(active_models)
    except (httpx.HTTPError, ValueError, TypeError) as error:
        LOGGER.warning("Could not verify the active Holmes model registry: %s", error)
        return False


async def _reload_holmes_models(client: httpx.AsyncClient, expected_models: set[str]) -> bool:
    try:
        response = await client.post(f"{config.holmes_base_url()}/api/admin/reload/models")
        if response.status_code != 404:
            response.raise_for_status()
            return True
    except httpx.HTTPStatusError as error:
        LOGGER.warning("Copilot model registry reload failed: %s", error)
        return False
    except (httpx.ConnectError, httpx.ConnectTimeout) as error:
        LOGGER.warning("Holmes was unavailable during model reload: %s", error)
        return _restart_managed_holmes()
    except httpx.HTTPError as error:
        LOGGER.warning("Copilot models were written, but Holmes reload failed: %s", error)
        return False

    try:
        response = await client.post(f"{config.holmes_base_url()}/api/admin/reload")
        if response.status_code != 404:
            response.raise_for_status()
            return True
    except httpx.HTTPError as error:
        LOGGER.warning("Holmes global reload failed: %s", error)
        return False

    if await _holmes_has_models(client, expected_models):
        LOGGER.info("Holmes already has all %d Copilot models loaded", len(expected_models))
        return True
    return _restart_managed_holmes()


def _restart_managed_holmes() -> bool:
    pid_file = os.getenv("HOLMES_PID_FILE")
    if pid_file:
        try:
            process_id = int(Path(pid_file).read_text(encoding="utf-8").strip())
            os.kill(process_id, signal.SIGTERM)
            LOGGER.info("Requested a supervised Holmes restart to load Copilot models")
            return True
        except (OSError, ValueError) as error:
            LOGGER.warning("Could not request a supervised Holmes restart: %s", error)
            return False

    LOGGER.warning(
        "Holmes has no model-reload endpoint and no supervised PID; model_list.yaml was saved, "
        "but the running Holmes process must be restarted manually"
    )
    return False


async def sync_copilot_models(transport: httpx.AsyncBaseTransport | None = None) -> dict[str, Any]:
    async with _sync_lock:
        oauth_token_path = config.LITELLM_HOME / "oauth-token"
        access_token_path = config.LITELLM_HOME / "access-token"
        token_path = oauth_token_path if oauth_token_path.is_file() else access_token_path
        if not token_path.is_file():
            return {"status": "skipped", "reason": "GitHub Copilot is not connected", "count": 0}

        token = token_path.read_text(encoding="utf-8").strip()
        if not token:
            return {"status": "skipped", "reason": "GitHub Copilot token is empty", "count": 0}

        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=5, read=20, write=10, pool=5),
            transport=transport,
        ) as client:
            try:
                response = await client.get(
                    COPILOT_MODELS_URL,
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/json",
                        **COPILOT_HEADERS,
                    },
                )
                response.raise_for_status()
                model_ids = _model_ids(response.json())
            except (httpx.HTTPError, ValueError) as error:
                LOGGER.warning("Could not retrieve GitHub Copilot models: %s", error)
                return {"status": "failed", "reason": "GitHub Copilot model discovery failed", "count": 0}

            if not model_ids:
                LOGGER.warning("GitHub Copilot returned an empty model catalog; keeping the existing model list")
                return {"status": "empty", "count": 0}

            model_data = _normalize_legacy_models(read_yaml(config.HOLMES_HOME / "model_list.yaml", {}))
            original_model_data = {key: value.copy() if isinstance(value, dict) else value for key, value in model_data.items()}
            manifest = read_yaml(SYNC_MANIFEST, {})
            previously_managed = manifest.get("models", [])
            if not isinstance(previously_managed, list):
                previously_managed = []
            previously_managed = [name for name in previously_managed if isinstance(name, str)]
            pending_reload = bool(manifest.get("pending_reload")) or (
                "pending_reload" not in manifest and bool(previously_managed)
            )

            copilot_names = {f"github_copilot/{model_id}" for model_id in model_ids}
            stale_names = set(previously_managed) - copilot_names
            for stale_name in stale_names:
                stale_entry = model_data.get(stale_name)
                if stale_entry == _model_entry(stale_name):
                    model_data.pop(stale_name, None)

            managed_names = set(previously_managed) & copilot_names
            for model_name in sorted(copilot_names):
                if model_name not in model_data:
                    model_data[model_name] = _model_entry(model_name)
                    managed_names.add(model_name)
                    continue
                entry = model_data[model_name]
                if not isinstance(entry, dict):
                    entry = {"model": model_name}
                    model_data[model_name] = entry
                entry.setdefault("model", model_name)
                headers = entry.get("extra_headers")
                if not isinstance(headers, dict):
                    headers = {}
                entry["extra_headers"] = {**headers, **COPILOT_HEADERS}

            model_list_changed = model_data != original_model_data
            if model_list_changed:
                atomic_yaml(config.HOLMES_HOME / "model_list.yaml", model_data)
            if managed_names != set(previously_managed):
                atomic_yaml(
                    SYNC_MANIFEST,
                    {"models": sorted(managed_names), "pending_reload": pending_reload},
                )

            holmes_config = read_yaml(config.HOLMES_HOME / "config.yaml", {})
            original_holmes_config = dict(holmes_config)
            selected_model = holmes_config.get("model")
            if not selected_model:
                holmes_config["model"] = sorted(copilot_names)[0]
            elif (
                isinstance(selected_model, str)
                and selected_model.startswith("github_copilot/")
                and selected_model not in copilot_names
            ):
                holmes_config["model"] = sorted(copilot_names)[0]
            elif selected_model in stale_names:
                remaining = sorted(
                    name for name, entry in model_data.items()
                    if name not in stale_names and isinstance(entry, dict)
                )
                holmes_config["model"] = remaining[0] if remaining else sorted(copilot_names)[0]
            config_changed = holmes_config != original_holmes_config
            if config_changed:
                atomic_yaml(config.HOLMES_HOME / "config.yaml", holmes_config)

            changed = model_list_changed or config_changed
            needs_reload = changed or pending_reload
            if needs_reload:
                atomic_yaml(
                    SYNC_MANIFEST,
                    {"models": sorted(managed_names), "pending_reload": True},
                )
                reloaded = await _reload_holmes_models(client, copilot_names)
                if reloaded:
                    atomic_yaml(
                        SYNC_MANIFEST,
                        {"models": sorted(managed_names), "pending_reload": False},
                    )
            else:
                reloaded = False
            LOGGER.info(
                "GitHub Copilot model sync complete: %d models, changed=%s, Holmes reloaded=%s",
                len(copilot_names),
                changed,
                reloaded,
            )
            return {
                "status": "synced",
                "count": len(copilot_names),
                "models": sorted(copilot_names),
                "changed": changed,
                "holmes_reloaded": reloaded,
            }


async def copilot_model_sync_loop() -> None:
    while True:
        await asyncio.sleep(SYNC_INTERVAL_SECONDS)
        try:
            await sync_copilot_models()
        except asyncio.CancelledError:
            raise
        except Exception:
            LOGGER.exception("Unexpected error while synchronizing GitHub Copilot models")
