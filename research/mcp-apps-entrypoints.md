# Managed Apps 진입점 조사 — MCP Apps 중심

> 조사 기준일: 2026-12-02 · 근거: Microsoft Learn·공식 블로그·MCP 사양 (실제 테스트는 하지 않음)
> 표기: **추정** = 문서에 직접 나오지 않고 문서를 바탕으로 판단한 내용 / **확인 안 됨** = 문서에서 찾지 못한 내용

---

## 3줄 요약

1. **MCP Apps는 지금 M365 Copilot 채팅과 Copilot Cowork에서 쓸 수 있습니다.** 다만 Managed App을 그대로 띄우는 기능은 아니고, MCP 서버가 준 **HTML 위젯**을 채팅 안에 보여 주는 방식입니다.
2. **Managed Runtime 문서에 나오는 공식 진입점은 포털과 URL뿐입니다.** Teams·Copilot 연동은 문서에 없습니다. 다만 관리자가 CSP `frame-ancestors`를 열면 **SharePoint 페이지 등에 임베드할 수 있다고 문서에 나와 있습니다.**
3. 추천은 두 갈래 PoC입니다. **(A) Copilot/Cowork 채팅에 MCP Apps 위젯 띄우기**, **(B) SharePoint·Teams 탭에 임베드하기**. 둘 다 CDX 테넌트에서 로그인·렌더링이 실제로 되는지 확인해야 합니다.

## 덱 결론 Next Step 문구 후보

- 「MCP Apps 기반 Copilot·Cowork 채팅 내 앱 진입 PoC」
- 「CSP 허용을 통한 SharePoint·Teams 탭 임베드 검증」
- 「앱 런처 타일·Teams 채널 고정 링크 등 단기 진입 동선 정비」

---

## 1. MCP Apps란?

- MCP(Model Context Protocol)에 **UI를 붙이는 공식 확장**입니다. 사양명은 SEP-1865이고 2026-01-26판입니다.
- 동작 순서
  1. MCP 도구가 `_meta.ui.resourceUri`(`ui://…`)로 "이 도구는 화면이 있다"고 선언합니다.
  2. 에이전트가 도구를 호출하면, 호스트(Copilot)가 그 `ui://` 리소스의 HTML(`text/html;profile=mcp-app`)을 받아옵니다.
  3. 호스트가 HTML을 **샌드박스 iframe**으로 채팅 안에 그립니다.
  4. 위젯은 호스트를 거쳐 다시 MCP 도구를 부를 수 있습니다(`tools/call`). 버튼을 누르면 데이터를 갱신하는 식입니다.
- 한마디로 정리하면, **채팅 안에 작은 웹앱(위젯)을 띄우는 표준**입니다. 기존 웹앱 URL을 그대로 띄우는 기능은 아닙니다.

### 호스트별 지원 현황

| 호스트 | 상태 | 표시 방식 | 다른 사이트 iframe(`frameDomains`) | 비고 |
|---|---|---|---|---|
| **M365 Copilot 채팅** (선언형 에이전트) | 사용 가능 (2026-03 발표, 문서에 preview 표기 없음) | inline 필수, 옆 화면·전체 화면은 선택 | ❌ **미지원** | OAuth 2.1 또는 Entra SSO. 위젯은 단일 HTML 번들이어야 함. `<a>` 링크 대신 `openLink`를 써야 함. 파일 업·다운로드 불가 |
| **Copilot Cowork** (플러그인) | 사용 가능 (작성자 가이드 있음) | inline, 전체 화면 (pip 불가) | ✅ **지원** (`frame-src`로 반영, 지시어당 최대 16개) | 인라인 크기 200–720 × 640px 이하. 위젯 호출은 분당 60회까지. 링크를 열 때 확인 창이 뜸. 10초 안에 초기화하지 않으면 오류 카드 |
| **Copilot Studio 에이전트** | 사용 가능 | inline, 옆 패널 전체 화면 | 언급 없음 (connect·resource만 언급) | **Microsoft Copilot과 Studio 테스트 채팅에서만 됨. Teams·웹 채팅은 미지원** |
| **Teams 안의 Copilot** | 확인 안 됨 | — | — | 블로그에는 "관리자가 켠 에이전트는 Teams·Outlook 등에도 나타난다"고 되어 있음. 다만 **위젯이 Teams에서도 그려지는지는 문서에 없음** |

