# Managed Apps(Copilot Managed Runtime) 거버넌스 정리

> - 기준 시점: 2026-11, Microsoft Learn 공식 문서 기준
> - **미리 보기** 기능이라 내용이 바뀔 수 있어요.
> - 참고 문서: [개요](https://learn.microsoft.com/microsoft-365/managed-apps/), [관리자용 개념](https://learn.microsoft.com/microsoft-365/admin/manage/apps/), [거버넌스 설정](https://learn.microsoft.com/ko-kr/microsoft-365/admin/manage/apps/governance)

## 1. 무엇인가

**Copilot Managed Runtime**은 Microsoft가 호스팅하는 사내 업무용(LOB) 앱 실행 환경이에요. 앱을 **만드는 순간부터 조직의 거버넌스·보안·규정 준수 정책이 자동으로 적용**되는 것이 핵심이에요.

- 인증은 기본적으로 Microsoft Entra ID를 써요.
- JS/TS에서 1,500개 이상의 커넥터를 직접 호출할 수 있어요.
- 소스 관리용 Git 저장소가 기본으로 제공되고, GitHub Enterprise Cloud 저장소도 연결할 수 있어요.
- 조건부 액세스, DLP, 고급 커넥터 정책, 공유 제한이 자동으로 적용돼요.
- 모든 앱이 M365 관리 센터 인벤토리에 자동 등록돼요. 관리자는 여기서 사용량, 상태, 수명 주기를 확인해요.

## 2. 앱을 만드는 3가지 방법

| 방법 | 대상 | 기본 활성화 여부 |
|---|---|---|
| **Copilot Cowork** (App builder 스킬) | 일반 비즈니스 사용자 | Frontier 프로그램 가입 시 On |
| **Copilot Studio** (Apps) | 메이커 | 기본 On |
| **SDK/CLI** (`ms` CLI, `@microsoft/managed-apps`) | 전문 개발자 | 기본 Off, 관리자가 켜야 함 |

세 방법 모두 결과물은 같은 종류의 "관리되는 앱"이에요. 사용자는 **managedapps.cloud.microsoft** 포털에서 앱을 찾아 실행해요.

## 3. 역할별 작업 공간

- **사용자**: 포털에서 앱 실행
- **메이커·개발자**: 각자 격리된 **개인 개발자 환경**(샌드박스)에서 빌드
- **관리자**: M365 관리 센터의 **앱 > 모든 앱**에서 거버넌스 관리
  - 쓰기 권한: 전역 관리자, Power Platform 관리자
  - 읽기 전용: Global Reader, AI 관리자, AI Reader

## 4. 기본 거버넌스 설정

위치는 **M365 관리 센터 > 앱 > 설정 > 환경 그룹 > 기본 환경 그룹**이에요. 자동으로 만들어지고 지울 수 없으며, 모든 사용자에게 적용돼요. 규칙은 4가지예요.

1. **라우팅**
   - 메이커를 자동으로 각자의 개인 개발자 환경으로 보내요.
   - Managed Runtime용 라우팅 규칙은 끄거나 지울 수 없어요.
2. **커넥터와 MCP 서버**
   - 허용 커넥터는 Microsoft 자사 커넥터 18개예요(SharePoint, OneDrive, Teams, Outlook, Excel, Dataverse, Power BI 등). Entra ID 인증만 지원하고 GA 상태인 것이 조건이에요.
   - 타사·사용자 지정·미리 보기 커넥터는 빠져요.
   - 허용된 커넥터라도 위험한 작업은 막혀요. 임의 HTTP 요청, 스크립트·DAX 실행, Dataverse 임의 API 호출이 해당돼요.
   - Work IQ, Fabric, Learn Docs 등 MCP 서버 12개가 허용돼요.
3. **공유**
   - 조직 전체 공유와 게스트 공유를 토글로 정해요.
4. **콘텐츠 보안 정책(CSP)**
   - 기본값은 `'self'` 위주로 매우 제한적이에요. 예: `connect-src 'self'`라서 외부 호출이 막히고, `worker-src 'none'`이에요.
   - 모드는 강제 적용(기본값)과 보고 전용 두 가지예요. 운영에서 보고 전용으로 실제 위반을 먼저 확인한 뒤 강제 적용으로 바꾸는 순서를 권장해요.

## 5. 기본 설정 바꾸기

- **커넥터 정책**
  - 기본은 Microsoft가 관리해요.
  - "이 정책 편집"을 누르면 **완전한 제어**로 바뀌어 커넥터, 개별 작업, MCP 서버를 직접 넣고 뺄 수 있어요.
  - 대신 Microsoft의 자동 업데이트가 멈추고, 바꾼 내용이 기존 앱에 영향을 줄 수 있어요.
- **공유 규칙과 CSP**: 커넥터 정책 방식과 관계없이 언제든 직접 고칠 수 있어요.
- **CSP에 출처 추가**
  - 추가한 값은 기본값에 **합쳐져요**.
  - 단, 기본값이 `'none'`인 지시문은 추가한 값으로 **바뀌어요**.
  - `*`, `'unsafe-inline'`은 정책의 목적을 없애므로 넣지 않아야 해요.
- **외부 아티팩트 배포**: 기본 Off예요. PPAC의 **Copilot > 설정 > 관리 앱**에서 켜면 `ms app deploy --artifact`로 외부에서 빌드한 결과물을 배포할 수 있어요.

## 6. 이미 Power Platform을 쓰는 고객이라면

- 이미 설정한 라우팅, 환경 그룹, ACP/DLP를 **덮어쓰지 않고 그 위에 규칙이 더해져요**.
- 실제 커넥터 허용 범위는 ACP가 있는지와 "고급 커넥터 정책만" 설정의 조합으로 정해져요. 둘 다 걸리면 더 제한적인 쪽이 적용돼요.
- **알려진 제한**: ACP가 없는 그룹은 M365 관리 센터 화면에 커넥터가 "허용 안 됨"으로 보일 수 있어요. 실제 범위는 PPAC에서 확인해야 해요.

---

## 부록: 앱 코드는 어디에 저장되나

"Dataverse에 저장된다"고 단정할 근거는 공식 문서에서 찾지 못했어요. 확인된 것은 플랫폼 관리 저장소가 **Power Platform 환경(개인 개발자 환경) 안에** 있다는 점까지예요.

- **Git 리모트 주소**: [microsoft/Managed-Apps](https://github.com/microsoft/Managed-Apps) 플러그인 문서에 아래 형태로 나와요. Dataverse 주소(`*.crm.dynamics.com`)가 아니라 Power Platform 환경 API의 `appframework/git` 경로예요.
  `https://<env-id>.d.environment.api.powerplatform.com/appframework/git/repositories/<repo-guid>/`
- **호스팅 위치**: 앱은 개인 개발자 환경에 만들어지고, 이 환경은 항상 관리 환경(Managed Environment)이에요. PPAC **Manage > Inventory**에서 유형을 Copilot Managed Runtime으로 거르면 어느 환경에 있는지 볼 수 있어요.
- **Dataverse의 역할**: 문서에서는 앱이 커넥터로 붙는 데이터 원본(`add-dataverse` 스킬)으로만 나와요.

| 항목 | 저장 위치 |
|---|---|
| 앱 소스 코드 | 환경에 연결된 플랫폼 관리 Git, 또는 직접 연결한 GitHub |
| 빌드 결과물 | 플랫폼 빌드 (커밋 SHA 단위) |
| 업무 데이터 | 커넥터로 연결한 Dataverse, SharePoint 등 |

정확한 내부 저장소가 꼭 필요하면 [microsoft/Managed-Apps 이슈](https://github.com/microsoft/managed-apps/issues)로 묻는 것이 가장 확실해요.
