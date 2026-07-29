from pathlib import Path


def test_settings_env_file_is_repo_root_independent_of_cwd(tmp_path, monkeypatch):
    from app.core.config import Settings

    expected = Path(__file__).resolve().parents[2] / ".env"
    configured = Path(Settings.model_config["env_file"])

    assert configured.is_absolute()
    assert configured == expected

    monkeypatch.chdir(tmp_path)
    assert Path(Settings.model_config["env_file"]) == expected
