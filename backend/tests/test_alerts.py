import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException

from app.alerts import _organizations, list_alerts


class AlertTests(unittest.IsolatedAsyncioTestCase):
    async def test_collects_per_organization_and_preserves_partial_errors(self):
        requests = []

        def handle(request):
            requests.append(request)
            if request.headers["Authorization"] == "Bearer token-b":
                return httpx.Response(403)
            return httpx.Response(200, json=[
                {"fingerprint": "one", "labels": {"alertname": "DiskFull"}, "annotations": {}, "status": {"state": "active"}},
                {"fingerprint": "two", "labels": {"alertname": "Silenced"}, "status": {"state": "suppressed"}},
                {"fingerprint": "three", "labels": {"alertname": "Resolved"}, "status": {"state": "resolved"}},
            ])

        organizations = [
            {"id": "a", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_A"},
            {"id": "b", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_B"},
            {"id": "c", "grafana_url": "https://other.example.com", "token_env": "TOKEN_C"},
        ]
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=organizations), \
             patch.dict(os.environ, {"TOKEN_A": "token-a", "TOKEN_B": "token-b"}, clear=True), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            response = await list_alerts()
        result = json.loads(response.body)["organizations"]
        self.assertEqual([item["status"] for item in result], ["ok", "error", "error"])
        self.assertEqual([alert["fingerprint"] for alert in result[0]["alerts"]], ["one", "two"])
        self.assertEqual(result[1]["error"], "http_403")
        self.assertEqual(result[2]["error"], "missing_token")
        self.assertEqual(requests[0].url.path, "/api/alertmanager/grafana/api/v2/alerts")
        self.assertNotIn("token-a", response.body.decode())
        self.assertEqual(response.headers["cache-control"], "no-store")

    async def test_configuration_rejects_duplicate_ids_and_embedded_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "grafana.json"
            with patch.dict(os.environ, {"HOLMES_UI_GRAFANA_CONFIG": str(path)}):
                for entries in (
                    [{"id": "a", "grafana_url": "https://user:secret@example.com", "token_env": "TOKEN"}],
                    [{"id": "a", "grafana_url": "https://example.com", "token_env": "TOKEN"}] * 2,
                ):
                    path.write_text(json.dumps({"organizations": entries}), encoding="utf-8")
                    with self.assertRaises(HTTPException):
                        _organizations()

    async def test_cache_can_be_refreshed_and_invalid_payload_is_an_error(self):
        calls = []

        def handle(request):
            calls.append(request)
            if len(calls) == 1:
                return httpx.Response(200, json=[{"labels": {"alertname": "DiskFull"}, "status": {"state": "active"}}])
            return httpx.Response(200, json=[{"labels": {"alertname": {"invalid": True}}, "status": {"state": "active"}}])

        organization = {"id": "cache-test", "grafana_url": "https://example.com", "token_env": "TOKEN"}
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            first = await list_alerts()
            cached = await list_alerts()
            refreshed = await list_alerts(refresh=True)
        self.assertEqual(len(calls), 2)
        self.assertEqual(json.loads(first.body), json.loads(cached.body))
        self.assertEqual(json.loads(refreshed.body)["organizations"][0]["error"], "unavailable")