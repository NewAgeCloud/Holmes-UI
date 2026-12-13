import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException

from app.main import _additional_system_prompt, app, chat_stream
from app.models import ChatRequest


class PromptFileTests(unittest.TestCase):
    def test_prompt_visibility_environment_defaults_to_disabled(self):
        environment = os.environ.copy()
        environment.pop("HOLMES_UI_SHOW_PROMPTS", None)
        command = [sys.executable, "-c", "from app.config import SHOW_PROMPTS; print(SHOW_PROMPTS)"]
        self.assertEqual(subprocess.check_output(command, env=environment, text=True).strip(), "False")
        environment["HOLMES_UI_SHOW_PROMPTS"] = "true"
        self.assertEqual(subprocess.check_output(command, env=environment, text=True).strip(), "True")
        environment["HOLMES_UI_SHOW_PROMPTS"] = "false"
        self.assertEqual(subprocess.check_output(command, env=environment, text=True).strip(), "False")

    def test_files_are_sorted_and_missing_directories_are_optional(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            system = root / "system"
            system.mkdir()
            (system / "b.txt").write_text("second", encoding="utf-8")
            (system / "a.md").write_text("premier", encoding="utf-8")
            (system / "empty").write_text("  ", encoding="utf-8")
            (system / "subdirectory").mkdir()
            with patch("app.config.SYSTEM_PROMPTS_DIR", system), patch("app.config.CONTEXTS_DIR", root / "missing"):
                self.assertEqual(_additional_system_prompt(), "System instructions:\npremier\n\nsecond")
                (system / "a.md").write_text("modified", encoding="utf-8")
                self.assertIn("modified", _additional_system_prompt())

    def test_environment_paths_and_holmes_home_defaults(self):
        with tempfile.TemporaryDirectory() as temporary:
            environment = os.environ.copy()
            environment.update({"HOLMES_HOME": temporary, "HOLMES_SYSTEM_PROMPTS_DIR": "~/custom-system", "HOLMES_CONTEXTS_DIR": "~/custom-context"})
            result = subprocess.check_output(
                [sys.executable, "-c", "import json; from app import config; print(json.dumps([str(config.SYSTEM_PROMPTS_DIR), str(config.CONTEXTS_DIR)]))"],
                env=environment, text=True,
            )
            self.assertEqual(json.loads(result), [str(Path("~/custom-system").expanduser()), str(Path("~/custom-context").expanduser())])
            environment.pop("HOLMES_SYSTEM_PROMPTS_DIR")
            environment.pop("HOLMES_CONTEXTS_DIR")
            result = subprocess.check_output(
                [sys.executable, "-c", "import json; from app import config; print(json.dumps([str(config.SYSTEM_PROMPTS_DIR), str(config.CONTEXTS_DIR)]))"],
                env=environment, text=True,
            )
            self.assertEqual(json.loads(result), [str(Path(temporary) / "prompts" / "system"), str(Path(temporary) / "prompts" / "contexts")])

    def test_contexts_are_not_included_in_system_prompt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            system = root / "system"
            contexts = root / "contexts"
            system.mkdir()
            contexts.mkdir()
            (contexts / "context.md").write_text("private context", encoding="utf-8")
            with patch("app.config.SYSTEM_PROMPTS_DIR", system), patch("app.config.CONTEXTS_DIR", contexts):
                self.assertIsNone(_additional_system_prompt())
                (system / "rules.md").write_text("private instructions", encoding="utf-8")
                self.assertEqual(_additional_system_prompt(), "System instructions:\nprivate instructions")


class PromptStreamTests(unittest.IsolatedAsyncioTestCase):
    async def test_prompt_endpoint_is_gated_and_uses_same_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "rules.txt").write_text(" private instructions ", encoding="utf-8")
            with patch("app.config.SYSTEM_PROMPTS_DIR", root), patch("app.config.CONTEXTS_DIR", root / "missing"):
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                    with patch("app.config.SHOW_PROMPTS", False):
                        response = await client.get("/api/prompts")
                        self.assertEqual(response.status_code, 404)
                        self.assertNotIn("private instructions", response.text)
                    with patch("app.config.SHOW_PROMPTS", True):
                        response = await client.get("/api/prompts")
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response.headers["cache-control"], "no-store")
                        self.assertEqual(response.json(), {"system": [{"name": "rules.txt", "content": "private instructions"}], "contexts": []})

    async def test_history_stays_server_side_and_is_used_for_approval(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            system = root / "system"
            contexts = root / "contexts"
            system.mkdir()
            contexts.mkdir()
            (system / "rules.txt").write_text("private instructions", encoding="utf-8")
            (contexts / "service.txt").write_text("private context", encoding="utf-8")
            history = [{"role": "system", "content": "private instructions"}, {"role": "user", "content": "Hello\n\nContext:\nprivate context"}]
            captured = []

            def handle(request):
                captured.append(json.loads(request.content))
                event = "approval_required" if len(captured) == 1 else "ai_answer_end"
                payload = {"analysis": "Ready", "conversation_history": history, "pending_approvals": [{"tool_call_id": "tool-1", "tool_name": "test"}]}
                return httpx.Response(200, text=f"event: {event}\ndata: {json.dumps(payload)}\n\n")

            real_client = httpx.AsyncClient
            saved = AsyncMock()
            with patch("app.config.SYSTEM_PROMPTS_DIR", system), patch("app.config.CONTEXTS_DIR", contexts), \
                 patch("app.main.config.default_settings", return_value={"model": "model"}), \
                 patch("app.main.database.get_conversation", new=AsyncMock(side_effect=[None, {"model": "model", "messages": []}, {"model": "model", "messages": []}])), \
                 patch("app.main.database.create_conversation", new=AsyncMock()), \
                 patch("app.main.database.get_raw_history", new=AsyncMock(side_effect=[[], history, history])), \
                 patch("app.main.database.save_turn", new=saved), \
                 patch("app.main.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
                first = await chat_stream(ChatRequest(message="Hello"))
                first_output = "".join([chunk async for chunk in first.body_iterator])
                second = await chat_stream(ChatRequest(conversation_id="existing", tool_decisions=[{"tool_call_id": "tool-1", "approved": True}]))
                second_output = "".join([chunk async for chunk in second.body_iterator])
                (system / "rules.txt").write_text("updated instructions", encoding="utf-8")
                (contexts / "service.txt").write_text("updated context", encoding="utf-8")
                third = await chat_stream(ChatRequest(conversation_id="existing", message="Follow up"))
                third_output = "".join([chunk async for chunk in third.body_iterator])

            self.assertEqual(captured[0]["ask"], "Hello\n\nContext:\nprivate context")
            self.assertEqual(captured[0]["additional_system_prompt"], "System instructions:\nprivate instructions")
            self.assertEqual(captured[1]["conversation_history"], history)
            self.assertNotIn("additional_system_prompt", captured[1])
            self.assertEqual(captured[1]["tool_decisions"], [{"tool_call_id": "tool-1", "approved": True}])
            self.assertEqual(captured[2]["ask"], "Follow up")
            self.assertEqual(captured[2]["additional_system_prompt"], "System instructions:\nupdated instructions")
            self.assertEqual(captured[2]["conversation_history"], history)
            self.assertNotIn("updated context", json.dumps(captured[2]))
            self.assertEqual(saved.await_args_list[0].args[5], history)
            self.assertEqual(saved.await_args_list[0].args[2], "Hello")
            for output in (first_output, second_output, third_output):
                self.assertNotIn("private instructions", output)
                self.assertNotIn("private context", output)
                self.assertNotIn("conversation_history", output)
                self.assertIn("Ready", output)

    async def test_unreadable_prompt_directory_fails_request(self):
        with tempfile.TemporaryDirectory() as temporary:
            file_path = Path(temporary) / "not-a-directory"
            file_path.write_text("content", encoding="utf-8")
            with patch("app.config.SYSTEM_PROMPTS_DIR", file_path):
                with self.assertRaises(HTTPException) as error:
                    await chat_stream(ChatRequest(message="Hello"))
            self.assertEqual(error.exception.status_code, 500)

    async def test_unreadable_context_only_blocks_new_conversations(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            context_file = root / "not-a-directory"
            context_file.write_text("content", encoding="utf-8")
            create = AsyncMock()
            captured = []

            def handle(request):
                captured.append(json.loads(request.content))
                return httpx.Response(200, text='event: ai_answer_end\ndata: {"analysis":"Ready"}\n\n')

            real_client = httpx.AsyncClient
            with patch("app.config.SYSTEM_PROMPTS_DIR", root / "missing"), \
                 patch("app.config.CONTEXTS_DIR", context_file), \
                 patch("app.main.config.default_settings", return_value={"model": "model"}), \
                 patch("app.main.database.get_conversation", new=AsyncMock(side_effect=[None, {"model": "model", "messages": []}])), \
                 patch("app.main.database.create_conversation", new=create), \
                 patch("app.main.database.get_raw_history", new=AsyncMock(return_value=[])), \
                 patch("app.main.database.save_turn", new=AsyncMock()), \
                 patch("app.main.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
                with self.assertRaises(HTTPException) as error:
                    await chat_stream(ChatRequest(message="Hello"))
                self.assertEqual(error.exception.status_code, 500)
                create.assert_not_awaited()
                response = await chat_stream(ChatRequest(conversation_id="existing", message="Follow up"))
                _ = [chunk async for chunk in response.body_iterator]
            self.assertEqual(captured[0]["ask"], "Follow up")
            self.assertNotIn("additional_system_prompt", captured[0])


if __name__ == "__main__":
    unittest.main()