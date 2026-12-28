# STU IQ 앱 — 로컬 편집

Copilot Studio 로 만든 **ABS STU IQ 대시보드** 를 내 PC 에서 고치는 곳.

```
appId          <APP_ID>
repositoryId   <REPO_ID>
play           https://play.preview.managedapps.cloud.microsoft/apps/<APP_ID>
```

---

## 처음 한 번

이미 끝났습니다. `src/` 에 소스가 있고 `npm install` 까지 돼 있습니다.

> 나중에 `node_modules` 를 지우고 다시 깔면 esbuild 가 막힙니다. 그때만 —
> ```powershell
> cd src ; npm approve-scripts esbuild ; npm rebuild esbuild ; git checkout -- package.json
> ```
> 마지막 `git checkout` 을 꼭 하세요. `approve-scripts` 가 `package.json` 을 고치는데,
> 클라우드 빌드는 bun 을 쓰므로 그 줄이 올라가면 안 됩니다.

---

## 매일 쓰는 것

```powershell
.\pull.ps1      최신 받기
.\check.ps1     타입 · 빌드 검사
.\push.ps1 "메시지"    커밋 + 올리기
```

올린 뒤 **Copilot Studio 에서 「게시」** 를 눌러야 팀원 화면에 반영됩니다.

---

## 왜 스크립트가 필요한가

이 저장소는 GitHub 가 아니라 **Power Platform 환경 API** 입니다.
매번 토큰을 헤더에 넣어야 해서 `git pull` 만으로는 안 됩니다.

```
git -c http.extraHeader="Authorization: Bearer <토큰>" pull
```

스크립트가 `az account get-access-token` 으로 토큰을 받아 붙여 줍니다.
토큰은 파일에 저장하지 않습니다 — 쓸 때마다 새로 받습니다.

> `az login` 이 풀리면 스크립트가 알려 줍니다. 그때만 다시 로그인하면 됩니다.

---

## 고쳐도 되는 곳

```
src/pages/home.tsx              탭 오케스트레이터
                                ⚠ export function HomePage() 이름은 그대로 둘 것
src/components/stuiq/*.tsx      탭 5개 화면
src/lib/stuiq.ts                SharePoint 읽기 · 쓰기
src/lib/stuiq-format.ts         표시 형식 · 용어
src/routes.tsx                  라우팅
```

## 건드리면 안 되는 곳 (AGENTS.md 기준 LOCKED)

```
generated/                      커넥터 자동 생성 코드
src/App.tsx
src/main.tsx
src/lib/console-capture.ts
```

커넥터를 바꾸려면 손으로 고치지 말고 `npx ms app add data-source` 로 다시 만듭니다.

---

## 명세

화면이 무엇을 보여줘야 하는지는 옆 폴더에 있습니다.

```
ABS_IQ\0820\앱_명세서.md
```
