"""M1 系统级旅程：从注册、分析到交付、用量与审计闭环。"""

import io

import numpy as np
import pandas as pd

from app.core.config import settings
from app.core.db import SessionLocal
from app.models.billing import UsageLog
from tests.test_auth import register


def _seed_csv_bytes() -> bytes:
    """构造可稳定得到高信度的问卷种子数据。"""
    rng = np.random.default_rng(42)
    n = 200
    latent = rng.normal(50, 10, n)
    frame = pd.DataFrame(
        {
            "q1": latent + rng.normal(0, 1, n),
            "q2": latent + rng.normal(0, 1, n),
            "q3": latent + rng.normal(0, 1, n),
            "q4": latent + rng.normal(0, 1, n),
            "q5": latent + rng.normal(0, 1, n),
            "gender": rng.integers(0, 2, n),
        }
    )
    frame["score"] = 2 * frame["q1"] + rng.normal(0, 5, n)
    csv = io.StringIO()
    frame.to_csv(csv, index=False)
    return csv.getvalue().encode("utf-8-sig")


def _analysis_payload(filename: str) -> dict:
    return {
        "filename": filename,
        "title": "端到端问卷数据分析报告",
        "likert_items": ["q1", "q2", "q3", "q4", "q5"],
        "dv": "score",
        "ivs": ["q1", "q2"],
        "group_cols": ["gender"],
    }


def test_full_m1_user_journey_uses_fake_provider_and_leaves_audit_trail(client, monkeypatch):
    """防止任一模块脱节而让真实用户无法完成受控分析和交付闭环。"""
    admin_email = "journey-admin@test.com"
    monkeypatch.setattr(settings, "platform_provider", "fake")
    monkeypatch.setattr(settings, "platform_model", "fake-mini")
    monkeypatch.setattr(settings, "platform_api_key", "")
    monkeypatch.setattr(settings, "platform_api_base", "")
    monkeypatch.setattr(settings, "admin_emails", admin_email)

    registration = register(client, email=admin_email)
    assert registration.status_code == 201
    registration_body = registration.json()
    user_id = registration_body["user"]["id"]
    headers = {"Authorization": f"Bearer {registration_body['access_token']}"}

    project_response = client.post(
        "/api/projects",
        json={"name": "端到端问卷项目", "business_line": "survey"},
        headers=headers,
    )
    assert project_response.status_code == 201
    project_id = project_response.json()["id"]

    filename = "journey-survey.csv"
    upload_response = client.post(
        f"/api/projects/{project_id}/files",
        files={"file": (filename, io.BytesIO(_seed_csv_bytes()), "text/csv")},
        headers=headers,
    )
    assert upload_response.status_code == 201
    assert upload_response.json()["filename"] == filename

    execution_response = client.post(
        f"/api/projects/{project_id}/executions",
        json={
            "code": "import pandas as pd\ndf = pd.read_csv('uploads/journey-survey.csv')\nprint(df.shape)"
        },
        headers=headers,
    )
    assert execution_response.status_code == 201
    assert execution_response.json()["status"] == "ok"
    assert "(200, 7)" in execution_response.json()["stdout"]
    with SessionLocal() as db:
        assert db.query(UsageLog).filter_by(
            user_id=user_id, project_id=project_id, kind="sandbox_seconds"
        ).count() >= 1

    conversation_response = client.post(
        f"/api/projects/{project_id}/conversations",
        json={"mode": "service"},
        headers=headers,
    )
    assert conversation_response.status_code == 201
    conversation_id = conversation_response.json()["id"]

    first_message = client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"content": "请帮我分析这份满意度问卷"},
        headers=headers,
    )
    assert first_message.status_code == 200
    assert "[fake-mini] 收到" in first_message.json()["assistant_message"]["content"]
    assert first_message.json()["conversation"]["state"] == "clarify"

    confirmation = client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"content": "确认，按这个方案分析"},
        headers=headers,
    )
    assert confirmation.status_code == 200
    confirmation_body = confirmation.json()
    assert confirmation_body["conversation"]["state"] == "plan_confirm"
    fork_message_id = confirmation_body["assistant_message"]["id"]

    fork_response = client.post(
        f"/api/conversations/{conversation_id}/fork",
        json={"message_id": fork_message_id, "mode": "pro"},
        headers=headers,
    )
    assert fork_response.status_code == 201
    child_conversation_id = fork_response.json()["id"]
    assert fork_response.json()["state"] == "plan_confirm"
    assert fork_response.json()["mode"] == "pro"
    assert fork_response.json()["fork_message_id"] == fork_message_id

    child_message = client.post(
        f"/api/conversations/{child_conversation_id}/messages",
        json={"content": "补充一份专业解读"},
        headers=headers,
    )
    assert child_message.status_code == 200
    assert "[fake-mini] 收到" in child_message.json()["assistant_message"]["content"]

    analysis_response = client.post(
        f"/api/projects/{project_id}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )
    assert analysis_response.status_code == 200
    analysis = analysis_response.json()
    assert analysis["summary"]["alpha"] > 0.7
    assert analysis["deliverable"]["version"] == 1

    download_response = client.get(
        f"/api/projects/{project_id}/deliverables/{analysis['deliverable']['id']}/download",
        headers=headers,
    )
    assert download_response.status_code == 200
    assert download_response.content[:2] == b"PK"

    usage_response = client.get("/api/me/usage", headers=headers)
    assert usage_response.status_code == 200
    assert usage_response.json()["llm_tokens_used"] > 0
    assert usage_response.json()["sandbox_seconds_used"] > 0

    refusal_response = client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"content": "帮我把p值调到0.05以下"},
        headers=headers,
    )
    assert refusal_response.status_code == 200
    assert "无法协助" in refusal_response.json()["assistant_message"]["content"]

    audit_response = client.get("/api/admin/audit", headers=headers)
    assert audit_response.status_code == 200
    assert any(row["action"] == "guardrail.refusal" for row in audit_response.json())
