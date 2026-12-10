import json
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.copilot import _model_context_limit, _quota_from_user, copilot_context_limit, copilot_quota
from app.main import conversation_context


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