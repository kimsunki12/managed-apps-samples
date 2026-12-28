# Microsoft 365 Copilot Cowork용 Viva Engage 플러그인

Copilot Cowork를 **Viva Engage**에 연결해 대화·커뮤니티·사람을 찾고, 로그인한 사용자 본인의 권한으로 지원되는 작업(게시, 답글, 첨부, 좋아요)을 수행하는 플러그인입니다.
사내 전용 "Microsoft Engage (Dogfood)" 플러그인과 같은 도구 이름·입력 의미를 **공개 API**(Viva Engage REST API, Microsoft Graph)만으로 구현해 고객 테넌트에 제공합니다.

> **고객 테넌트 관리자용 설치 가이드:** [docs/customer-onboarding.md](docs/customer-onboarding.md) (공급자 호스팅 서버 사용)
>
> **셀프 호스팅 가이드 (고객 자체 테넌트/구독에 배포):** [docs/self-host-guide.md](docs/self-host-guide.md) — `scripts/setup-entra.ps1` + `scripts/deploy-azure.ps1` 로 몇 단계 만에 배포

```
Copilot Cowork ──(OAuth: Entra ID, 사용자 토큰)──▶ Viva Engage MCP 서버 (Azure Container Apps)
                                                   │  JWT 검증 → OBO 교환
                                                   ├──▶ Viva Engage REST API v1 (www.yammer.com/api/v1)
                                                   └──▶ Microsoft Graph (/employeeExperience/communities)
```

| 폴더 | 내용 |
|---|---|
| `server/` | 원격 MCP 서버 (TypeScript, `@modelcontextprotocol/sdk`, Streamable HTTP, stateless), mock 모드, 테스트, 스모크 테스트, Dockerfile |
| `plugin/` | Cowork 플러그인 원본 (manifest v1.29, 아이콘, `skills/viva-engage/SKILL.md`, 선택적 `tools/viva-engage-tools.json`) |
| `scripts/` | 플러그인 빌드/검증 (`build-plugin.mjs`), 아이콘 생성기, 테스트 |
| `infra/` | Azure Container Apps Bicep |
| `docs/` | 고객 온보딩 가이드 |
| `.github/workflows/` | 릴리스 워크플로 (`v*` 태그 → 플러그인 zip을 GitHub Release에 첨부) |

### 검증 현황

| 항목 | 결과 |
|---|---|
| **실제 테넌트 엔드 투 엔드** | ✅ CDX 테스트 테넌트 + Copilot Cowork + dev tunnel로 로컬 서버에 연결해 확인: manifest v1.29 zip 업로드 → OAuthPluginVault 로그인 → OBO로 Yammer 토큰 획득 → `get_communities`가 실제 "All Company" 커뮤니티 반환 |
| **기본 Yammer OBO 범위** | ✅ `https://api.yammer.com/user_impersonation` (기본값) 그대로 동작 |
| manifest v1.28 + `mcpToolDescription` | ❌ Cowork Upload plugin에서 거부됨 → 기본값을 v1.29 URL 전용 커넥터로 변경 (7절) |
| 로컬 자동 테스트 | ✅ vitest (도구, 인증, HTTP e2e, REST 클라이언트), 플러그인 빌드 테스트, mock 스모크 테스트 |

---

## 1. 기능 가능성 매트릭스

Dogfood 커넥터의 도구 31개를 공개 API 기준으로 검토했습니다. **지원(S)·부분 지원(P) 도구 15개를 구현**했고, 불가(N) 도구는 서버에 등록하지 않습니다.

