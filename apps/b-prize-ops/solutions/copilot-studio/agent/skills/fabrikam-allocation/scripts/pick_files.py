"""SalesData 라이브러리 목록에서 이벤트 주차에 맞는 실적·운영계획 파일 1개를 고른다 (앱 pickWeekFile 과 같음).

사용법:
  python pick_files.py salesdata.json [page2.json ...] --kind 실적|운영계획 --start YYYY-MM-DD [--out picked.json]

- 실적: DataType 예매실적 (DataType 이 비면 screen_plan_·sales_daily_ 가 아닌 CSV). 이벤트 시작일 전날까지 끝나는 파일 중 마지막 날이 가장 늦은 것
        (이름 sales_summary_YYYYMMDD_YYYYMMDD[_N].csv 의 끝 날짜, 없으면 YearWeek 의 일요일)
        이름·YearWeek 에 sample·test 가 든 시험 파일은 빼고, 앱에서 올린 실적이 하나도 없을 때만 쓴다 (WARN 에 파일 이름)
- 운영계획: DataType 상영스케줄 (비면 이름 screen_plan_). 이벤트 시작일이 든 주차(YearWeek, 없으면 이름의 날짜 + 7일) 파일
- CSV 만 보고 /원본/ 폴더는 뺀다
- 맞는 파일이 없으면 가까운 파일을 고르고 WARN 을 출력한다. 하나도 없으면 NONE 을 출력하고 picked.json 의 file 은 null.

출력: picked.json = {"file": {name, yearWeek, modified, webUrl, id} | null, "week", "warning"}
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from allocate import pick_week_file  # noqa: E402
from sp_items import load_obj  # noqa: E402

DATA_TYPE = {"실적": "예매실적", "운영계획": "상영스케줄"}


def _val(x):
    if isinstance(x, dict):
        x = x.get("Value")
    return "" if x is None else str(x).strip()


def _load(path):
    with open(path, encoding="utf-8-sig") as f:
        text = f.read()
    try:
        return json.loads(text)
    except ValueError:
        return text


def _is_kind(name, path, dtype, kind):
    # 앱 isSalesSummary / 운영계획 고르기와 같음: 정리 CSV 만, 원본 폴더 제외, DataType 이 비면 이름으로
    if not name.lower().endswith(".csv") or "/원본/" in path:
        return False
    if dtype:
        return dtype == DATA_TYPE[kind]
    low = name.lower()
    return low.startswith("screen_plan_") if kind == "운영계획" else not low.startswith(("screen_plan_", "sales_daily_"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--kind", required=True, choices=tuple(DATA_TYPE))
    ap.add_argument("--start", required=True)
    ap.add_argument("--out", default="")
    a = ap.parse_args()

    items = []
    for p in a.files:
        items += load_obj(_load(p))
    files = []
    for it in items:
        name = _val(it.get("FileLeafRef") or it.get("{FilenameWithExtension}") or it.get("Name") or it.get("name"))
        path = _val(it.get("FileRef") or it.get("{FullPath}") or it.get("webUrl"))
        if not _is_kind(name, path, _val(it.get("DataType")), a.kind):
            continue
        files.append({"name": name, "yearWeek": _val(it.get("YearWeek")), "modified": _val(it.get("Modified")),
                      "webUrl": _val(it.get("webUrl")) or path, "id": _val(it.get("id") or it.get("ID"))})
    r = pick_week_file(files, a.kind, a.start)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump(r, f, ensure_ascii=False, indent=1)
    if r["file"] is None:
        print("NONE", r["warning"])
        return
    print("FILE", r["file"]["name"], r["file"]["webUrl"])
    print("WEEK", r["week"] or "-")
    if r["warning"]:
        print("WARN", r["warning"])


if __name__ == "__main__":
    main()
