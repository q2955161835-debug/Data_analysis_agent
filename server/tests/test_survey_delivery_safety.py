from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.core.db import Base, SessionLocal
from app.engine.survey.chain import run_survey_analysis
from app.models.deliverable import DeliverableVersion
from app.models.project import Project
from app.models.user import User
from app.schemas import SurveyAnalysisIn
from tests.test_auth import auth_headers
from tests.test_survey_chain_api import _analysis_payload, _create_project, _upload


def test_deliverable_model_rejects_duplicate_project_kind_version(client):
    headers = auth_headers(client)
    project_id = _create_project(client, headers)

    with SessionLocal() as db:
        db.add(
            DeliverableVersion(
                project_id=project_id,
                kind="report_docx",
                filename="report-v1.docx",
                version=1,
            )
        )
        db.commit()
        db.add(
            DeliverableVersion(
                project_id=project_id,
                kind="report_docx",
                filename="duplicate-v1.docx",
                version=1,
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()


def test_existing_sqlite_schema_upgrade_repairs_duplicates_and_is_idempotent(tmp_path):
    from app.core.db import ensure_deliverable_version_uniqueness

    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.sqlite3'}")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            """
            CREATE TABLE deliverable_versions (
                id INTEGER PRIMARY KEY,
                project_id INTEGER NOT NULL,
                kind VARCHAR(30) NOT NULL,
                filename VARCHAR(300) NOT NULL,
                version INTEGER NOT NULL,
                note VARCHAR(300) NOT NULL DEFAULT '',
                created_at DATETIME
            )
            """
        )
        conn.exec_driver_sql(
            """
            INSERT INTO deliverable_versions
                (id, project_id, kind, filename, version)
            VALUES
                (1, 7, 'report_docx', 'a.docx', 1),
                (2, 7, 'report_docx', 'b.docx', 1),
                (3, 7, 'report_docx', 'c.docx', 2)
            """
        )

    ensure_deliverable_version_uniqueness(engine)
    ensure_deliverable_version_uniqueness(engine)

    with engine.begin() as conn:
        versions = conn.execute(
            text(
                """
                SELECT version
                FROM deliverable_versions
                WHERE project_id = 7 AND kind = 'report_docx'
                ORDER BY version
                """
            )
        ).scalars().all()
        assert versions == [1, 2, 3]
        with pytest.raises(IntegrityError):
            conn.execute(
                text(
                    """
                    INSERT INTO deliverable_versions
                        (project_id, kind, filename, version)
                    VALUES (7, 'report_docx', 'duplicate.docx', 1)
                    """
                )
            )


def test_concurrent_analyses_allocate_distinct_versions(
    tmp_path, monkeypatch
):
    import app.engine.survey.chain as chain_module

    engine = create_engine(
        f"sqlite:///{tmp_path / 'concurrent.sqlite3'}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(engine)
    LocalSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with LocalSession() as db:
        user = User(email="parallel@test.com", password_hash="hash", display_name="parallel")
        db.add(user)
        db.commit()
        project = Project(
            user_id=user.id,
            name="并发问卷",
            business_line="survey",
        )
        db.add(project)
        db.commit()
        user_id = user.id
        project_id = project.id

    workdir = tmp_path / "project"
    (workdir / "uploads").mkdir(parents=True)
    (workdir / "outputs").mkdir()
    (workdir / "uploads" / "survey.csv").write_text("score\n1\n2\n3\n", encoding="utf-8")
    build_barrier = Barrier(2)

    def _build_report(result, out_path, title):
        build_barrier.wait(timeout=10)
        Path(out_path).write_bytes(b"docx")

    monkeypatch.setattr(chain_module, "project_workdir", lambda _project_id: workdir)
    monkeypatch.setattr(chain_module, "build_survey_report", _build_report)

    def _run_once():
        with LocalSession() as db:
            return run_survey_analysis(
                db,
                db.get(User, user_id),
                db.get(Project, project_id),
                SurveyAnalysisIn(filename="survey.csv"),
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _index: _run_once(), range(2)))

    assert sorted(result["deliverable"]["version"] for result in results) == [1, 2]
    assert sorted(path.name for path in (workdir / "outputs").glob("*.docx")) == [
        "问卷分析报告_v1.docx",
        "问卷分析报告_v2.docx",
    ]


def test_report_is_built_in_unique_temp_file_then_atomically_published(
    client, monkeypatch
):
    import app.engine.survey.chain as chain_module

    observed_paths: list[Path] = []

    def _build_report(result, out_path, title):
        path = Path(out_path)
        observed_paths.append(path)
        assert path.name != "问卷分析报告_v1.docx"
        assert not (path.parent / "问卷分析报告_v1.docx").exists()
        path.write_bytes(b"complete-docx")

    monkeypatch.setattr(chain_module, "build_survey_report", _build_report)
    headers = auth_headers(client)
    project_id = _create_project(client, headers)
    filename = _upload(client, headers, project_id)

    response = client.post(
        f"/api/projects/{project_id}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert response.status_code == 200
    assert len(observed_paths) == 1
    final_path = observed_paths[0].parent / "问卷分析报告_v1.docx"
    assert final_path.read_bytes() == b"complete-docx"
    assert not observed_paths[0].exists()


def test_partial_report_and_reserved_row_are_cleaned_on_storage_failure(
    client, monkeypatch
):
    import app.engine.survey.chain as chain_module

    observed_paths: list[Path] = []

    def _build_report(result, out_path, title):
        path = Path(out_path)
        observed_paths.append(path)
        path.write_bytes(b"partial")
        raise OSError("disk path and secret detail")

    monkeypatch.setattr(chain_module, "build_survey_report", _build_report)
    headers = auth_headers(client)
    project_id = _create_project(client, headers)
    filename = _upload(client, headers, project_id)

    response = client.post(
        f"/api/projects/{project_id}/analyses/survey",
        json=_analysis_payload(filename),
        headers=headers,
    )

    assert response.status_code == 500
    assert response.json()["detail"] == "服务器内部错误，请稍后重试"
    assert "disk path" not in response.text
    assert client.get(
        f"/api/projects/{project_id}/deliverables", headers=headers
    ).json() == []
    assert observed_paths
    assert list(observed_paths[0].parent.iterdir()) == []


def test_cleanup_keeps_version_reserved_until_old_final_path_is_removed(
    tmp_path, monkeypatch
):
    engine = create_engine(f"sqlite:///{tmp_path / 'cleanup-order.sqlite3'}")
    Base.metadata.create_all(engine)
    LocalSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with LocalSession() as db:
        row = DeliverableVersion(
            project_id=1,
            kind="report_docx",
            filename="问卷分析报告_v1.docx",
            version=1,
        )
        db.add(row)
        db.commit()
        row_id = row.id

    output_dir = tmp_path / "outputs"
    output_dir.mkdir()
    temp_path = output_dir / ".report.tmp.docx"
    final_path = output_dir / "问卷分析报告_v1.docx"
    temp_path.write_bytes(b"old-temp")
    final_path.write_bytes(b"old-final")
    original_unlink = Path.unlink
    publish_outcome: list[str] = []

    def _racing_unlink(path, missing_ok=False):
        if path == final_path:
            with LocalSession() as contender:
                contender.add(
                    DeliverableVersion(
                        project_id=1,
                        kind="report_docx",
                        filename=final_path.name,
                        version=1,
                    )
                )
                try:
                    contender.commit()
                except IntegrityError:
                    contender.rollback()
                    publish_outcome.append("blocked")
                else:
                    final_path.write_bytes(b"newer-valid-report")
                    publish_outcome.append("published")
        return original_unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", _racing_unlink)

    from app.engine.survey.chain import _cleanup_failed_delivery

    with LocalSession() as db:
        _cleanup_failed_delivery(
            db,
            db.get(DeliverableVersion, row_id),
            temp_path,
            final_path,
        )

    assert publish_outcome == ["blocked"]
    with LocalSession() as db:
        assert db.query(DeliverableVersion).count() == 0
    assert not temp_path.exists()
    assert not final_path.exists()


def test_cleanup_preserves_version_reservation_when_final_unlink_fails(
    tmp_path, monkeypatch
):
    engine = create_engine(f"sqlite:///{tmp_path / 'cleanup-unlink-failure.sqlite3'}")
    Base.metadata.create_all(engine)
    LocalSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with LocalSession() as db:
        row = DeliverableVersion(
            project_id=1,
            kind="report_docx",
            filename="问卷分析报告_v1.docx",
            version=1,
        )
        db.add(row)
        db.commit()
        row_id = row.id

    output_dir = tmp_path / "outputs"
    output_dir.mkdir()
    temp_path = output_dir / ".report.tmp.docx"
    final_path = output_dir / "问卷分析报告_v1.docx"
    temp_path.write_bytes(b"old-temp")
    final_path.write_bytes(b"old-final")
    original_unlink = Path.unlink

    def _deny_final_unlink(path, missing_ok=False):
        if path == final_path:
            raise PermissionError("simulated locked final report")
        return original_unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", _deny_final_unlink)

    from app.engine.survey.chain import _cleanup_failed_delivery

    with LocalSession() as db:
        _cleanup_failed_delivery(
            db,
            db.get(DeliverableVersion, row_id),
            temp_path,
            final_path,
        )

    with LocalSession() as db:
        reserved = db.get(DeliverableVersion, row_id)
        assert reserved is not None
        assert reserved.version == 1
    assert not temp_path.exists()
    assert final_path.read_bytes() == b"old-final"
