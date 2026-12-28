# Workflow 크레딧 실행 시험 기록 (2026-11-15, KST)

- 계정: QuinnC@<CDX-tenant>.OnMicrosoft.com
- 환경: Contoso (default) = Default-<ID>
- Workflow: credit-test-20261115 (flow id <ID>)
  - 수동 트리거 + 변수 초기화 1개 (testVar = "hello"), 커넥터 없음

## 1차 (20:50~20:58)
- 새 Workflow 디자이너 진입 시: 빨간 배너 표시
  "크레딧 한도에 도달했습니다. 게시된 후에는 관리자에게 크레딧을 추가로 요청할 때까지 이 워크플로가 실행되지 않습니다."
- 저장(초안) 후, 그리고 새로고침 후: 배너 사라짐
- 메뉴 `Run` 은 게시 전이라 비활성
- 게시 시도 20:53 -> 실패
  - 토스트: "Can't publish your workflow."
  - 오류 세부 정보 원문:
    "Flow cannot be activated due to insufficient Copilot Studio capacity in this environment. Learn more about capacity: https://aka.ms/messagecapacity."
- 실행 횟수: 0 (게시 단계에서 막힘), 사용 크레딧: 0

## 관리 화면 점검 (20:55~20:58)
- M365 관리 센터 > Copilot > 비용 관리 > 개요: "일부 지출 정책을 확인할 수 없습니다." -> workflow credit = "확인할 수 없음"
- 구성 탭: "일부 정책을 확인할 수 없습니다." / workflow credit = Enabled, 환경 1개, 모든 에이전트 및 서비스, No limit, 종량제(ME-<CDX-tenant>-<owner>-1)
- 정책 상세: 2026-11-15 생성, 범위 = 리소스 > 리소스 컬렉션 > 특정 환경 > Contoso (default), 한도 없음, 리소스 제한 끄기, 경고 끄기
- PPAC 환경 탭: Contoso (default) 할당 아니요 / 관리됨 아니요 / 종량제 아니요 / 소비 0
- PPAC 환경 상세 > Copilot 크레딧 관리 패널 배너:
  "이 환경의 Copilot 크레딧은 Microsoft 365 관리 센터의 지출 정책으로 관리됩니다. Power Platform 관리 센터의 용량 할당 및 연결된 청구 요금제는 적용되지 않습니다."
  (0 사용됨/0 할당됨, 저장 안 하고 취소)
- PPAC 청구 플랜: azuecopilotpayg(구독 ME-...-1, 미국), GHCPagentpayg(구독 ME-...-7, 미국)

## 2차 (21:05~21:10)
- M365 관리 센터 개요: 여전히 "일부 지출 정책을 확인할 수 없습니다." / workflow credit = "확인할 수 없음"
- 디자이너 재진입: 빨간 배너 없음, 상태 "초안", Run 비활성
- 게시 재시도 21:06:43 -> 실패, 같은 오류 원문:
  "Flow cannot be activated due to insufficient Copilot Studio capacity in this environment. Learn more about capacity: https://aka.ms/messagecapacity."
- PPAC 환경 목록: Contoso (default) 할당 아니요 / 종량제 아니요 / 소비 0 (변화 없음)
  - 환경 이름 옆 툴팁: "이 환경의 Copilot Studio 용량은 Microsoft 365 관리 센터에서 관리됩니다."
- Learn 문서: 환경 단위 정책은 "including apps and workflows deployed in those environments" 를 포함한다고 명시
- 실행 0회, 크레딧 0

## 정리
- 21:10 credit-test-20261115 삭제 완료 (워크플로 목록 2개 -> 1개)
- 남은 항목 EMEA FinOps Collector(다른 세션 것, 미게시)는 건드리지 않음
- 정책/PPAC 설정 변경 없음 (용량 관리 패널은 열었다가 취소)

## 스크린샷 (files\screens)
- 01_publish_error_205342.png
- 02_m365_overview_policy_unverified_205519.png
- 03_m365_policy_detail_205555.png
- 04_ppac_env_list_205639.png
- 05_ppac_manage_capacity_m365_managed_205800.png
- 06_m365_overview_still_unverified_2105_210609.png
- 07_ppac_env_list_recheck_210840.png

