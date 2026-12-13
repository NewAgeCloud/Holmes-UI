from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import uuid
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

import aiosqlite
import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from . import config
from .alerts import router as alerts_router
from .copilot import model_context_limit, router as copilot_router
from .database import database
from .models import ChatRequest, RenameRequest, SettingsRequest
from .model_sync import copilot_model_sync_loop, sync_copilot_models

logging.basicConfig(
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)

LOGGER = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    config.ensure_directories()
    await database.initialize()
    try:
        result = await sync_copilot_models()
        LOGGER.info("Startup Copilot model sync: %s", result)
    except Exception:
        LOGGER.exception("Startup GitHub Copilot model sync failed")
    sync_task = asyncio.create_task(copilot_model_sync_loop())
    try:
        yield
    finally:
        sync_task.cancel()
        with suppress(asyncio.CancelledError):
            await sync_task


app = FastAPI(title="HolmesGPT Web UI", version="1.0.0", lifespan=lifespan)
app.include_router(alerts_router)
app.include_router(copilot_router)


def _data(value: str) -> Any:
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return value


def _read_prompt_files(directory: Path) -> list[dict[str, str]]:
    try:
        files = sorted(directory.iterdir(), key=lambda path: path.name)
    except FileNotFoundError:
        files = []
    entries = []
    for path in files:
        if path.is_file():
            content = path.read_text(encoding="utf-8").strip()
            if content:
                entries.append({"name": path.name, "content": content})
    return entries


def _prompt_files() -> dict[str, list[dict[str, str]]]:
    return {
        "system": _read_prompt_files(config.SYSTEM_PROMPTS_DIR),
        "contexts": _read_prompt_files(config.CONTEXTS_DIR),
    }


def _additional_system_prompt() -> str | None:
    entries = _read_prompt_files(config.SYSTEM_PROMPTS_DIR)
    return "System instructions:\n" + "\n\n".join(entry["content"] for entry in entries) if entries else None


def _without_history(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: _without_history(item)
            for key, item in value.items()
            if not (key in ("conversation_history", "history", "messages") and isinstance(item, list))
        }
    if isinstance(value, list):
        return [_without_history(item) for item in value]
    return value


def _find_history(value: Any) -> list[Any] | None:
    if isinstance(value, dict):
        for key in ("conversation_history", "history", "messages"):
            candidate = value.get(key)
            if isinstance(candidate, list):
                return candidate
        for candidate in value.values():
            found = _find_history(candidate)
            if found is not None:
                return found
    elif isinstance(value, list):
        for candidate in value:
            found = _find_history(candidate)
            if found is not None:
                return found
    return None


