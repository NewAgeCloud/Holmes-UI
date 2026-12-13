import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException

from app import copilot
from app.copilot import _model_context_limit, _quota_from_user, copilot_context_limit, copilot_quota
from app.main import app, conversation_context


class UsageTests(unittest.TestCase):
    def test_premium_quota(self):
        quota = {"entitlement": 300, "remaining": 210, "percent_remaining": 70}
        payload = {"quota_snapshots": {"premium_interactions": quota}, "quota_reset_date": "2027-01-01"}
        self.assertEqual(_quota_from_user(payload), {
            "kind": "premium_requests", "total": 300, "remaining": 210,
            "percent_remaining": 70, "reset_date": "2027-01-01",
        })
        for invalid in ({}, {**quota, "unlimited": True}, {**quota, "percent_remaining": 101}, {**quota, "remaining": None}):
            self.assertIsNone(_quota_from_user({"quota_snapshots": {"premium_interactions": invalid}}))

    def test_model_limit(self):
        payload = {"data": [{"id": "example", "capabilities": {"limits": {"max_prompt_tokens": 64000}}}]}
        self.assertEqual(_model_context_limit(payload, "github_copilot/example"), 64000)
        self.assertIsNone(_model_context_limit(payload, "github_copilot/unknown"))
        self.assertIsNone(_model_context_limit({"data": [{"id": "example"}]}, "github_copilot/example"))


class UsageEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_disconnect_http_endpoint(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "access-token").write_text("private", encoding="utf-8")
            with patch("app.copilot.LITELLM_HOME", root):
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                    response = await client.delete("/api/auth/copilot/session")
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json(), {"connected": False})
                    self.assertEqual((await client.get("/api/auth/copilot/status")).json(), {"connected": False})
            self.assertEqual(list(root.iterdir()), [])

    async def test_disconnect_removes_only_copilot_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in ("access-token", "oauth-token", "api-key.json", "expires-at", "other-file"):
                (root / name).write_text("private", encoding="utf-8")
            with patch("app.copilot.LITELLM_HOME", root), patch.dict(copilot._devices, {"pending": {}}, clear=True):
                self.assertEqual(await copilot.disconnect_copilot(), {"connected": False})
                self.assertEqual(await copilot.copilot_status(), {"connected": False})
                self.assertEqual(await copilot.disconnect_copilot(), {"connected": False})
                self.assertEqual(copilot._devices, {})
            self.assertEqual([path.name for path in root.iterdir()], ["other-file"])

    async def test_disconnect_cancels_inflight_status_refresh(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "oauth-token").write_text("private", encoding="utf-8")
            started, release = asyncio.Event(), asyncio.Event()

            async def fetch(_token):
                started.set()
                await release.wait()
                return {"token": "temporary", "expires_at": 9999999999}

            with patch("app.copilot.LITELLM_HOME", root), patch("app.copilot._fetch_copilot_api_key", side_effect=fetch):
                task = asyncio.create_task(copilot.copilot_status())
                await started.wait()
                await copilot.disconnect_copilot()
                release.set()
                self.assertEqual(await task, {"connected": False})
            self.assertEqual(list(root.iterdir()), [])

    async def test_disconnect_cancels_inflight_device_poll(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            started, release = asyncio.Event(), asyncio.Event()

            async def fetch(_token):
                started.set()
                await release.wait()
                return {"token": "temporary", "expires_at": 9999999999}

            real_client = httpx.AsyncClient
            transport = httpx.MockTransport(lambda _request: httpx.Response(200, json={"access_token": "private"}))
            with patch("app.copilot.LITELLM_HOME", root), \
                 patch.dict(copilot._devices, {"device": {"expires_at": float("inf"), "interval": 5}}, clear=True), \
                 patch("app.copilot._fetch_copilot_api_key", side_effect=fetch), \
                 patch("app.copilot.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
                task = asyncio.create_task(copilot.poll_device_code(copilot.PollRequest(device_code="device")))
                await started.wait()
                await copilot.disconnect_copilot()
                release.set()
                self.assertEqual(await task, {"status": "expired"})
            self.assertEqual(list(root.iterdir()), [])

    async def test_disconnect_cancels_inflight_device_request(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            started, release = asyncio.Event(), asyncio.Event()

            async def handle(_request):
                started.set()
                await release.wait()
                return httpx.Response(200, json={"device_code": "device"})

            real_client = httpx.AsyncClient
            transport = httpx.MockTransport(handle)
            with patch("app.copilot.LITELLM_HOME", root), patch.dict(copilot._devices, {}, clear=True), \
                 patch("app.copilot.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
                task = asyncio.create_task(copilot.request_device_code())
                await started.wait()
                await copilot.disconnect_copilot()
                release.set()
                with self.assertRaises(HTTPException) as error:
                    await task
                self.assertEqual(error.exception.status_code, 409)
                self.assertEqual(copilot._devices, {})

    async def test_selected_model_context_limit(self):
        with patch("app.copilot.model_context_limit", new=AsyncMock(side_effect=[64000, 128000, None])) as lookup:
            self.assertEqual(await copilot_context_limit("github_copilot/first"), {"limit": 64000})
            self.assertEqual(await copilot_context_limit("github_copilot/second"), {"limit": 128000})
            self.assertEqual(await copilot_context_limit("unknown"), {"limit": None})
            self.assertEqual(lookup.await_count, 3)

    async def test_missing_token_returns_unavailable(self):
        with patch("app.copilot._oauth_token", side_effect=FileNotFoundError):
            self.assertEqual(await copilot_quota(), {"quota": None})

    async def test_context_uses_saved_history(self):
        history = [{"role": "user", "content": "bonjour"}]
        with patch("app.main.database.get_conversation", new=AsyncMock(return_value={"model": "github_copilot/example"})), \
             patch("app.main.database.get_raw_history", new=AsyncMock(return_value=history)), \
             patch("app.main.model_context_limit", new=AsyncMock(return_value=64000)):
            result = await conversation_context("example")
        expected = (len(json.dumps(history, ensure_ascii=False).encode("utf-8")) + 3) // 4
        self.assertEqual(result, {"estimated_tokens": expected, "limit": 64000, "source": "history"})

    async def test_context_falls_back_to_saved_messages(self):
        messages = [{"role": "user", "content": "bonjour", "tool_calls": []}]
        with patch("app.main.database.get_conversation", new=AsyncMock(return_value={"model": "unknown", "messages": messages})), \
             patch("app.main.database.get_raw_history", new=AsyncMock(return_value=[])), \
             patch("app.main.model_context_limit", new=AsyncMock(return_value=None)):
            result = await conversation_context("example")
        self.assertEqual(result["source"], "messages")
        self.assertGreater(result["estimated_tokens"], 0)

    async def test_empty_and_missing_conversation(self):
        with patch("app.main.database.get_conversation", new=AsyncMock(return_value={"model": "unknown"})), \
             patch("app.main.database.get_raw_history", new=AsyncMock(return_value=[])), \
             patch("app.main.model_context_limit", new=AsyncMock(return_value=None)):
            self.assertEqual(await conversation_context("example"), {"estimated_tokens": None, "limit": None, "source": None})
        with patch("app.main.database.get_conversation", new=AsyncMock(return_value=None)):
            with self.assertRaises(HTTPException) as error:
                await conversation_context("missing")
        self.assertEqual(error.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()