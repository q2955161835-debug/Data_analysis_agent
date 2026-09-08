"""Invocation-owned temporary/cache files for the dedicated CLI process."""
from contextlib import contextmanager
import os
from pathlib import Path
import tempfile

from .paths import resolve_in_task


@contextmanager
def worker_runtime_files(task_root: Path):
    directory = resolve_in_task(task_root, 'try')
    directory.mkdir(exist_ok=True)
    directory = resolve_in_task(task_root, 'try', must_exist=True)
    with tempfile.TemporaryDirectory(prefix='worker-runtime-', dir=directory) as temporary:
        values = {key: temporary for key in ('TMPDIR', 'TEMP', 'TMP', 'XDG_CACHE_HOME')}
        values['MPLCONFIGDIR'] = str(Path(temporary) / 'matplotlib')
        previous = {key: os.environ.get(key) for key in values}
        previous_tempdir = tempfile.tempdir
        os.environ.update(values)
        tempfile.tempdir = temporary
        try:
            yield Path(temporary)
        finally:
            tempfile.tempdir = previous_tempdir
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
