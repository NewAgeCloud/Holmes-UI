from __future__ import annotations

import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

import aiosqlite

from .config import DB_PATH

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    tool_calls TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS raw_history (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    history TEXT NOT NULL
);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_id() -> str:
    return str(uuid.uuid4())


class Database:
    @asynccontextmanager
    async def connect(self) -> aiosqlite.Connection:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        connection = await aiosqlite.connect(DB_PATH)
        try:
            connection.row_factory = aiosqlite.Row
            await connection.execute("PRAGMA foreign_keys = ON")
            await connection.execute("PRAGMA busy_timeout = 5000")
            yield connection
        finally:
            await connection.close()

    async def initialize(self) -> None:
        async with self.connect() as connection:
            await connection.executescript(SCHEMA)
            await connection.commit()

    async def list_conversations(self, search: str = "") -> list[dict[str, Any]]:
        async with self.connect() as connection:
            if search.strip():
                query = "%" + search.strip() + "%"
                cursor = await connection.execute(
                    "SELECT * FROM conversations WHERE title LIKE ? ORDER BY updated_at DESC", (query,)
                )
            else:
                cursor = await connection.execute("SELECT * FROM conversations ORDER BY updated_at DESC")
            return [dict(row) for row in await cursor.fetchall()]

    async def get_conversation(self, conversation_id: str) -> dict[str, Any] | None:
        async with self.connect() as connection:
            cursor = await connection.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,))
            conversation = await cursor.fetchone()
            if conversation is None:
                return None
            cursor = await connection.execute(
                "SELECT id, role, content, tool_calls, created_at FROM messages "
                "WHERE conversation_id = ? ORDER BY created_at, rowid",
                (conversation_id,),
            )
            messages = []
            for row in await cursor.fetchall():
                message = dict(row)
                message["tool_calls"] = json.loads(message["tool_calls"])
                messages.append(message)
            return {**dict(conversation), "messages": messages}

    async def get_raw_history(self, conversation_id: str) -> list[Any]:
        async with self.connect() as connection:
            cursor = await connection.execute(
                "SELECT history FROM raw_history WHERE conversation_id = ?", (conversation_id,)
            )
            row = await cursor.fetchone()
            return json.loads(row["history"]) if row else []

    async def create_conversation(self, conversation_id: str, message: str, model: str) -> None:
        now = now_iso()
        title = " ".join(message.split())[:72] or "Nouvelle investigation"
        async with self.connect() as connection:
            await connection.execute(
                "INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (conversation_id, title, model, now, now),
            )
            await connection.commit()

    async def save_turn(
        self,
        conversation_id: str,
        model: str,
        user_message: str,
        assistant_message: str,
        tool_calls: list[dict[str, Any]],
        history: list[Any],
    ) -> None:
        now = now_iso()
        async with self.connect() as connection:
            await connection.execute("BEGIN IMMEDIATE")
            await connection.execute(
                "INSERT INTO messages (id, conversation_id, role, content, tool_calls, created_at) "
                "VALUES (?, ?, 'user', ?, '[]', ?)",
                (new_id(), conversation_id, user_message, now),
            )
            await connection.execute(
                "INSERT INTO messages (id, conversation_id, role, content, tool_calls, created_at) "
                "VALUES (?, ?, 'assistant', ?, ?, ?)",
                (new_id(), conversation_id, assistant_message, json.dumps(tool_calls), now),
            )
            await connection.execute(
                "INSERT INTO raw_history (conversation_id, history) VALUES (?, ?) "
                "ON CONFLICT(conversation_id) DO UPDATE SET history = excluded.history",
                (conversation_id, json.dumps(history)),
            )
            await connection.execute(
                "UPDATE conversations SET model = ?, updated_at = ? WHERE id = ?",
                (model, now, conversation_id),
            )
            await connection.commit()

    async def rename_conversation(self, conversation_id: str, title: str) -> bool:
        async with self.connect() as connection:
            cursor = await connection.execute(
                "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
                (title.strip(), now_iso(), conversation_id),
            )
            await connection.commit()
            return cursor.rowcount > 0

    async def delete_conversation(self, conversation_id: str) -> bool:
        async with self.connect() as connection:
            cursor = await connection.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
            await connection.commit()
            return cursor.rowcount > 0

    async def is_available(self) -> bool:
        try:
            async with self.connect() as connection:
                await connection.execute("SELECT 1")
            return True
        except (OSError, aiosqlite.Error):
            return False


database = Database()