def _text_from(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        for key in ("content", "text", "answer", "message", "final_answer", "analysis", "msg", "description"):
            candidate = value.get(key)
            if isinstance(candidate, str):
                return candidate
        nested = value.get("data")
        if isinstance(nested, (dict, str)):
            return _text_from(nested)
    return ""


def _tool_name(payload: Any) -> str:
    if isinstance(payload, dict):
        for key in ("tool_name", "name", "tool"):
            if isinstance(payload.get(key), str):
                return payload[key]
        for key in ("tool_call", "data", "tool_call_data"):
            if key in payload:
                name = _tool_name(payload[key])
                if name:
                    return name
    return "Outil"


def _tool_id(payload: Any) -> str | None:
    if isinstance(payload, dict):
        for key in ("tool_call_id", "id"):
            if isinstance(payload.get(key), str):
                return payload[key]
        for key in ("tool_call", "data", "tool_call_data"):
            tool_id = _tool_id(payload.get(key))
            if tool_id:
                return tool_id
    return None


def _sse(event: str, payload: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"


async def _probe(url: str) -> dict[str, Any]:
    try:
        timeout = httpx.Timeout(connect=1.5, read=2, write=2, pool=2)
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("GET", url) as response:
                return {"status": "up" if response.status_code < 500 else "down", "http_status": response.status_code}
    except (httpx.HTTPError, OSError):
        return {"status": "down"}


@app.get("/api/health")
async def health() -> dict[str, Any]:
    holmes = await _probe(f"{config.holmes_base_url()}/healthz")
    return {
        "status": "ok",
        "sqlite": "up" if await database.is_available() else "down",
        "holmes": holmes,
        "copilot": (await _copilot_connected()),
    }


async def _copilot_connected() -> bool:
    token_path = config.LITELLM_HOME / "access-token"
    return token_path.is_file() and token_path.stat().st_size > 0


@app.get("/api/conversations")
async def list_conversations(q: str = Query(default="", max_length=200)) -> list[dict[str, Any]]:
    return await database.list_conversations(q)


@app.get("/api/conversations/{conversation_id}")
async def get_conversation(conversation_id: str) -> dict[str, Any]:
    conversation = await database.get_conversation(conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


@app.get("/api/conversations/{conversation_id}/context")
async def conversation_context(conversation_id: str) -> dict[str, Any]:
    conversation = await database.get_conversation(conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    history = await database.get_raw_history(conversation_id)
    source = "history" if history else "messages"
    content = history or [
        {"role": message["role"], "content": message["content"], "tool_calls": message.get("tool_calls", [])}
        for message in conversation.get("messages", [])
    ]
    estimated_tokens = (len(json.dumps(content, ensure_ascii=False).encode("utf-8")) + 3) // 4 if content else None
    return {"estimated_tokens": estimated_tokens, "limit": await model_context_limit(conversation["model"]), "source": source if content else None}


@app.delete("/api/conversations/{conversation_id}", status_code=204)
async def delete_conversation(conversation_id: str) -> None:
    if not await database.delete_conversation(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found")


@app.patch("/api/conversations/{conversation_id}")
async def rename_conversation(conversation_id: str, request: RenameRequest) -> dict[str, str]:
    if not await database.rename_conversation(conversation_id, request.title):
        raise HTTPException(status_code=404, detail="Conversation not found")
    return {"id": conversation_id, "title": request.title.strip()}


@app.post("/api/chat/stream")
async def chat_stream(request: ChatRequest) -> StreamingResponse:
    try:
        additional_system_prompt = _additional_system_prompt()
    except (OSError, UnicodeError):
        LOGGER.exception("Could not read Holmes prompt files")
        raise HTTPException(status_code=500, detail="Could not read Holmes prompt files")
    conversation_id = request.conversation_id or str(uuid.uuid4())
    if request.tool_decisions and not request.conversation_id:
        raise HTTPException(status_code=400, detail="A conversation is required to approve a tool")
    existing = await database.get_conversation(conversation_id)
    if request.conversation_id and existing is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    settings = config.default_settings()
    model = (request.model or (existing or {}).get("model") or settings["model"]).strip()
    initial_context = ""
    if existing is None and request.message:
        try:
            initial_context = "\n\n".join(entry["content"] for entry in _read_prompt_files(config.CONTEXTS_DIR))
        except (OSError, UnicodeError):
            LOGGER.exception("Could not read Holmes context files")
            raise HTTPException(status_code=500, detail="Could not read Holmes context files")
        await database.create_conversation(conversation_id, request.message, model)
    history = await database.get_raw_history(conversation_id)
    ask = "" if request.tool_decisions else request.message or next(
        (message["content"] for message in reversed((existing or {}).get("messages", [])) if message["role"] == "user"),
        "Continue",
    )
    if initial_context:
        ask = f"{ask}\n\nContext:\n{initial_context}"
    assistant_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    completed_history = history

    async def stream_events():
        nonlocal completed_history
        lines: list[str] = []

        def process_frame(frame: list[str]) -> str | None:
            nonlocal completed_history
            event_name = "message"
            data_lines: list[str] = []
            for line in frame:
                if line.startswith("event:"):
                    event_name = line[6:].strip() or "message"
                elif line.startswith("data:"):
                    data_lines.append(line[5:].lstrip())
            if not data_lines:
                return None
            raw_data = "\n".join(data_lines)
            payload = _data(raw_data)
            if isinstance(payload, dict):
                event_name = str(payload.get("event", event_name))
            found_history = _find_history(payload)
            if found_history is not None:
                completed_history = found_history
            payload = _without_history(payload)
            if event_name == "start_tool_calling":
                tool_calls.append({"id": _tool_id(payload), "name": _tool_name(payload), "status": "running", "start": payload})
            elif event_name == "tool_calling_result":
                name = _tool_name(payload)
                tool_id = _tool_id(payload)
                result = payload.get("result") if isinstance(payload, dict) else None
                failed = isinstance(result, dict) and (
                    result.get("status") in ("error", "approval_required") or bool(result.get("error"))
                )
                match = next((item for item in reversed(tool_calls) if item["status"] == "running" and (item.get("id") == tool_id if tool_id else True)), None)
                if match is None:
                    match = {"id": tool_id, "name": name, "status": "running"}
                    tool_calls.append(match)
                match.update({"name": name if name != "Outil" else match["name"], "status": "error" if failed else "complete", "result": payload})
            elif event_name == "ai_message":
                text = _text_from(payload)
                if text:
                    assistant_parts.append(text)
            elif event_name == "ai_answer_end":
                text = _text_from(payload)
                if text:
                    assistant_parts[:] = [text]
            elif event_name == "approval_required":
                approvals = payload.get("pending_approvals", []) if isinstance(payload, dict) else []
                for approval in approvals if isinstance(approvals, list) else []:
                    if not isinstance(approval, dict):
                        continue
                    tool_id = approval.get("tool_call_id")
                    tool_name = approval.get("tool_name", "Outil")
                    if not isinstance(tool_id, str):
                        continue
                    match = next((item for item in reversed(tool_calls) if item.get("id") == tool_id), None)
                    if match is None:
                        match = {"id": tool_id, "name": tool_name}
                        tool_calls.append(match)
                    match.update({"name": tool_name, "status": "approval_required", "approval": approval})
            return _sse(event_name, payload)

        try:
            timeout = httpx.Timeout(connect=10, read=None, write=30, pool=10)
            async with httpx.AsyncClient(timeout=timeout) as client:
                async with client.stream(
                    "POST",
                    f"{config.holmes_base_url()}/api/chat",
                    json={
                        "ask": ask,
                        "model": model,
                        "conversation_history": history,
                        **({"additional_system_prompt": additional_system_prompt} if additional_system_prompt and not (request.tool_decisions and history) else {}),
                        "stream": True,
                        "enable_tool_approval": True,
                        **({"tool_decisions": [decision.model_dump(exclude_none=True) for decision in request.tool_decisions]} if request.tool_decisions else {}),
                    },
                    headers={"Accept": "text/event-stream", "Content-Type": "application/json"},
                ) as response:
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if line == "":
                            encoded = process_frame(lines)
                            lines = []
                            if encoded:
                                yield encoded
                        else:
                            lines.append(line)
                    if lines:
                        encoded = process_frame(lines)
                        if encoded:
                            yield encoded
        except asyncio.CancelledError:
            raise
        except httpx.HTTPStatusError as exc:
            yield _sse("error", {"message": f"HolmesGPT returned HTTP {exc.response.status_code}"})
        except (httpx.HTTPError, OSError) as exc:
            yield _sse("error", {"message": f"HolmesGPT is unavailable: {exc}"})
        finally:
            answer = "".join(assistant_parts)
            try:
                await asyncio.shield(
                    database.save_turn(
                        conversation_id,
                        model,
                        request.message,
                        answer,
                        tool_calls,
                        completed_history,
                        [decision.model_dump(exclude_none=True) for decision in request.tool_decisions] if request.tool_decisions else None,
                    )
                )
            except (aiosqlite.Error, OSError):
                pass

    return StreamingResponse(
        stream_events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
            "X-Conversation-Id": conversation_id,
        },
    )


@app.get("/api/prompts")
async def get_prompts() -> JSONResponse:
    if not config.SHOW_PROMPTS:
        raise HTTPException(status_code=404, detail="Not found")
    try:
        return JSONResponse(_prompt_files(), headers={"Cache-Control": "no-store"})
    except (OSError, UnicodeError):
        LOGGER.exception("Could not read Holmes prompt files")
        raise HTTPException(status_code=500, detail="Could not read Holmes prompt files")


@app.get("/api/settings")
async def get_settings() -> dict[str, Any]:
    settings = config.default_settings()
    models = set(settings["models"])
    remote_models: list[str] = []
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(3, connect=1)) as client:
            response = await client.get(f"{config.holmes_base_url()}/api/model")
            response.raise_for_status()
        available = response.json().get("model_name", [])
        if isinstance(available, str):
            try:
                available = json.loads(available)
            except json.JSONDecodeError:
                available = [available]
        if isinstance(available, list):
            remote_models = [str(model_name) for model_name in available if model_name]
            models.update(remote_models)
    except (httpx.HTTPError, OSError, ValueError):
        pass
    if settings["model"] not in models and remote_models:
        settings["model"] = remote_models[0]
    return {**settings, "models": sorted(models)}


@app.put("/api/settings")
async def update_settings(request: SettingsRequest) -> dict[str, Any]:
    settings = request.model_dump()
    config.save_settings(settings)
    return await get_settings()


@app.post("/api/settings/reload")
async def reload_holmes() -> dict[str, str]:
    pid_path = Path(os.getenv("HOLMES_PID_FILE", config.APP_HOME / "holmes.pid"))
    if not pid_path.exists():
        raise HTTPException(status_code=503, detail="Holmes process supervisor is not running")
    try:
        pid = int(pid_path.read_text(encoding="utf-8").strip())
        if os.name == "nt":
            os.kill(pid, signal.SIGTERM)
        else:
            os.kill(pid, signal.SIGTERM)
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=503, detail="Could not restart HolmesGPT") from exc
    return {"status": "restart_requested"}


DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"


@app.get("/{asset_path:path}", include_in_schema=False)
async def frontend(asset_path: str):
    root = DIST_DIR.resolve()
    requested = (root / asset_path).resolve()
    if root not in requested.parents and requested != root:
        raise HTTPException(status_code=404, detail="Not found")
    if requested.is_file():
        return FileResponse(requested)
    index = root / "index.html"
    if index.is_file():
        return FileResponse(index)
    raise HTTPException(status_code=404, detail="Frontend build not found")
