from fastapi.testclient import TestClient

from app.core.config import settings


def test_cors_allows_configured_origin_with_credentials_and_headers(monkeypatch):
    monkeypatch.setattr(settings, "cors_origins", "http://localhost:3000,http://127.0.0.1:3000")

    from app.main import create_app

    client = TestClient(create_app())
    response = client.options(
        "/api/admin/users",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "GET" in response.headers["access-control-allow-methods"]
    assert "authorization" in response.headers["access-control-allow-headers"].lower()
    assert "content-type" in response.headers["access-control-allow-headers"].lower()


def test_cors_rejects_unconfigured_origin(monkeypatch):
    monkeypatch.setattr(settings, "cors_origins", "http://localhost:3000")

    from app.main import create_app

    client = TestClient(create_app())
    response = client.options(
        "/api/admin/users",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "GET",
        },
    )

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers
