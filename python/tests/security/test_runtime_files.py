import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from PIL import Image
import pytest

from da_worker.security.runtime_files import worker_runtime_files


def test_runtime_files_stay_in_task_and_restore_environment_on_failure(tmp_path, monkeypatch):
    monkeypatch.setenv('MPLCONFIGDIR', 'prior-setting')
    previous_tempdir = tempfile.tempdir
    with pytest.raises(RuntimeError, match='operation failed'):
        with worker_runtime_files(tmp_path) as scratch:
            assert scratch.is_relative_to(tmp_path / 'try')
            assert tempfile.gettempdir() == str(scratch)
            for key in ('MPLCONFIGDIR', 'TMPDIR', 'TEMP', 'TMP', 'XDG_CACHE_HOME'):
                assert Path(os.environ[key]).is_relative_to(scratch)
            (scratch / 'temporary-data').write_text('owned')
            raise RuntimeError('operation failed')
    assert not scratch.exists()
    assert os.environ['MPLCONFIGDIR'] == 'prior-setting'
    assert tempfile.tempdir == previous_tempdir


@pytest.mark.skipif(os.name == 'nt', reason='POSIX symlink creation; Windows reparse guard has separate coverage')
def test_runtime_files_reject_symlink_before_external_write(tmp_path):
    task = tmp_path / 'task'
    outside = tmp_path / 'outside'
    task.mkdir()
    outside.mkdir()
    (task / 'try').symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match='reparse'):
        with worker_runtime_files(task):
            raise AssertionError('must not enter')
    assert not list(outside.iterdir())


def test_guarded_cli_writes_openable_chart_and_cleans_private_cache(tmp_path):
    source = tmp_path / 'input/data.csv'
    source.parent.mkdir()
    content = b'period,value\nQ1,1\nQ2,3\n'
    source.write_bytes(content)
    request = {
        'schemaVersion':'1.0', 'taskRoot':str(tmp_path), 'stageId':'report', 'runId':'guard-chart',
        'capability':'delivery', 'operation':'delivery.package',
        'inputs':[{'path':'input/data.csv','mediaType':'text/csv','sha256':hashlib.sha256(content).hexdigest()}],
        'parameters':{'title':'Quarterly results','language':'en','formats':['png','docx'],
            'sections':[{'kind':'chart','title':'Values','sourceArtifacts':['input/data.csv'],'fields':['period','value']}]},
        'outputDir':'output/candidate/guard-chart', 'limits':{'timeoutSeconds':30,'maxOutputBytes':20000000},
    }
    request_file = tmp_path/'request.json'
    response_file = tmp_path/'response.json'
    request_file.write_text(json.dumps(request), encoding='utf-8')
    external_cache = tmp_path / 'must-not-use-cache'
    environment = {**os.environ, 'PYTHONPATH':str(Path(__file__).resolve().parents[2]), 'MPLCONFIGDIR':str(external_cache)}
    result = subprocess.run([sys.executable,'-m','da_worker.cli','run','--request',str(request_file),'--response',str(response_file)],
                            env=environment,capture_output=True,text=True,timeout=40)
    assert result.returncode == 0, result.stderr
    response = json.loads(response_file.read_text(encoding='utf-8'))
    assert response['status'] == 'ok', response
    for artifact in response['artifacts']:
        file = tmp_path/artifact['path']
        assert hashlib.sha256(file.read_bytes()).hexdigest() == artifact['sha256']
    chart = next(item for item in response['artifacts'] if item['mediaType']=='image/png')
    with Image.open(tmp_path/chart['path']) as picture:
        picture.verify()
        assert picture.width >= 1000
    assert source.read_bytes() == content
    assert not external_cache.exists()
    assert not list((tmp_path/'try').iterdir())
