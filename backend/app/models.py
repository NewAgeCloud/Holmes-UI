from __future__ import annotations

from pydantic import BaseModel, Field, field_validator, model_validator


class ToolDecisionRequest(BaseModel):
    tool_call_id: str = Field(min_length=1, max_length=200)
    approved: bool
    feedback: str | None = Field(default=None, max_length=2000)


class ChatRequest(BaseModel):
    conversation_id: str | None = None
    message: str | None = Field(default=None, min_length=1, max_length=100_000)
    model: str | None = None
    tool_decisions: list[ToolDecisionRequest] | None = None

    @model_validator(mode="after")
    def require_message_or_tool_decision(self):
        if not (self.message and self.message.strip()) and not self.tool_decisions:
            raise ValueError("A message or at least one tool decision is required")
        return self


class RenameRequest(BaseModel):
    title: str = Field(min_length=1, max_length=120)


class SettingsRequest(BaseModel):
    model: str = Field(min_length=1, max_length=200)
    holmes_url: str = Field(min_length=8, max_length=2000)

    @field_validator("holmes_url")
    @classmethod
    def validate_http_url(cls, value: str, info):
        value = value.strip()
        if value and not value.startswith(("http://", "https://")):
            raise ValueError(f"{info.field_name} must be an HTTP(S) URL")
        return value
