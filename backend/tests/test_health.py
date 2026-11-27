def test_health_reports_core_fields(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["database"]["status"] == "ok"
    assert body["memory_rss_mb"] > 0
    for key in ("version", "model_version", "queue_depth", "last_tick_at", "clock_offset_seconds"):
        assert key in body


def test_unknown_route_uses_json_error_model(client):
    r = client.get("/api/does-not-exist")
    assert r.status_code == 404
    err = r.json()["error"]
    assert set(err) >= {"code", "message", "request_id"}