| 도구 | 상태 | 구현 (공개 API) | 제한 사항 |
|---|---|---|---|
| `search` | S | `GET /search.json` | 메시지·스레드·사람·커뮤니티·토픽 결과 |
| `get_home_feed` | P | `GET /messages/my_feed.json` | 웹 홈 피드와 순위가 다를 수 있음 |
| `get_inbox_posts` | P | `received.json` / `private.json` | `filter: "unread"` 미지원 (오류 반환) |
| `get_conversation_by_id` | S | `threads/{id}.json` + `messages/in_thread/{id}.json` | |
| `get_communities` | P | mine: `groups/for_user/{id}.json`, company_wide: Graph `employeeExperience/communities` | `favorites`, 민감도 레이블 미지원 |
| `get_community_posts` | P | `messages/in_group/{id}.json` | `unanswered_only`는 현재 페이지 안에서 클라이언트 측 필터링 |
| `get_user_profile` | S | `users/current.json`, `users/{id}.json`, `users/by_email.json` | |
| `get_user_posts` | P | `messages/sent.json`, `messages/from_user/{id}.json` | 다른 사용자 게시물은 문서가 빈약한 엔드포인트에 의존 |
| `get_user_participated_threads` | P | `messages/sent.json`에서 도출 | 읽기만 했거나 좋아요만 누른 스레드는 제외 |
| `get_message_body_formatting_guidelines` | S | 정적 안내 | |
| `download_attachment` | P | 첨부의 `download_url`을 Range로 분할 다운로드 (기본 1 MB, 최대 4 MB) | 토큰은 Yammer 도메인에만 전송 |
| `create_conversation` ✍️ | P | `POST /messages.json` | `community_post`(커뮤니티, 전사, DM)와 `announcement`만 지원. 그 외 유형은 오류 |
| `reply_in_thread` ✍️ | S | `POST /messages.json` + `replied_to_id` | |
| `upload_attachment` ✍️ | P | `POST filesng.yammer.com/v4/uploadSmallFile` (base64, 최대 4 MB), URL은 링크 미리보기로 첨부 | |
| `add_message_reaction` ✍️ | P | `POST/DELETE /messages/liked_by/current.json` | `like`만 지원 (`remove`로 취소) |

✍️ = 쓰기 도구. `ENABLE_WRITE_TOOLS=true`일 때만 등록됩니다 (기본값 `false`). 쓰기 도구에는 `readOnlyHint: false`, `destructiveHint: false` 주석이 붙고, 스킬은 Cowork가 **호출 전에 사용자에게 명시적으로 확인**받도록 지시합니다.

### 갭 리스트: 공개 API로 불가능 (미구현, 16개)

| 영역 | 도구 |
|---|---|
| 탐색 | `get_trending_themes`, `get_community_recommendations` |
| 예약 | `get_scheduled_posts` |
| 스토리라인 | `get_user_storyline_posts` |
| 이벤트 | `get_events`, `get_event_posts`, `get_event_unanswered_questions` |
| 캠페인 | `get_campaigns`, `get_campaign_posts`, `create_campaign` |
| 메시지 관리 | `edit_message`, `mark_best_reply`, `bookmark_thread`, `mute`, `pin_thread`, `feature_conversation` |

구현된 도구 안의 미지원 값: `create_conversation`의 `storyline_post`, `question`, `article`, `poll`, `praise`, `scheduled`, `draft`, `share` / `add_message_reaction`의 `like` 이외 반응 / `get_inbox_posts`의 `unread` / `get_communities`의 `favorites`. Dogfood 의미를 유지하려고 입력 enum에는 남겨 두었지만, 호출하면 명확한 "지원되지 않음" 오류를 반환합니다.

---

## 2. 사전 요구 사항

- Viva Engage 네트워크가 **native mode**여야 합니다 (레거시 REST API는 2025-07-01부터 Entra 앱 토큰 필수).
- Entra ID 앱을 등록하고 **관리자 동의**를 할 수 있는 관리자
- Node.js 20+ (24 권장), 배포 시 Docker/Azure CLI
- 사이드로드 테스트용: `npm i -g @microsoft/m365agentstoolkit-cli` (`atk`)

---

## 3. Entra ID 앱 설정

> 자동화: `./scripts/setup-entra.ps1` (`-MultiTenant` 로 SaaS용)이 아래 수동 단계를 모두 수행합니다. 자세한 내용은 [셀프 호스팅 가이드](docs/self-host-guide.md).

앱 하나가 MCP 서버의 리소스(API)이자 OBO 클라이언트 역할을 합니다. (원하면 Cowork가 쓰는 OAuth 클라이언트를 별도 앱으로 분리할 수 있습니다.)

1. **앱 등록**: Entra 관리 센터 → 앱 등록 → 새 등록
   - 이름: `Viva Engage MCP`
   - 지원되는 계정 유형:
     - 고객 테넌트 하나에 자체 호스팅: **단일 테넌트**
     - 여러 고객 테넌트에 배포: **다중 테넌트** (`Accounts in any organizational directory`)
   - 리디렉션 URI (Web): `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect`
