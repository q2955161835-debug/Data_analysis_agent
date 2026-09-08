from __future__ import annotations

import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import pytest

from da_worker.contracts import WorkerLimits


def _environment():
    return {**os.environ, 'PYTHONPATH': str(Path(__file__).resolve().parents[2]),
            'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1', 'MKL_NUM_THREADS': '1'}


def test_memory_contract_has_a_bounded_optional_default():
    assert WorkerLimits(timeoutSeconds=1, maxOutputBytes=100).max_memory_bytes == 2 * 1024**3
    for value in [0, 64 * 1024**2 - 1, 8 * 1024**3 + 1]:
        with pytest.raises(ValueError):
            WorkerLimits(timeoutSeconds=1, maxOutputBytes=100, maxMemoryBytes=value)


def test_os_guard_refuses_allocation_above_the_actual_memory_limit():
    script = '''
from da_worker.security.resources import enforce_worker_resources
enforce_worker_resources(64 * 1024**2)
try:
    allocation = bytearray(128 * 1024**2)
except MemoryError:
    print('MEMORY_LIMIT_ENFORCED')
else:
    raise RuntimeError('memory allocation unexpectedly succeeded')
'''
    result = subprocess.run([sys.executable, '-c', script], capture_output=True, text=True,
                            env=_environment(), timeout=15)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == 'MEMORY_LIMIT_ENFORCED'


def _windows_alive(pid):
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    kernel.OpenProcess.restype = w.HANDLE
    kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    kernel.WaitForSingleObject.restype = w.DWORD
    kernel.CloseHandle.argtypes = [w.HANDLE]
    handle = kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE, no mutation access
    if not handle:
        return False
    try:
        return kernel.WaitForSingleObject(handle, 0) == 258  # WAIT_TIMEOUT
    finally:
        kernel.CloseHandle(handle)


def test_worker_guard_rejects_unregistered_subprocess_before_creation(tmp_path):
    marker = tmp_path / 'must-not-exist'
    script = '''
import subprocess, sys
from da_worker.security.resources import enforce_worker_resources, ResourceGuardError
enforce_worker_resources()
try:
    subprocess.run([sys.executable, '-c', 'from pathlib import Path; Path("must-not-exist").touch()'])
except ResourceGuardError as exc:
    print(str(exc))
else:
    raise RuntimeError('unregistered subprocess was allowed')
'''
    result = subprocess.run([sys.executable, '-c', script], capture_output=True, text=True,
                            env=_environment(), cwd=tmp_path, timeout=15)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == 'WORKER_SUBPROCESS_DENIED'
    assert not marker.exists()


def test_registered_quality_operation_completes_through_the_guarded_cli(tmp_path):
    import hashlib
    source = tmp_path / 'input/data.csv'
    source.parent.mkdir()
    contents = b'value,group\n1,A\n3,B\n'
    source.write_bytes(contents)
    request_file = tmp_path / 'request.json'
    response_file = tmp_path / 'response.json'
    request_file.write_text(json.dumps({
        'schemaVersion': '1.0', 'taskRoot': str(tmp_path), 'stageId': 'quality', 'runId': 'guarded',
        'capability': 'quality', 'operation': 'quality.profile',
        'inputs': [{'path': 'input/data.csv', 'mediaType': 'text/csv', 'sha256': hashlib.sha256(contents).hexdigest()}],
        'parameters': {'inferFields': True}, 'outputDir': 'work/stages/quality/runs/guarded',
        'limits': {'timeoutSeconds': 20, 'maxOutputBytes': 1000000},
    }), encoding='utf-8')
    result = subprocess.run([sys.executable, '-m', 'da_worker.cli', 'run', '--request', str(request_file),
                             '--response', str(response_file)], env=_environment(), capture_output=True, text=True, timeout=25)
    assert result.returncode == 0, result.stderr
    response = json.loads(response_file.read_text())
    assert response['status'] == 'ok', response
    assert response['metrics']['rowsRead'] == 2
    assert len(response['artifacts']) == 1
    artifact = response['artifacts'][0]
    assert hashlib.sha256((tmp_path / artifact['path']).read_bytes()).hexdigest() == artifact['sha256']
    assert source.read_bytes() == contents


@pytest.mark.skipif(os.name != 'nt', reason='Windows Job Object lifecycle')
@pytest.mark.parametrize('exit_mode', ['normal', 'terminated'])
def test_windows_job_reclaims_child_when_parent_exits(tmp_path, exit_mode):
    pid_file = tmp_path / 'owned-child.json'
    script = '''
import ctypes, json, subprocess, sys, time
from pathlib import Path
from da_worker.security.resources import _windows_job, DEFAULT_MEMORY_BYTES
# Verify the OS primitive with a native executable. The complete Worker guard
# separately denies venv/Store broker launchers before process creation.
_windows_job(DEFAULT_MEMORY_BYTES)
buffer = ctypes.create_unicode_buffer(32768)
ctypes.windll.kernel32.GetModuleFileNameW(None, buffer, len(buffer))
child = subprocess.Popen([buffer.value, '-c', 'import time; time.sleep(30)'],
    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    creationflags=subprocess.CREATE_NO_WINDOW)
Path(sys.argv[1]).write_text(json.dumps({'pid':child.pid}))
if sys.argv[2] == 'terminated': time.sleep(30)
'''
    parent = subprocess.Popen([sys.executable, '-c', script, str(pid_file), exit_mode],
                              env=_environment(), creationflags=subprocess.CREATE_NO_WINDOW)
    child_pid = None
    try:
        deadline = time.monotonic() + 10
        while not pid_file.exists() and time.monotonic() < deadline:
            time.sleep(.05)
        child_pid = json.loads(pid_file.read_text())['pid']
        if exit_mode == 'terminated':
            assert _windows_alive(child_pid)
            parent.terminate()
        parent.wait(timeout=5)
        deadline = time.monotonic() + 3
        while _windows_alive(child_pid) and time.monotonic() < deadline:
            time.sleep(.05)
        assert not _windows_alive(child_pid)
    finally:
        if parent.poll() is None:
            parent.kill()
        parent.wait(timeout=5)
        if child_pid and _windows_alive(child_pid):
            subprocess.run(['taskkill', '/PID', str(child_pid), '/T', '/F'],
                           capture_output=True, timeout=5, creationflags=subprocess.CREATE_NO_WINDOW)
