"""공개 저장소에는 docs/ 폴더가 빠져 있어서, 그 문서를 읽는 검사는 실패 대신 건너뜀으로 처리한다."""
from pathlib import Path

import pytest

DOCS = Path(__file__).resolve().parents[1] / "docs"


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    if DOCS.exists() or call.excinfo is None or not call.excinfo.errisinstance(FileNotFoundError):
        return
    missing = Path(getattr(call.excinfo.value, "filename", "") or "")
    if DOCS in missing.parents:
        report.outcome = "skipped"
        report.longrepr = (str(item.path), item.location[1] or 0, f"Skipped: 공개본에서 뺀 문서 docs/{missing.name}")
