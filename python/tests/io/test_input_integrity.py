from __future__ import annotations

import hashlib
from io import BytesIO
import json
from pathlib import Path

import pandas as pd
import pytest

from da_worker.contracts import WorkerRequest
from da_worker.io.artifacts import ArtifactIOError, read_tabular_artifact
from da_worker.runner import run


def _hash(contents: bytes) -> str:
    return hashlib.sha256(contents).hexdigest()


def _source(root: Path, suffix: str) -> tuple[Path, bytes]:
    path = root / 'input' / f'data{suffix}'
    path.parent.mkdir()
    if suffix == '.csv':
        contents = b'value,group\n1,A\n3,B\n'
    else:
        buffer = BytesIO()
        pd.DataFrame({'value': [1, 3], 'group': ['A', 'B']}).to_excel(buffer, index=False)
        contents = buffer.getvalue()
    path.write_bytes(contents)
    return path, contents


@pytest.mark.parametrize('suffix', ['.csv', '.xlsx'])
def test_tabular_snapshot_rejects_stale_hash_before_parsing_or_provenance(tmp_path, suffix):
    path, original = _source(tmp_path, suffix)
    with pytest.raises(ArtifactIOError, match='TABULAR_INPUT_HASH_MISMATCH'):
        read_tabular_artifact(tmp_path, path.relative_to(tmp_path).as_posix(), expected_sha256='0' * 64)
    assert not (tmp_path / 'work').exists()
    assert path.read_bytes() == original
    artifact = read_tabular_artifact(tmp_path, path.relative_to(tmp_path).as_posix(), expected_sha256=_hash(original))
    assert pd.to_numeric(artifact.frame['value']).tolist() == [1, 3]
    assert artifact.sha256 == _hash(original)


@pytest.mark.parametrize('suffix', ['.csv', '.xlsx'])
def test_parser_and_provenance_use_consumed_bytes_when_source_changes(tmp_path, monkeypatch, suffix):
    import da_worker.io.artifacts as io
    path, original = _source(tmp_path, suffix)
    reader = io.read_source_bytes

    def read_then_change(*args, **kwargs):
        contents = reader(*args, **kwargs)
        path.write_bytes(b'changed after the verified read')
        return contents

    monkeypatch.setattr(io, 'read_source_bytes', read_then_change)
    artifact = io.read_tabular_artifact(tmp_path, path.relative_to(tmp_path).as_posix(), expected_sha256=_hash(original))
    assert pd.to_numeric(artifact.frame['value']).tolist() == [1, 3]
    record = json.loads((tmp_path / 'work/provenance/artifacts.jsonl').read_text())
    assert record['sha256'] == artifact.sha256 == _hash(original)
    assert record['bytes'] == len(original)
    assert _hash(path.read_bytes()) != record['sha256']


CASES = [
    ('quality', 'quality.profile', {'inferFields': True}),
    ('quality', 'quality.clean', {'actions': [{'kind': 'trim_text', 'fields': ['group']}]}),
    ('statistics', 'statistics.descriptive', {'fields': ['value']}),
    ('statistics', 'statistics.frequency', {'fields': ['group']}),
    ('statistics', 'statistics.survey.analyze', {'title': 'Snapshot check'}),
    ('econometrics', 'econometrics.panel', {'dependent': 'value', 'predictors': ['x'], 'entity': 'id', 'time': 'time', 'effects': 'pooled', 'covariance': 'robust'}),
    ('enterprise', 'enterprise.kpi', None),
]


@pytest.mark.parametrize('capability,operation,parameters', CASES)
def test_worker_entry_points_reject_declared_hash_mismatch_without_artifacts(tmp_path, capability, operation, parameters):
    path, original = _source(tmp_path, '.csv')
    if parameters is None:
        fixture = Path(__file__).resolve().parents[3] / 'tests/fixtures/data/enterprise-metric-contract.json'
        parameters = json.loads(fixture.read_text(encoding='utf-8'))
    request = WorkerRequest.model_validate({
        'schemaVersion': '1.0', 'taskRoot': str(tmp_path), 'stageId': 'integrity', 'runId': 'hash-test',
        'capability': capability, 'operation': operation,
        'inputs': [{'path': 'input/data.csv', 'mediaType': 'text/csv', 'sha256': '0' * 64}],
        'parameters': parameters, 'outputDir': 'work/stages/integrity/runs/hash-test',
        'limits': {'timeoutSeconds': 30, 'maxOutputBytes': 1000000},
    })
    response = run(request)
    assert response.status == 'error'
    assert response.error.code == 'TABULAR_INPUT_HASH_MISMATCH'
    assert response.artifacts == []
    assert not (tmp_path / 'work').exists()
    assert path.read_bytes() == original


@pytest.mark.parametrize('suffix', ['.csv', '.xlsx', '.json'])
def test_delivery_binds_snapshot_claims_and_rejects_stale_inputs(tmp_path, monkeypatch, suffix):
    import da_worker.capabilities.delivery.package as delivery
    import da_worker.io.artifacts as io
    if suffix == '.json':
        path = tmp_path / 'input/data.json'
        path.parent.mkdir()
        original = b'{"rows":[{"value":1},{"value":3}]}'
        path.write_bytes(original)
    else:
        path, original = _source(tmp_path, suffix)
    media = {'.csv': 'text/csv', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.json': 'application/json'}[suffix]
    request = WorkerRequest.model_validate({
        'schemaVersion': '1.0', 'taskRoot': str(tmp_path), 'stageId': 'delivery', 'runId': 'hash-test',
        'capability': 'delivery', 'operation': 'delivery.package',
        'inputs': [{'path': f'input/data{suffix}', 'mediaType': media, 'sha256': '0' * 64}],
        'parameters': {'title': 'Snapshot report', 'formats': ['docx'], 'sections': [
            {'kind': 'table', 'title': 'Values', 'sourceArtifacts': [f'input/data{suffix}'], 'fields': ['value']},
        ]},
        'outputDir': 'output/candidate/hash-test', 'limits': {'timeoutSeconds': 30, 'maxOutputBytes': 1000000},
    })
    rejected = run(request)
    assert rejected.error.code == 'DELIVERY_INPUT_HASH_MISMATCH'
    assert rejected.artifacts == []
    assert not (tmp_path / 'output').exists()
    assert not (tmp_path / 'work').exists()
    module = delivery if suffix == '.json' else io
    reader = module.read_source_bytes

    def read_then_change(*args, **kwargs):
        contents = reader(*args, **kwargs)
        path.write_bytes(b'changed after the verified read')
        return contents

    monkeypatch.setattr(module, 'read_source_bytes', read_then_change)
    request.inputs[0].sha256 = _hash(original)
    response = run(request)
    assert response.status == 'ok', response.error
    manifest = json.loads((tmp_path / 'output/candidate/hash-test/manifest.json').read_text())
    assert manifest['claimMap']
    assert all(item['sourceSha256'] == _hash(original) for item in manifest['claimMap'])
    records = [json.loads(line) for line in (tmp_path / 'work/provenance/artifacts.jsonl').read_text().splitlines()]
    source_record = next(item for item in records if item['local_path'] == f'input/data{suffix}')
    assert source_record['sha256'] == _hash(original)
    from docx import Document
    table = Document(tmp_path / 'output/candidate/hash-test/report.docx').tables[0]
    assert [row.cells[0].text for row in table.rows[1:]] == ['1', '3']