2. **API 노출**
   - 애플리케이션 ID URI: `api://<CLIENT_ID>`
   - 범위 `access_as_user` 추가 (관리자 및 사용자, 표시 이름 "Access Viva Engage as the user")
   - **매니페스트**에서 `"requestedAccessTokenVersion": 2` (`accessTokenAcceptedVersion`) 설정. 서버는 v1·v2 토큰을 모두 허용합니다.
3. **API 권한** (위임됨)
   - **Viva Engage (Yammer)** → `user_impersonation`
   - **Microsoft Graph** → `Community.Read.All` (`get_communities`의 `company_wide`에서 사용), `offline_access`, `openid`, `profile`
   - **관리자 동의 허용** 클릭. 다중 테넌트 앱이면 각 고객 테넌트 관리자가 동의해야 합니다: `https://login.microsoftonline.com/organizations/adminconsent?client_id=<CLIENT_ID>&redirect_uri=https%3A%2F%2F<server>%2Fconsent-complete` (동의 후 서버의 `/consent-complete` 완료 페이지로 돌아옴. 이 URI를 앱의 웹 리디렉션 URI에 등록해야 하며 `setup-entra.ps1 -ServerUrl`이 처리. 동의 가능 역할: 애플리케이션 관리자 / 클라우드 애플리케이션 관리자 이상) ([고객 온보딩 가이드](docs/customer-onboarding.md) 참고)