- 참고 사례: Power Apps(모델 기반 앱)는 MCP Apps로 Copilot 채팅에 표와 폼을 띄우는 기능을 **공개 preview**로 제공합니다. 우리 Managed App(코드 앱 계열)에 대해서는 같은 기능이 **확인 안 됨**입니다.

---

## 2. Managed Runtime 문서가 말하는 공식 진입점

- **포털**: `https://managedapps.cloud.microsoft`. 문서에는 "앱을 찾고 실행하는 한 곳"으로 나옵니다.
- **실행 URL**: `https://play.managedapps.cloud.microsoft/apps/<app-id>`
- **공유**
  - `ms app share` 명령으로 사용자·그룹에 실행이나 편집 권한을 줍니다.
  - `ms app share link create` 명령으로 조직 내 링크를 만듭니다. 문서는 **이 링크를 팀 채널에 올리라고** 안내합니다.
- **임베드(CSP)**
  - 기본값은 `frame-ancestors 'self' https://*.powerapps.com`입니다.
  - **관리자가 호스트 출처를 추가하면 SharePoint 페이지나 사내 사이트에 임베드할 수 있다**고 문서에 나옵니다.
  - 설정은 환경(그룹) 단위로 하며, 반영되기까지 몇 분 걸립니다.
- **Teams 앱, Copilot 에이전트, MCP 서버로 배포하는 경로**: 문서에 없습니다 → **확인 안 됨**.
- 실행 조건: Power Apps Premium 또는 Copilot Credits(CMR이 포함된 지출 정책)가 필요합니다. 게스트는 현재 열 수 없습니다(알려진 이슈).

---

## 3. 방법별 비교

