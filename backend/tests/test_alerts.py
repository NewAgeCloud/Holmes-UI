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
                    [{"id": "a", "grafana_url": "https://example.com", "token_env": "TOKEN", "alertmanager_datasource_uids": ["../bad"]}],
                    [{"id": "a", "grafana_url": "https://example.com", "token_env": "TOKEN", "alertmanager_datasource_uids": ["same", "same"]}],
                    [{"id": "a", "grafana_url": "https://example.com", "token_env": "TOKEN", "include_grafana_alertmanager": False, "alertmanager_datasource_uids": []}],
                ):
                    path.write_text(json.dumps({"organizations": entries}), encoding="utf-8")
                    with self.assertRaises(HTTPException):
                        _organizations()

    async def test_datasource_proxy_preserves_alerts_when_one_source_fails(self):
        requests = []

        def handle(request):
            requests.append(request)
            if request.url.path.endswith("/alertmanager/broken/api/v2/alerts"):
                return httpx.Response(403)
            return httpx.Response(200, json=[{"fingerprint": "one", "labels": {"alertname": "DiskFull"}, "status": {"state": "active"}}])

        organization = {"id": "team", "grafana_url": "https://grafana.example.com/grafana", "token_env": "TOKEN",
                        "alertmanager_datasource_uids": ["external-1", "broken"]}
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            response = await list_alerts(refresh=True)
        result = json.loads(response.body)["organizations"][0]
        self.assertEqual(result["status"], "partial")
        self.assertEqual([alert["source"] for alert in result["alerts"]], ["grafana", "datasource:external-1"])
        self.assertEqual(result["sources"][2], {"id": "datasource:broken", "status": "error", "error": "http_403"})
        self.assertEqual(requests[1].url.path, "/grafana/api/alertmanager/external-1/api/v2/alerts")
        self.assertEqual(len(requests), 3)
        self.assertTrue(all(request.headers["Authorization"] == "Bearer secret" for request in requests))
        self.assertNotIn("secret", response.body.decode())

    async def test_source_configuration_defaults_and_valid_uids(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "grafana.json"
            entries = [
                {"id": "internal", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_A"},
                {"id": "external", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_B",
                 "include_grafana_alertmanager": False, "alertmanager_datasource_uids": ["AM_1", "am-2"]},
                {"id": "internal-only", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_C",
                 "alertmanager_datasource_uids": []},
            ]
            path.write_text(json.dumps({"organizations": entries}), encoding="utf-8")
            with patch.dict(os.environ, {"HOLMES_UI_GRAFANA_CONFIG": str(path)}):
                result = _organizations()
            self.assertTrue(result[0]["include_grafana_alertmanager"])
            self.assertEqual(result[0]["alertmanager_datasource_uids"], [])
            self.assertTrue(result[0]["discover_alertmanagers"])
            self.assertFalse(result[1]["include_grafana_alertmanager"])
            self.assertEqual(result[1]["alertmanager_datasource_uids"], ["AM_1", "am-2"])
            self.assertFalse(result[1]["discover_alertmanagers"])
            self.assertFalse(result[2]["discover_alertmanagers"])

    async def test_empty_discovery_without_internal_source_is_not_silent(self):
        real_client = httpx.AsyncClient
        organization = {"id": "empty", "grafana_url": "https://example.com", "token_env": "TOKEN",
                        "include_grafana_alertmanager": False, "discover_alertmanagers": True}
        transport = httpx.MockTransport(lambda _request: httpx.Response(200, json=[]))
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
            result = json.loads((await list_alerts(refresh=True)).body)["organizations"][0]
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["sources"][0]["error"], "no_sources")

    async def test_datasource_uid_grafana_does_not_query_builtin_alertmanager(self):
        paths = []

        def handle(request):
            paths.append(request.url.path)
            return httpx.Response(200, json=[])

        organization = {"id": "reserved", "grafana_url": "https://example.com", "token_env": "TOKEN",
                        "include_grafana_alertmanager": False, "alertmanager_datasource_uids": ["grafana"]}
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            await list_alerts(refresh=True)
        self.assertEqual(paths, ["/api/datasources/proxy/uid/grafana/api/v2/alerts"])

    async def test_discovers_mimir_alertmanager_for_each_organization(self):
        requests = []
        datasource_by_token = {"Bearer token-a": "mimir-a", "Bearer token-b": "mimir-b", "Bearer token-c": "mimir-c"}

        def handle(request):
            requests.append(request)
            uid = datasource_by_token[request.headers["Authorization"]]
            if request.url.path.endswith("/api/datasources"):
                return httpx.Response(200, json=[
                    {"uid": uid, "type": "alertmanager", "jsonData": {"implementation": "mimir"}},
                    {"uid": "prom", "type": "prometheus"},
                ])
            if f"/api/alertmanager/{uid}/" in request.url.path:
                return httpx.Response(200, json=[{"fingerprint": "one", "labels": {"alertname": "DiskFull"}, "status": {"state": "active"}}])
            return httpx.Response(200, json=[])

        organizations = [
            {"id": "team-a", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_A", "discover_alertmanagers": True},
            {"id": "team-b", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_B", "discover_alertmanagers": True},
            {"id": "team-c", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN_C", "discover_alertmanagers": True},
        ]
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=organizations), \
             patch.dict(os.environ, {"TOKEN_A": "token-a", "TOKEN_B": "token-b", "TOKEN_C": "token-c"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            results = json.loads((await list_alerts(refresh=True)).body)["organizations"]
        for result, uid in zip(results, ("mimir-a", "mimir-b", "mimir-c")):
            self.assertEqual(result["status"], "ok")
            self.assertEqual(result["alerts"][0]["source"], f"datasource:{uid}")
            self.assertEqual([source["id"] for source in result["sources"]], ["grafana", f"datasource:{uid}", "datasource-discovery"])
            self.assertEqual(result["sources"][-1]["count"], 1)
        self.assertEqual(len(requests), 9)
        self.assertFalse(any("/alertmanager/prom/" in request.url.path for request in requests))

    async def test_configuration_without_uids_discovers_organization_datasources(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "grafana.json"
            organizations = [
                {"id": "GRAFANA-INFRA", "grafana_url": "https://example.com", "token_env": "TOKEN_INFRA"},
                {"id": "GRAFANA-SWIFT", "grafana_url": "https://example.com", "token_env": "TOKEN_SWIFT"},
                {"id": "GRAFANA-SWIFT-BILLING", "grafana_url": "https://example.com", "token_env": "TOKEN_BILLING"},
            ]
            path.write_text(json.dumps({"organizations": organizations}), encoding="utf-8")
            datasource_by_token = {"Bearer infra-secret": "am-infra", "Bearer swift-secret": "am-swift", "Bearer billing-secret": "am-billing"}

            def handle(request):
                uid = datasource_by_token[request.headers["Authorization"]]
                if request.url.path == "/api/datasources":
                    return httpx.Response(200, json=[{"type": "alertmanager", "uid": uid}])
                if request.url.path == f"/api/alertmanager/{uid}/api/v2/alerts":
                    return httpx.Response(200, json=[{"labels": {"alertname": "MimirAlert"}, "status": {"state": "active"}}])
                return httpx.Response(200, json=[])

            environment = {"HOLMES_UI_GRAFANA_CONFIG": str(path), "TOKEN_INFRA": "infra-secret",
                           "TOKEN_SWIFT": "swift-secret", "TOKEN_BILLING": "billing-secret"}
            real_client = httpx.AsyncClient
            with patch.dict(os.environ, environment), \
                 patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
                response = await list_alerts(refresh=True)
            results = json.loads(response.body)["organizations"]
            for result, uid in zip(results, ("am-infra", "am-swift", "am-billing")):
                self.assertEqual(result["status"], "ok")
                self.assertEqual(result["alerts"][0]["source"], f"datasource:{uid}")
                self.assertEqual(result["alerts"][0]["labels"]["alertname"], "MimirAlert")
            self.assertNotIn("secret", response.body.decode())

    async def test_legacy_proxy_is_used_only_when_alertmanager_route_is_missing(self):
        paths = []

        def handle(request):
            paths.append(request.url.path)
            if "/api/alertmanager/" in request.url.path:
                return httpx.Response(404)
            return httpx.Response(200, json=[{"labels": {"alertname": "Legacy"}, "status": {"state": "active"}}])

        organization = {"id": "legacy", "grafana_url": "https://example.com", "token_env": "TOKEN",
                        "include_grafana_alertmanager": False, "alertmanager_datasource_uids": ["legacy-am"]}
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            result = json.loads((await list_alerts(refresh=True)).body)["organizations"][0]
        self.assertEqual(paths, ["/api/alertmanager/legacy-am/api/v2/alerts", "/api/datasources/proxy/uid/legacy-am/api/v2/alerts"])
        self.assertEqual(result["alerts"][0]["labels"]["alertname"], "Legacy")

    async def test_datasource_discovery_error_is_not_an_empty_success(self):
        def handle(request):
            return httpx.Response(403) if request.url.path.endswith("/api/datasources") else httpx.Response(200, json=[])

        organization = {"id": "team", "grafana_url": "https://grafana.example.com", "token_env": "TOKEN", "discover_alertmanagers": True}
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            result = json.loads((await list_alerts(refresh=True)).body)["organizations"][0]
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["sources"][1], {"id": "datasource-discovery", "status": "error", "error": "http_403"})

    async def test_empty_successful_discovery_reports_count(self):
        real_client = httpx.AsyncClient
        organization = {"id": "empty", "grafana_url": "https://example.com", "token_env": "TOKEN", "discover_alertmanagers": True}
        transport = httpx.MockTransport(lambda _request: httpx.Response(200, json=[]))
        with patch("app.alerts._organizations", return_value=[organization]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
            result = json.loads((await list_alerts(refresh=True)).body)["organizations"][0]
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["sources"][-1], {"id": "datasource-discovery", "status": "ok", "count": 0})

    async def test_cache_invalidates_when_sources_change(self):
        paths = []

        def handle(request):
            paths.append(request.url.path)
            return httpx.Response(200, json=[])

        initial = {"id": "cache-sources", "grafana_url": "https://example.com", "token_env": "TOKEN"}
        updated = {**initial, "include_grafana_alertmanager": False, "alertmanager_datasource_uids": ["external"]}
        real_client = httpx.AsyncClient
        with patch("app.alerts._organizations", side_effect=[[initial], [updated], [updated]]), \
             patch.dict(os.environ, {"TOKEN": "secret"}), \
             patch("app.alerts.httpx.AsyncClient", side_effect=lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs)):
            await list_alerts()
            result = json.loads((await list_alerts()).body)["organizations"][0]
            await list_alerts()
        self.assertEqual(paths, ["/api/alertmanager/grafana/api/v2/alerts", "/api/alertmanager/external/api/v2/alerts"])
        self.assertEqual(result["sources"], [{"id": "datasource:external", "status": "ok"}])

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