## 3차 - 정책 재생성 (사용자 승인 "정책 만들기", 21:16~)
- 삭제 전: 지출 정책 5개, 배너 "일부 정책을 확인할 수 없습니다." (workflow credit = 확인할 수 없음, 옛 policyId <ID>, Azure 리소스 생성자 OmarB)
- 21:17:47 옛 "workflow credit" 삭제 (추가 작업 -> 삭제 -> "정책 삭제")
- 삭제 직후: 정책 4개, "일부 정책을 확인할 수 없습니다" 배너 사라짐
- 21:20:33 새 정책 생성 (Quinn 계정)
  - 이름 workflow credit / 리소스 > 리소스 컬렉션 > 특정 환경 > Contoso (default) / 모든 에이전트 및 서비스
  - 월 한도: 2,000 입력 시 거부됨 -> 원문 "이 정책의 에이전트 수에 따라 허용되는 최소 값은 54,000 크레딧(≈ US$540.00)입니다. 업계 사용량 추세에 따라 135,000 크레딧(≈ US$1,350.00) 이상의 값이 권장됩니다." (다음 버튼 비활성)
    -> 허용 최소값 54,000 크레딧/월로 설정 (옛 정책은 한도 없음이었으므로 더 보수적)
  - 경고 켬, 80% (≈43,200 크레딧), 받는 사람 Quinn Campbell만 (기본값이던 MOD Administrator, Amber Rodriguez 제거), 에이전트 작성자 알림 끔
  - 청구: 종량제 ME-<CDX-tenant>-<owner>-1 (…0aa9)
  - 새 policyId: <ID>
- 생성 직후 구성 탭: 정책 5개, "일부 정책을 확인할 수 없습니다." 배너 다시 표시
- 21:21 새 시험 워크플로 credit-test-20261115-2 초안 (flow id <ID>), 수동 + 변수 초기화 testVar="hello"
  - 저장 전 빨간 배너 있음 -> 21:22 저장 후 배너 사라짐 (1차와 동일)
- 21:23 개요 탭: 새 정책도 "workflow credit — 확인할 수 없음" (상세 패널엔 이유 표시 없음)
- 원인 확인 (관리 센터가 쓰는 API, GET만):
  - GET /admin/api/neptunelicensing/configurationplans/health/summary (evaluatorVersion v10)
    -> workflow credit: status "Unknown", reasonCodes ["PolicyScopeNotSupported"], applicability.applies=false, source "Unresolved"
    -> 나머지 4개(사용자/그룹 범위): Healthy
    => "확인할 수 없음" = 관리 센터 상태 점검기가 "환경(리소스) 범위 정책"을 평가하지 못한다는 뜻. 만든 사람(Omar/Quinn)과 무관할 가능성 높음
  - GET /admin/api/neptunelicensing/configurationplans/e7c3df5e-... 
    -> scopeType "SelectedEnvironments", scopes [Default-1ca2ea4b-...], m365Policy [{meterType "CopilotStudio", state "Enabled"}], paygoEnabled true, limit 54000
    -> billingInstrument .../Microsoft.PowerPlatform/accounts/e7c3df5e-..., provopstat "Succeeded", sysid .../accounts/<ID>
    -> createdOn 2026-11-15T12:20:37Z, createdBy a6c177df-... (Quinn)
- 21:24 PPAC 환경 탭: Contoso (default) = 할당 아니요 / 종량제 아니요 / 선불 소비 0 / 테넌트에서 그리기 예 (변화 없음)
- 21:33 (생성 후 12분+) 재확인
  - health/summary (evaluatedAt 12:33:26Z): workflow credit 여전히 Unknown / PolicyScopeNotSupported / applies=false / Unresolved. 나머지 4개 Healthy.
  - 개요 탭: "일부 지출 정책을 확인할 수 없습니다 - workflow credit / 확인할 수 없음" 그대로
