"""OS resource limits for a dedicated Worker process, never an embedded caller."""
from __future__ import annotations

import os
import sys
from pathlib import Path

DEFAULT_MEMORY_BYTES = 2 * 1024**3
MIN_MEMORY_BYTES = 64 * 1024**2
MAX_MEMORY_BYTES = 8 * 1024**3

# A non-inheritable Windows handle is deliberately kept until process exit.
# The OS closes it then, terminating any remaining members of this private job.
_job_handle: int | None = None


class ResourceGuardError(PermissionError):
    pass


def enforce_worker_resources(max_memory_bytes: int = DEFAULT_MEMORY_BYTES) -> None:
    if type(max_memory_bytes) is not int or not MIN_MEMORY_BYTES <= max_memory_bytes <= MAX_MEMORY_BYTES:
        raise ResourceGuardError('WORKER_MEMORY_LIMIT_INVALID')
    for key in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS'):
        os.environ[key] = '1'
    try:
        if os.name == 'nt':
            _windows_job(max_memory_bytes)
        elif sys.platform.startswith('linux'):
            import resource
            soft, hard = resource.getrlimit(resource.RLIMIT_AS)
            limit = min(max_memory_bytes, hard) if hard != resource.RLIM_INFINITY else max_memory_bytes
            if soft != resource.RLIM_INFINITY:
                limit = min(limit, soft)
            resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
        else:
            raise ResourceGuardError('WORKER_RESOURCE_PLATFORM_UNSUPPORTED')
        _restrict_subprocesses()
    except (OSError, ValueError) as exc:
        raise ResourceGuardError('WORKER_RESOURCE_GUARD_UNAVAILABLE') from exc


def _restrict_subprocesses() -> None:
    # Registered operations need only Playwright's bundled Node driver. In
    # particular, Windows Store/venv launchers can activate processes outside
    # the inherited job. They must never be used as a Worker escape path.
    import importlib.util
    spec = importlib.util.find_spec('playwright')
    permitted = None
    if spec is not None and spec.origin is not None:
        driver = Path(spec.origin).parent / 'driver' / ('node.exe' if os.name == 'nt' else 'node')
        if driver.is_file():
            permitted = driver.resolve(strict=True)

    def audit(event, args):
        if event != 'subprocess.Popen':
            return
        executable = args[0]
        try:
            candidate = Path(os.fsdecode(executable))
            allowed = candidate.is_absolute() and permitted is not None and candidate.resolve(strict=True) == permitted
        except (OSError, TypeError, ValueError):
            allowed = False
        if not allowed:
            raise ResourceGuardError('WORKER_SUBPROCESS_DENIED')

    sys.addaudithook(audit)


def _windows_job(max_memory_bytes: int) -> None:
    import ctypes as c
    from ctypes import wintypes as w

    global _job_handle
    if _job_handle is not None:
        raise ResourceGuardError('WORKER_RESOURCE_GUARD_ALREADY_SET')

    class BasicLimits(c.Structure):
        _fields_ = [('PerProcessUserTimeLimit', c.c_longlong), ('PerJobUserTimeLimit', c.c_longlong),
                    ('LimitFlags', w.DWORD), ('MinimumWorkingSetSize', c.c_size_t),
                    ('MaximumWorkingSetSize', c.c_size_t), ('ActiveProcessLimit', w.DWORD),
                    ('Affinity', c.c_size_t), ('PriorityClass', w.DWORD), ('SchedulingClass', w.DWORD)]

    class IOCounters(c.Structure):
        _fields_ = [(name, c.c_ulonglong) for name in ('ReadOperationCount', 'WriteOperationCount',
                    'OtherOperationCount', 'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount')]

    class ExtendedLimits(c.Structure):
        _fields_ = [('BasicLimitInformation', BasicLimits), ('IoInfo', IOCounters),
                    ('ProcessMemoryLimit', c.c_size_t), ('JobMemoryLimit', c.c_size_t),
                    ('PeakProcessMemoryUsed', c.c_size_t), ('PeakJobMemoryUsed', c.c_size_t)]

    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
    kernel.SetInformationJobObject.restype = w.BOOL
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    kernel.AssignProcessToJobObject.restype = w.BOOL
    kernel.GetCurrentProcess.argtypes = []
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    kernel.CloseHandle.restype = w.BOOL
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        raise c.WinError(c.get_last_error())
    try:
        limits = ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = 0x200 | 0x2000  # JOB_MEMORY | KILL_ON_JOB_CLOSE
        limits.JobMemoryLimit = max_memory_bytes
        if not kernel.SetInformationJobObject(handle, 9, c.byref(limits), c.sizeof(limits)):
            raise c.WinError(c.get_last_error())
        if not kernel.AssignProcessToJobObject(handle, kernel.GetCurrentProcess()):
            raise c.WinError(c.get_last_error())
    except BaseException:
        kernel.CloseHandle(handle)
        raise
    _job_handle = handle
