from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import yaml

HOME = Path.home()
APP_HOME = Path(os.getenv("HOLMES_UI_HOME", HOME / ".holmes-ui"))
HOLMES_HOME = Path(os.getenv("HOLMES_HOME", HOME / ".holmes"))
SYSTEM_PROMPTS_DIR = Path(os.getenv("HOLMES_SYSTEM_PROMPTS_DIR", HOLMES_HOME / "prompts" / "system")).expanduser()
CONTEXTS_DIR = Path(os.getenv("HOLMES_CONTEXTS_DIR", HOLMES_HOME / "prompts" / "contexts")).expanduser()
SHOW_PROMPTS = os.getenv("HOLMES_UI_SHOW_PROMPTS", "true").strip().lower() not in ("0", "false", "no", "off")
LITELLM_HOME = Path(os.getenv("LITELLM_HOME", HOME / ".config" / "litellm" / "github_copilot"))
DB_PATH = Path(os.getenv("HOLMES_UI_DB", APP_HOME / "history.db"))
APP_SETTINGS_PATH = APP_HOME / "settings.yaml"
HOLMES_URL = os.getenv("HOLMES_URL", "http://127.0.0.1:5050")
DEFAULT_MODEL = os.getenv("HOLMES_MODEL", "github_copilot/claude-sonnet-4.5")
GITHUB_CLIENT_ID = "Iv1.b507a08c87ecfe98"

COPILOT_HEADERS = {
    "Editor-Version": "vscode/1.96.0",
    "Editor-Plugin-Version": "copilot-chat/0.24.0",
    "Copilot-Integration-Id": "vscode-chat",
    "User-Agent": "GithubCopilot/1.155.0",
}


def ensure_directories() -> None:
    for directory in (APP_HOME, HOLMES_HOME, LITELLM_HOME):
        directory.mkdir(parents=True, exist_ok=True)


def atomic_yaml(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent, text=True)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            yaml.safe_dump(data, stream, sort_keys=False, allow_unicode=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def read_yaml(path: Path, fallback: dict[str, Any]) -> dict[str, Any]:
    if not path.exists():
        return fallback
    with path.open(encoding="utf-8") as stream:
        value = yaml.safe_load(stream)
    return value if isinstance(value, dict) else fallback


def holmes_base_url() -> str:
    app_settings = read_yaml(APP_SETTINGS_PATH, {})
    return str(app_settings.get("holmes_url", HOLMES_URL)).strip().rstrip("/")


def default_settings() -> dict[str, Any]:
    config = read_yaml(HOLMES_HOME / "config.yaml", {})
    model_data = read_yaml(HOLMES_HOME / "model_list.yaml", {})
    configured_model = config.get("model")
    model_entries = model_data.get("model_list")
    if isinstance(model_entries, list):
        models = [
            str(item["model_name"])
            for item in model_entries
            if isinstance(item, dict) and item.get("model_name")
        ]
    else:
        models = [str(name) for name, value in model_data.items() if isinstance(value, dict)]
    model = configured_model or DEFAULT_MODEL
    if not configured_model and models:
        model = models[0]
    mcp_servers = config.get("mcp_servers", {})
    server_list: list[dict[str, str]] = []
    if isinstance(mcp_servers, dict):
        for name, entry in mcp_servers.items():
            if not isinstance(entry, dict):
                continue
            server_config = entry.get("config", {})
            if not isinstance(server_config, dict):
                server_config = {}
            url_value = server_config.get("url", entry.get("url", ""))
            command = server_config.get("command", entry.get("command", ""))
            url = ""
            if isinstance(url_value, str) and url_value:
                try:
                    parsed = urlsplit(url_value)
                    if parsed.scheme and parsed.hostname:
                        host = parsed.hostname
                        if parsed.port:
                            host = f"{host}:{parsed.port}"
                        url = urlunsplit((parsed.scheme, host, parsed.path, "", ""))
                    else:
                        url = url_value
                except ValueError:
                    url = ""
            mode = server_config.get("mode", entry.get("mode", "stdio" if command else "unknown"))
            server_list.append({
                "name": str(name),
                "description": str(entry.get("description", "")),
                "url": url or (f"stdio: {command}" if command else ""),
                "mode": str(mode),
            })
    toolsets = config.get("toolsets", {})
    toolset_list: list[dict[str, Any]] = []
    if isinstance(toolsets, dict):
        for name, entry in toolsets.items():
            if not isinstance(entry, dict):
                continue
            enabled = entry.get("enabled")
            toolset_list.append({
                "name": str(name),
                "enabled": enabled if isinstance(enabled, bool) else None,
            })
    return {
        "model": str(model),
        "show_prompts": SHOW_PROMPTS,
        "models": sorted(set(models + ([str(configured_model)] if configured_model else []))),
        "holmes_url": holmes_base_url(),
        "mcp_servers": sorted(server_list, key=lambda server: server["name"].lower()),
        "toolsets": sorted(toolset_list, key=lambda toolset: toolset["name"].lower()),
    }


def save_settings(settings: dict[str, Any]) -> None:
    model = settings["model"].strip()
    holmes_url = settings["holmes_url"].strip().rstrip("/")
    holmes_config = read_yaml(HOLMES_HOME / "config.yaml", {})
    if holmes_config.get("model") != model:
        holmes_config["model"] = model
        atomic_yaml(HOLMES_HOME / "config.yaml", holmes_config)
    model_data = read_yaml(HOLMES_HOME / "model_list.yaml", {})
    original_model_data = {
        key: value.copy() if isinstance(value, dict) else value
        for key, value in model_data.items()
    }
    legacy_entries = model_data.pop("model_list", None)
    if isinstance(legacy_entries, list):
        for item in legacy_entries:
            if not isinstance(item, dict) or not item.get("model_name"):
                continue
            name = str(item["model_name"])
            params = item.get("litellm_params", {})
            model_data.setdefault(name, params if isinstance(params, dict) else {})
    model_data.setdefault(model, {"model": model})
    for entry in model_data.values():
        if not isinstance(entry, dict):
            continue
        if str(entry.get("model", "")).startswith("github_copilot/"):
            existing_headers = entry.get("extra_headers")
            if not isinstance(existing_headers, dict):
                existing_headers = {}
            entry["extra_headers"] = {**existing_headers, **COPILOT_HEADERS}
    if model_data != original_model_data:
        atomic_yaml(HOLMES_HOME / "model_list.yaml", model_data)
    atomic_yaml(APP_SETTINGS_PATH, {"holmes_url": holmes_url})
