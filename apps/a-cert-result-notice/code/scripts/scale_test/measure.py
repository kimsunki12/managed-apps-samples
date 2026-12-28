"""처리 스크립트 한 개를 자식 프로세스로 돌려 걸린 시간 · CPU 시간 · 최대 메모리를 잰다.

실제 운영에서 Agent가 `python3 scripts/<이름>.py ...`로 한 번에 하나씩 돌리는 모양과 같게 스크립트마다 새 프로세스로 실행한다.
스크립트 파일은 고치지 않는다. 자식 프로세스가 runpy로 대상 스크립트를 `__main__`처럼 실행하고, 끝난 뒤 자기 프로세스의 최대 메모리를 읽는다.

최대 메모리는 Windows에서는 PeakWorkingSetSize(작업 집합 최대치), 그 밖의 OS에서는 ru_maxrss다. 같은 PC에서 비교하는 용도의 값이다.
"""

import json
import os
import runpy
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.dont_write_bytecode = True


def peak_memory_bytes():
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        kernel32, psapi = ctypes.WinDLL("kernel32"), ctypes.WinDLL("psapi")
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        counters = Counters()
        counters.cb = ctypes.sizeof(Counters)
        if not psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return None
        return int(counters.PeakWorkingSetSize)
    import resource

    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return int(peak if sys.platform == "darwin" else peak * 1024)


def child(target, metrics_path, arguments):
    started, cpu_started = time.perf_counter(), time.process_time()
    sys.argv = [target, *arguments]
    sys.path.insert(0, str(Path(target).resolve().parent))
    code = 0
    try:
        runpy.run_path(target, run_name="__main__")
    except SystemExit as error:
        code = error.code if isinstance(error.code, int) else (0 if error.code is None else 1)
    Path(metrics_path).write_text(json.dumps({
        "exitCode": code, "scriptSeconds": time.perf_counter() - started,
        "cpuSeconds": time.process_time() - cpu_started, "peakMemoryBytes": peak_memory_bytes(),
    }), encoding="utf-8")
    return code


def run(target, arguments, timeout=None):
    """대상 스크립트를 새 프로세스로 실행하고 {exitCode, wallSeconds, cpuSeconds, peakMemoryBytes, timedOut, stdout, stderr}를 돌려준다.

    wallSeconds는 파이썬 시작 · import까지 포함한 바깥쪽 시간이다. timeout(초)을 넘기면 프로세스를 끝내고 timedOut=True로 돌려준다."""
    with tempfile.TemporaryDirectory(prefix="scale-measure-") as folder:
        metrics_path = Path(folder) / "metrics.json"
        command = [sys.executable, str(Path(__file__).resolve()), "--child", str(target), str(metrics_path), *map(str, arguments)]
        environment = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8"}
        started = time.perf_counter()
        try:
            done = subprocess.run(command, capture_output=True, timeout=timeout, env=environment, encoding="utf-8", errors="replace")
        except subprocess.TimeoutExpired as expired:
            partial = expired.stdout.decode("utf-8", "replace") if isinstance(expired.stdout, bytes) else (expired.stdout or "")
            return {"exitCode": None, "wallSeconds": time.perf_counter() - started, "cpuSeconds": None, "peakMemoryBytes": None,
                    "timedOut": True, "stdout": partial, "stderr": ""}
        wall = time.perf_counter() - started
        metrics = json.loads(metrics_path.read_text(encoding="utf-8")) if metrics_path.exists() else {}
    return {
        "exitCode": metrics.get("exitCode", done.returncode), "wallSeconds": wall, "cpuSeconds": metrics.get("cpuSeconds"),
        "peakMemoryBytes": metrics.get("peakMemoryBytes"), "timedOut": False, "stdout": done.stdout, "stderr": done.stderr,
    }


if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "--child":
        sys.exit(child(sys.argv[2], sys.argv[3], sys.argv[4:]))
    print("이 파일은 run_scale_test.py가 불러 쓴다. 직접 실행하지 않는다.", file=sys.stderr)
    sys.exit(2)