| # | 방법 | 가능 여부 | 사용자가 여는 경로 | 필요한 준비 | 제약 | 출처 |
|---|---|---|---|---|---|---|
| 1 | **M365 Copilot 채팅 + MCP Apps 위젯** | 가능 (단, 앱을 **다시 만들어야** 함) | Copilot 채팅 → 에이전트에게 요청 → 채팅 안에 위젯 표시 | 선언형 에이전트, MCP 서버(직접 호스팅), OAuth/Entra SSO, 관리자 에이전트 승인 | `frameDomains`를 지원하지 않아 **CMR 앱을 iframe으로 띄울 수 없음** → 핵심 화면을 위젯으로 따로 구현해야 함. 단일 HTML 번들 | [plugin-mcp-apps](https://learn.microsoft.com/en-us/plugins/plugin-mcp-apps) |
| 2 | **Cowork + MCP Apps 위젯 (CMR 앱을 iframe으로)** | **미확인** (문서상 가능성 있음) | Cowork 대화 → 플러그인 도구 호출 → 위젯 안에 CMR 앱 표시 | Cowork 플러그인과 MCP 서버, `frameDomains`·`validDomains`에 CMR 도메인 등록, **CMR CSP `frame-ancestors`에 위젯 출처 추가** | 위젯 출처 도메인 형식이 Cowork 문서에 없음(**확인 안 됨**). 중첩 iframe에서 Entra 로그인이 되는지 **확인 안 됨**. 인라인은 720×640px까지라 전체 화면 전환이 필요 | [Cowork MCP apps](https://learn.microsoft.com/en-us/copilot/cowork/mcp-apps-support), [CMR CSP](https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/content-security-policy) |
| 3 | **Copilot Studio 에이전트 + MCP Apps** | 가능 (단, 표시 위치가 제한됨) | Microsoft Copilot에 게시한 에이전트 → 위젯 | Copilot Studio 에이전트, MCP 서버 | **Teams·웹 채팅에서는 위젯이 안 뜸** | [Studio MCP apps](https://learn.microsoft.com/en-us/microsoft-copilot-studio/agents-experience/mcp-apps) |
| 4 | **SharePoint 페이지 임베드** | 문서상 가능 (실제 동작은 **미확인**) | SharePoint 사이트(팀 사이트 등)의 페이지 안 | 관리자: CMR CSP에 `https://<tenant>.sharepoint.com` 추가, 사이트의 HTML 필드 보안에서 도메인 허용, Embed 웹파트 배치 | iframe 안에서 Entra 로그인, 조건부 액세스, 모바일 동작 모두 **확인 안 됨** | [CMR CSP](https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/content-security-policy), [SP 임베드 허용](https://support.microsoft.com/en-us/sharepoint/sites-pages/allow-or-restrict-the-ability-to-embed-content-on-sharepoint-pages) |
| 5 | **Teams 사용자 지정 탭 (앱 매니페스트)** | **미확인** (어려울 가능성, 추정) | Teams 채널·개인 앱 탭 | CMR CSP에 `*.cloud.microsoft`, `teams.microsoft.com`, `*.teams.microsoft.com` 등 추가, Teams 앱 패키지 업로드 | Teams 탭은 페이지가 TeamsJS `app.initialize()`를 호출해야 표시됨. CMR 호스트가 이를 호출하는지 **확인 안 됨**. iframe 안 로그인 리디렉션 불가 | [Teams 탭 요건](https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/tab-requirements) |
| 6 | **Teams "웹 사이트" 탭** | 가능 (단, 사실상 **북마크**) | 채널 탭 클릭 → **브라우저로 열림** | 없음 | 2024-07부터 탭 안에 표시되지 않고 브라우저로 열림. URL을 여는 것과 같음 | [Teams 블로그](https://devblogs.microsoft.com/microsoft365dev/upcoming-updates-to-loading-websites-in-teams-tabs/), [문제 해결 문서](https://learn.microsoft.com/en-us/troubleshoot/microsoftteams/tabs/websites-not-loaded-new-teams) |
| 7 | **M365 앱 런처 사용자 지정 타일** | 가능 | M365 앱 런처(와플 메뉴)·Microsoft 365 앱 → 타일 클릭 | 관리자: 조직 설정 → 조직 프로필 → 사용자 지정 타일 | 결국 URL이 열림. 반영까지 최대 24시간. 찾기 쉬워질 뿐 | [앱 런처 사용자 지정](https://learn.microsoft.com/en-us/microsoft-365/admin/manage/customize-the-app-launcher) |
| 8 | **Copilot 에이전트가 링크·카드로 안내** | 가능 | Copilot 채팅 → "A사 앱 열어줘" → 카드의 버튼 → 브라우저 | 선언형 또는 Studio 에이전트(지침에 URL 포함) | 결국 URL 클릭. MCP Apps 위젯의 `openLink`도 같은 결과 | 위 1·3번 문서 |
| 9 | **공유 링크를 Teams 채널에 고정** | 가능 | 채널 게시물·탭에서 클릭 | `ms app share link create` | URL 클릭과 같음 | [Share an app](https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/share-app) |
| 10 | (참고) **Power Apps MCP (모델 기반 앱)** | preview | Copilot 채팅에서 표와 폼 | Power Apps MCP 서버 | 모델 기반 앱용. 코드 앱·CMR 앱에 쓸 수 있는지는 **확인 안 됨** | [MCP Apps 블로그](https://devblogs.microsoft.com/microsoft365dev/mcp-apps-now-available-in-copilot-chat/) |

### 한눈에 보기

- **URL 없이 Microsoft 화면 안에서 바로 쓰는 방법**은 1·2·3·4·5번입니다.
  - 문서 근거가 가장 확실한 것은 1번(채팅 위젯, 단 다시 구현)과 4번(SharePoint 임베드)입니다.
  - 2번(Cowork에서 CMR 앱 그대로)이 가장 이상적이지만, 문서에서 끝까지 확인되지는 않습니다.
- 6·7·8·9번은 **찾기 쉬워질 뿐 결국 URL을 여는 방식**입니다. 단기 보완책으로만 씁니다.

---

## 4. 추천 방향과 CDX 테스트 항목

### 추천 A — Copilot·Cowork 채팅 안에서 열기 (MCP Apps)

- 이유: 리뷰어가 짚은 MCP Apps와 바로 맞닿아 있고, "Copilot에서 일하다가 바로 앱 사용"이라는 그림이 나옵니다.
- 두 가지 방식이 있습니다.
  - **A-1 (Cowork에서 CMR 앱 그대로)**: Cowork 위젯 안에서 CMR 앱을 iframe으로 엽니다. 되기만 하면 다시 구현할 필요가 없습니다(**미확인**).
  - **A-2 (위젯 다시 구현)**: A사·B사 앱의 핵심 화면 1~2개(예: 조회·승인)만 위젯으로 만듭니다. 전체 기능은 `openLink`로 CMR 앱에 넘깁니다.
- CDX에서 확인할 것
  1. 최소 MCP 서버(위젯 1개)를 띄우고, Cowork 플러그인과 선언형 에이전트로 각각 사이드로드
  2. Cowork: `frameDomains`에 `play.managedapps.cloud.microsoft` 선언 → CMR CSP `frame-ancestors`에 위젯 출처 추가 → **CMR 앱이 위젯 안에서 로그인까지 되는지**
  3. 위젯 출처 도메인이 무엇인지 브라우저 개발자 도구로 확인 (CSP에 넣을 값)
  4. M365 Copilot: 위젯 렌더링, Entra SSO, 전체 화면, **Teams 안 Copilot에서도 보이는지**
  5. MCP 서버를 어디서 호스팅할지 (CMR에서 MCP 서버를 올릴 수 있는지는 **확인 안 됨**)

### 추천 B — SharePoint·Teams 탭 임베드 (CSP 허용)

- 이유: 앱 코드를 바꾸지 않고 관리자 설정만으로 시도할 수 있습니다. SharePoint는 CMR 문서에 임베드 대상으로 직접 나옵니다.
- CDX에서 확인할 것
  1. Power Platform 관리 센터에서 CMR CSP `frame-ancestors`에 `https://<tenant>.sharepoint.com` 추가
  2. SharePoint 사이트의 HTML 필드 보안에서 `play.managedapps.cloud.microsoft` 허용 → Embed 웹파트로 배치
  3. **iframe 안에서 Entra 로그인, 데이터 호출, 조건부 액세스, 모바일 앱**이 되는지
  4. Teams: CSP에 Teams 출처를 추가하고 매니페스트 staticTab으로 업로드 → 표시 여부 확인 (TeamsJS 초기화 문제로 안 뜰 가능성, 추정)
  5. 대안: SharePoint 페이지를 Teams 탭으로 붙이는 방식(SharePoint 페이지 탭)으로 간접 진입이 되는지

### 단기 보완 (테스트 불필요)

- M365 앱 런처 타일 등록, Teams 채널 상단에 공유 링크 고정

---

## 5. 확인 안 된 것

- CMR 앱을 Teams 앱, Copilot 에이전트, MCP 서버로 내보내는 공식 기능
- MCP Apps 위젯이 **Teams 안의 Copilot**에서도 그려지는지
- Cowork 위젯의 출처(도메인) 형식, 그리고 그 안에서 CMR 앱을 iframe으로 열 때 로그인이 되는지
- iframe 임베드(SharePoint·Teams) 상황에서 CMR의 Entra 로그인 동작
- CMR에서 MCP 서버를 호스팅할 수 있는지
- Power Apps MCP(모델 기반 앱)와 같은 기능이 CMR 앱에도 나올지 (로드맵 문서 없음)

---

## 6. 출처

- MCP Apps 사양 (SEP-1865, 2026-01-26): https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
- MCP apps in M365 Copilot: https://learn.microsoft.com/en-us/plugins/plugin-mcp-apps
- MCP apps plugin author guide for Cowork: https://learn.microsoft.com/en-us/copilot/cowork/mcp-apps-support
- MCP apps in Copilot Studio: https://learn.microsoft.com/en-us/microsoft-copilot-studio/agents-experience/mcp-apps
- MCP Apps now available in Copilot chat (2026-04-07): https://devblogs.microsoft.com/microsoft365dev/mcp-apps-now-available-in-copilot-chat/
- Bring your business apps into the flow of work (2026-04-13): https://www.microsoft.com/en-us/copilot/blog/2026/04/13/bring-your-everyday-business-apps-into-the-flow-of-work-with-agents-in-microsoft-365-copilot/
- CMR 개요: https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/overview
- CMR 앱 공유: https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/share-app
- CMR 앱 실행·공유(파트너): https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/partner-integration/share-run-apps
- CMR CSP: https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/content-security-policy
- 앱 거버넌스(관리자 CSP·공유 설정): https://learn.microsoft.com/en-us/microsoft-365/admin/manage/apps/governance
- Cowork에서 앱 만들기·공유: https://learn.microsoft.com/en-us/copilot/cowork/cowork-build-apps
- Teams 탭 요건: https://learn.microsoft.com/en-us/microsoftteams/platform/tabs/how-to/tab-requirements
- Teams 웹 사이트 탭 변경: https://devblogs.microsoft.com/microsoft365dev/upcoming-updates-to-loading-websites-in-teams-tabs/
- SharePoint 임베드 허용: https://support.microsoft.com/en-us/sharepoint/sites-pages/allow-or-restrict-the-ability-to-embed-content-on-sharepoint-pages
- M365 앱 런처 사용자 지정: https://learn.microsoft.com/en-us/microsoft-365/admin/manage/customize-the-app-launcher