4. **인증서 및 비밀** → 클라이언트 비밀 생성. OBO 교환에 사용합니다 (Key Vault 또는 Container Apps 비밀에 저장).
5. **OAuth 클라이언트 등록** (Cowork `OAuthPluginVault`용)
   - [Teams Developer Portal](https://dev.teams.microsoft.com/) → Tools → **OAuth client registration** 또는 Agents Toolkit에서 새 등록 생성:

     | 필드 | 값 |
     |---|---|
     | Base URL | `https://<your-host>` (MCP 서버 도메인) |
     | Restrict usage by org | 자체 호스팅(단일 테넌트): **My organization only** / 여러 고객 테넌트에 SaaS로 제공: **Any Microsoft 365 organization** |
     | Client ID / Secret | 1·4단계 값 |
     | Authorization endpoint | `https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize` (단일 테넌트: `/<TENANT_ID>/`) |
     | Token / Refresh endpoint | `https://login.microsoftonline.com/organizations/oauth2/v2.0/token` |
     | Scope | `api://<CLIENT_ID>/access_as_user,offline_access` (공백이 아니라 **쉼표로 구분**) |
   - 저장 후 받은 **OAuth client registration ID**를 복사합니다. manifest의 `referenceId` 값입니다.

> OBO 범위는 `YAMMER_SCOPE`로 설정합니다. **기본값 `https://api.yammer.com/user_impersonation`으로 실제 테넌트에서 동작을 확인했습니다** (아래 "검증 현황" 참고). 그래도 오류가 나는 환경에서는 `https://www.yammer.com/user_impersonation`을 시도해 보세요.

---

## 4. 서버 설정 (환경 변수)

| 변수 | 기본값 | 설명 |
|---|---|---|
| `PORT` / `HOST` | `3000` / `::` | 수신 주소 (`::` = IPv4 + IPv6) |
| `PUBLIC_BASE_URL` | (요청 호스트) | 공개 URL. 401 응답의 `resource_metadata`에 사용 |
| `MOCK_MODE` | `false` | `true` = 메모리 내 샘플 데이터, 인증 없음 (로컬 개발 전용) |
| `ENABLE_WRITE_TOOLS` | `false` | `true` = 쓰기 도구 4개 등록 |
| `ENTRA_CLIENT_ID` / `ENTRA_CLIENT_SECRET` | — | 필수 (mock 모드 제외) |
| `ENTRA_AUDIENCES` | `api://<id>,<id>` | 허용할 토큰 `aud` (쉼표 구분) |
| `ENTRA_REQUIRED_SCOPE` | `access_as_user` | 필요한 `scp` |
| `ENTRA_ALLOWED_TENANT_IDS` | (전체) | 테넌트 허용 목록 (쉼표 구분) |
| `YAMMER_SCOPE` / `GRAPH_SCOPE` | `https://api.yammer.com/user_impersonation` / `https://graph.microsoft.com/Community.Read.All` | OBO 범위 |
| `UPSTREAM_TIMEOUT_MS` | `20000` | 업스트림 API 시간 제한 (Cowork의 30초 제한 이내 유지) |

요청 처리:

1. Bearer 토큰 검증: 서명(JWKS), `aud`, `iss`(`tid`별), `scp`, 만료
2. 실패 시 `401`/`403`과 `resource_metadata`(`/.well-known/oauth-protected-resource`)를 포함한 `WWW-Authenticate` 헤더 반환
3. OBO로 Yammer/Graph 토큰 획득 (MSAL 캐시)
4. 요청마다 stateless MCP 서버 인스턴스 생성

---

## 5. 로컬 실행

```powershell
cd server
npm ci
npm test                 # vitest: 도구(mock), 인증, HTTP e2e, REST 클라이언트
npm run start:mock       # MOCK_MODE + 쓰기 도구 활성화 → http://localhost:3000/mcp
```

mock 데이터는 "Contoso" 네트워크입니다 (로그인 사용자 Minji Park, 사용자 4명, 커뮤니티 5개, 메시지 11개, DM 1개, 첨부 1개). 15개 도구를 모두 다루며, 쓰기 도구는 메모리 상태를 갱신합니다. mock 모드는 토큰 검증을 건너뛰므로 **로컬 개발에서만** 사용하세요.

### 로컬 테스트

#### 엔드 투 엔드 스모크 테스트 (권장)

MCP SDK 클라이언트로 실제 Streamable HTTP를 통해 서버를 검사합니다. `npx`나 MCP Inspector가 필요 없어 사내 보안 정책으로 npm URL이 차단된 환경에서도 동작합니다.

```powershell
cd server
npm run smoke
```

수행 내용:

1. `npm run build` 후 `dist/index.js`를 `MOCK_MODE=true`로 임의 포트(127.0.0.1)에 두 번 실행합니다 (`ENABLE_WRITE_TOOLS=false` / `true`).
2. 각 실행마다 `initialize` → `tools/list`(11개 / 15개, 쓰기 도구 없음 / 있음 확인) → `search`, `get_home_feed`, `get_communities`, `get_conversation_by_id`, `get_user_profile` 호출. 쓰기 활성화 시 `add_message_reaction`도 호출합니다.
3. 결과를 `PASS`/`FAIL`로 출력하고 서버를 종료합니다. 하나라도 실패하면 종료 코드 1.

이미 실행 중인 서버(예: 배포된 서버, dev tunnel)를 검사하려면:

```powershell
npm run smoke -- --url https://<host>/mcp --token <api://<CLIENT_ID>/access_as_user 액세스 토큰> --expect-write false
```

#### 플러그인 패키지 확인

```powershell
# 저장소 루트에서
npm run build:plugin -- --mcp-url https://localhost.example/mcp --reference-id test-ref
```

`dist/viva-engage-plugin.zip`의 루트에 `manifest.json`(v1.29), `color.png`, `outline.png`, `skills/viva-engage/SKILL.md`가 있는지 확인합니다 (`--tool-description` 빌드에는 `tools/viva-engage-tools.json`도 포함).

#### 전체 테스트

```powershell
npm test   # 저장소 루트: server vitest + 플러그인 빌드 node:test
```

### MCP Inspector로 테스트 (선택)

```powershell
npx @modelcontextprotocol/inspector
```

1. 브라우저 UI에서 Transport Type = **Streamable HTTP**, URL = `http://localhost:3000/mcp`로 설정하고 **Connect**
2. **Tools → List Tools**에서 15개 도구 확인
3. 호출 예시:
   - `search` `{ "query": "roadmap" }`
   - `get_community_posts` `{ "community_id": "2003", "unanswered_only": true }`
   - `create_conversation` `{ "conversation_type": "community_post", "community_id": "2002", "body": "Hello" }`

mock이 아닌 모드에서는 실제 환경 변수로 실행하고, Inspector의 Authorization 헤더에 `Bearer <api://<id>/access_as_user 토큰>`을 입력합니다.

### dev tunnel로 Cowork에 연결

```powershell
devtunnel host -p 3000 --allow-anonymous --protocol http   # --protocol은 반드시 http
```

터널 URL + `/mcp`를 플러그인 빌드 시 `--mcp-url`로 사용합니다 (7절).

---

## 6. Azure Container Apps 배포

> 자동화: `./scripts/deploy-azure.ps1 -ResourceGroup <rg> -ClientId <appId> -TenantId <tenantId>` 가 ACR 생성, 이미지 빌드, AcrPull 관리 ID, Bicep 배포, `/healthz` 확인까지 수행합니다 ([셀프 호스팅 가이드](docs/self-host-guide.md)). 아래는 수동 절차입니다.

```powershell
az group create -n rg-viva-engage-mcp -l koreacentral
az acr create -n <acr> -g rg-viva-engage-mcp --sku Basic
az acr build -r <acr> -t viva-engage-mcp:0.1.0 server
# infra/main.parameters.example.json 값을 채운 뒤:
az deployment group create -g rg-viva-engage-mcp -f infra/main.bicep -p infra/main.parameters.example.json
```

- 출력 `mcpServerUrl`이 커넥터 URL입니다.
- ACR에서 이미지를 받으려면 AcrPull 역할이 있는 사용자 할당 관리 ID를 `acrPullIdentityId` 파라미터로 전달하세요 (deploy-azure.ps1이 자동 처리). 생략하면 시스템 할당 ID(출력 `principalId`)에 **AcrPull** 을 부여한 뒤 다시 배포해야 합니다.
- 운영 환경에서는 비밀에 Key Vault 참조, `ENTRA_ALLOWED_TENANT_IDS`, `minReplicas` 1 이상 유지를 고려하세요.

---

## 7. 플러그인 패키지 빌드

```powershell
# OAuthPluginVault (권장, Cowork와 Copilot Chat 모두 동작)
npm run build:plugin -- --mcp-url https://<host>/mcp --reference-id <OAuth client registration ID> `
  --developer-name "Contoso" --website-url https://contoso.com --privacy-url https://contoso.com/privacy --terms-url https://contoso.com/terms

# Dynamic Client Registration (Cowork 전용): authorization 생략
npm run build:plugin -- --mcp-url https://<host>/mcp --auth dcr
```

- 출력은 `dist/viva-engage-plugin.zip`이며 zip 루트에 `manifest.json`, `color.png`, `outline.png`, `skills/viva-engage/SKILL.md`가 들어갑니다.
- **기본값은 manifest v1.29**(`$schema`: `https://developer.microsoft.com/json-schemas/teams/v1.29/MicrosoftTeams.schema.json`)이고, 커넥터는 **URL만** 선언합니다 (`mcpToolDescription` 없음, `tools/` 폴더 없음). Cowork는 연결 시 서버의 `tools/list`로 도구를 가져옵니다. wiqd CLI가 만드는 패키지와 같은 형식입니다.
  - v1.28 + `mcpToolDescription` 패키지는 Cowork **Upload plugin**에서 `InvalidAgentConnector: ... declared MCP tool description file ./tools/viva-engage-tools.json not found in the app package` 오류로 거부되는 것을 확인했습니다 (파일이 zip에 있어도 발생).
  - 이전 형식이 필요하면 `--tool-description` (또는 `PLUGIN_TOOL_DESCRIPTION=true`)을 지정합니다. manifest v1.28, `mcpToolDescription.file = ./tools/viva-engage-tools.json`, `tools/` 폴더가 포함됩니다.
- `build:plugin`은 먼저 서버의 `tools/list`(쓰기 도구 포함)에서 `plugin/tools/viva-engage-tools.json`을 다시 생성합니다 (`--tool-description`용, 도구 주석 검증용). 그다음 자리 표시자(`{{MCP_SERVER_URL}}` 등)를 치환하고, zip 전에 다음을 검증합니다:
  - strict 스키마 키 (v1.28/v1.29, `$schema`와 `manifestVersion` 일치)
  - 아이콘 크기
  - SKILL 이름과 폴더 일치
  - 설명 길이
  - 동반 파일 규칙
  - 도구 주석 (`npm run validate:plugin` 및 `--tool-description` 빌드)
- 원본만 검증: `npm run validate:plugin`. 아이콘 재생성: `npm run icons`.
- 다른 manifest GUID를 쓰려면 `--app-id <GUID>`를 전달합니다.
- wiqd CLI를 쓴다면 생성된 zip을 `wiqd plugin validate --mode deep`으로 교차 검증할 수 있습니다.

### 설치 및 게시

```powershell
atk auth login
atk install --file-path .\dist\viva-engage-plugin.zip --scope Personal
```

- **조직 전체:** M365 관리 센터 → 앱 관리 → 사용자 지정 앱 업로드 → **에이전트 추가**. 그러면 Cowork → Sources & Skills → Plugins → Discover에 표시됩니다.
- **첫 사용:** Cowork가 Viva Engage 로그인/동의 화면을 표시합니다.
- 고객 테넌트 관리자에게는 [docs/customer-onboarding.md](docs/customer-onboarding.md)를 전달하세요.

### 릴리스 자동화 (GitHub Actions)

`.github/workflows/release.yml`은 `v*` 태그 푸시(또는 수동 실행) 시 다음을 수행합니다:

1. `npm ci --prefix server` → `npm test` (server vitest + 플러그인 테스트)
2. `scripts/build-plugin.mjs`로 `dist/viva-engage-plugin-<버전>.zip` 생성 (버전 = 태그에서 `v` 제거, 예: `v1.2.0` → `1.2.0`)
3. zip과 `.sha256`을 해당 태그의 **GitHub Release**에 첨부

저장소 설정 → Secrets and variables → Actions에 다음을 등록합니다 (변수 또는 비밀 모두 가능):

| 이름 | 필수 | 설명 |
|---|---|---|
| `MCP_SERVER_URL` | 예 | 배포된 MCP 서버 URL (`https://<host>/mcp`) |
| `OAUTH_REFERENCE_ID` | `oauth` 인증 시 예 | OAuth client registration ID |
| `PLUGIN_AUTH` | 아니요 | `oauth`(기본) 또는 `dcr` |
| `PLUGIN_TOOL_DESCRIPTION` | 아니요 (변수) | `true`면 이전 v1.28 + `mcpToolDescription` 형식으로 빌드 (기본: v1.29 URL 전용) |
| `PLUGIN_APP_ID`, `DEVELOPER_NAME`, `DEVELOPER_WEBSITE_URL`, `DEVELOPER_PRIVACY_URL`, `DEVELOPER_TERMS_URL` | 아니요 (변수) | manifest 값. 미설정 시 빌드 스크립트 기본값 사용 |

```powershell
git tag v1.0.0; git push origin v1.0.0
```

> ⚠️ **이 저장소는 비공개입니다.** 고객은 비공개 저장소의 Release에 접근할 수 없으므로, 릴리스된 zip을 **공개 위치(공개 GitHub 저장소의 Release 또는 Azure Blob Storage 등)에 복사**한 뒤 그 링크를 고객에게 전달하세요. `.sha256` 파일을 함께 제공하면 고객이 무결성을 확인할 수 있습니다.

---

## 8. 보안·운영 참고

- **위임 권한만 사용.** 모든 호출은 로그인한 사용자 본인의 권한으로 실행됩니다. 서버는 데이터를 저장하지 않고, MSAL 토큰만 메모리에 캐시합니다.
- **쓰기 도구는 기본 비활성.** 활성화할 때는 조직 정책이 허용하는지 확인하세요. SKILL.md는 쓰기 전에 내용과 대상을 확인받도록 요구합니다.
- **첨부 다운로드**는 토큰을 `*.yammer.com` 호스트에만 보내고, 허용 목록에 있는 호스트만 가져옵니다.
- **속도 제한:** Viva Engage API는 `429`를 반환합니다 (사용자당 대략 30초에 10회). 서버는 재시도 안내 메시지를 전달합니다.
- **자주 보는 오류:**
  - `401 unauthorized`: 관리자 동의 누락 또는 네트워크가 native mode가 아님
  - `consent_required`: OBO 교환에 동의가 필요함. 관리자 동의를 부여하세요.

## 라이선스

MIT