- 21:34:33 credit-test-20261115-2 게시 시도 -> 실패
  - 토스트: "Can't publish your workflow."
  - 오류 세부 정보(원문): "Flow cannot be activated due to insufficient Copilot Studio capacity in this environment. Learn more about capacity: https://aka.ms/messagecapacity."
  - 게시 전 디자이너 빨간 배너: 저장 후 열었을 때 없음 (저장 전에는 있었음)
  - 실행 0회, 크레딧 0
  - 방법 ③(다른 환경 우회)은 지시대로 하지 않음
- 21:35:36 credit-test-20261115-2 삭제 -> 목록에 EMEA FinOps Collector 1개만 남음
- 남아 있는 것: 새 정책 <ID> (54,000/월, 경고 80% Quinn, <owner>-1)
- 핵심 스크린샷: screens\11~19 (삭제 전/후, 범위, 2,000 거부, 생성 후 경고, PPAC, 12분 후 개요, 게시 오류, 삭제 후 목록)

## 4차 - 정책 삭제 + PPAC 청구 플랜 직접 연결 (방법 ②, 사용자 승인 "2를 해주고 정책 지우줘")
- 21:38:59 M365 관리 센터에서 정책 workflow credit (<ID>) 삭제
  - configurationplans API: 4개 남음 (All Users / Power User / Entity-A Cowork / Entity-B Cowork), 구성 탭 "Spending policies 4", 경고 배너 없음
  - Azure: .../copilot-credits-rg/providers/Microsoft.PowerPlatform/accounts/e7c3df5e-... -> 404 ResourceNotFound (같이 삭제됨). RG에는 account 3개(All Users, Power User, Entity-B a06e216d)만 남음
- 21:42 PPAC 환경 탭: Contoso (default) 이름 옆 ⓘ(M365 관리) 아이콘 사라지고 일반 링크로 바뀜 (삭제 후 약 3분, 대기 불필요)
- 21:43 Contoso 용량 관리 패널: "Microsoft 365 관리 센터의 지출 정책으로 관리됨" 배너 사라짐. 0 사용됨/0 할당됨, 테넌트에서 끌어오기 체크, 종량제 체크 해제 (패널에서는 저장 안 함)
- 21:43 PPAC 라이선싱 > 청구 플랜: azuecopilotpayg (사용 설정됨, <owner>-1, RG rg-azure-copilot-payg, 미국, 미터 = Dataverse / Copilot Studio / 에이전트용 Windows 365), GHCPagentpayg (<owner>-7)
- 21:45 azuecopilotpayg 세부 정보: 대상 환경 비어 있음 (기존 연결 없음 -> 덮어쓸 위험 없음). 환경 선택 화면은 6개 환경, 모두 미선택
- 21:46:33 플랜 편집 > 환경 추가 또는 제거 > Contoso (default)만 체크 > 환경 업데이트 > 저장 -> 오류 없음. 미터/이름은 바꾸지 않음
  - 세부 정보 재확인: 대상 환경 = Contoso (default)
- 21:47:48 PPAC 환경 탭 Contoso (default): 할당 아니요 / 관리됨 아니요 / 종량제 **예** / 선불 소비 0 / 종량제 소비 0 / 테넌트에서 그리기 아니요(예 -> 아니요로 바뀜)
- 21:48 새 Workflow 디자이너: 빨간 "크레딧 한도에 도달했습니다" 배너 **없음** (이전 1~3차에는 저장 전 표시)
- credit-test-20261115-3 (flow <ID>): 수동 트리거 + 변수 초기화 testVar String "hello"
  - 21:49:25 저장 OK
  - 21:49:50 게시 **성공** ("게시됨" 배지, 오류 없음)
  - 21:50:02 ⋯ > Run 1회 -> 21:50 **성공** (215ms, 변수 단계 0.05s, "11. 15. 오후 9:50에 실행된 성공")
  - 21:51 모니터 탭: 총 실행 0 / 사용한 크레딧 "—" (집계 지연, 아직 반영 안 됨). 예상 사용량은 액션 1~2개 수준
- 21:52:07 credit-test-20261115-3 삭제 -> 목록에 EMEA FinOps Collector 1개만 남음 (건드리지 않음)
- 유지: azuecopilotpayg <-> Contoso (default) 연결 (실제 수집 Workflow용)
- 실행 횟수: 1회 (재시도 불필요)
- 핵심 스크린샷: screens\21~33
