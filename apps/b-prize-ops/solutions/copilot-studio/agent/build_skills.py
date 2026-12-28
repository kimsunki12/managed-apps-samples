"""스킬 4개를 Copilot Studio 업로드용 zip 으로 묶는다.
원본은 한 곳에만 두고 빌드 때 스킬 폴더로 복사한다.
  - engine/allocate.py      → fabrikam-allocation/scripts/
  - agent/common/sp_items.py → 모든 스킬의 scripts/ (SharePoint 응답 정규화·필터)
사용법: python agent\\build_skills.py  →  agent\\dist\\*.zip
"""
import os
import shutil
import zipfile

A = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.path.join(A, "..", "engine")
SKILLS = os.path.join(A, "skills")
DIST = os.path.join(A, "dist")

shutil.copy(os.path.join(ENGINE, "allocate.py"), os.path.join(SKILLS, "fabrikam-allocation", "scripts", "allocate.py"))
for name in os.listdir(SKILLS):
    if os.path.isfile(os.path.join(SKILLS, name, "SKILL.md")):
        os.makedirs(os.path.join(SKILLS, name, "scripts"), exist_ok=True)
        shutil.copy(os.path.join(A, "common", "sp_items.py"), os.path.join(SKILLS, name, "scripts", "sp_items.py"))
os.makedirs(DIST, exist_ok=True)
for name in sorted(os.listdir(SKILLS)):
    src = os.path.join(SKILLS, name)
    if not os.path.isfile(os.path.join(src, "SKILL.md")):
        continue
    out = os.path.join(DIST, f"{name}.zip")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for root, dirs, files in os.walk(src):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for f in files:
                p = os.path.join(root, f)
                z.write(p, os.path.relpath(p, src).replace(os.sep, "/"))  # SKILL.md 가 zip 루트에 있어야 업로드됨
    print(out, os.path.getsize(out), "bytes")
