/** 처리 실패(Run.status = Failed)의 오류 코드를 사람이 읽는 한국어 사유와 「지금 할 일」로 바꾼다.
 *  화면 문구에는 이름·이메일을 넣지 않는다. 서버 메시지에서 꺼내 쓰는 것은 회차 키(예: 2028-1)와,
 *  변환 실패(CONVERSION_FAILED)의 [실패] 줄에 적힌 표준 분야 이름·문항 제목·파일 이름·숫자다(메일 주소는 가린다). */
import { ALL_SITTINGS } from "../engine/convert/standardNames.ts";
import { ENCRYPTED_OFFICE_MESSAGE, OLE_OFFICE_MESSAGE } from "./encryptedOffice.ts";
import { parseCauses, type FailureCause } from "./failureCause.ts";

export interface FailureExplanation {
  /** 코드를 찾지 못하면 null */
  code: string | null;
  known: boolean;
  title: string;
  reason: string;
  todo: string;
  /** 선택한 회차와 파일 안 회차를 둘 다 확실히 알 때만 채운다 */
  batch: { selected: string; found: string } | null;
  /** 변환 실패(CONVERSION_FAILED)의 원인 파일 (J92). 다른 코드면 null(원인 칸을 그리지 않음), 변환 실패인데 [원인] 줄이 없으면 [](원인 파일을 특정하지 못함) */
  causes: FailureCause[] | null;
}

interface Entry { title: string; reason: string; todo: string }

const ENTRIES: Record<string, Entry> = {
  WRONG_WORKSPACE: {
    title: "다른 회차의 파일을 올렸습니다",
    reason: "올린 파일 안에 적힌 회차가 지금 선택한 회차와 다릅니다.",
    todo: "화면 위에서 선택한 회차가 맞는지 확인하세요. 파일이 맞다면 그 파일의 회차를 선택해서 올리고, 선택한 회차가 맞다면 그 회차용 파일로 바꿔 새로 업로드하세요.",
  },
  CRITERIA_BATCH_MISMATCH: {
    title: "운영 기준표와 원본의 회차가 다릅니다",
    reason: "운영 기준표(Settings)의 연도·회차·응시일이 원본 파일의 회차 정보와 맞지 않습니다.",
    todo: "운영 기준표의 연도·회차·응시일과 원본 파일 Meta의 회차 키가 같은 회차인지 확인하세요. 다른 회차의 운영 기준표가 섞였다면 올바른 것으로 바꿔 전체 파일을 다시 업로드하세요.",
  },
  MIXED_BATCH: {
    title: "서로 다른 회차의 파일이 섞였습니다",
    reason: "한 번에 올린 파일들의 회차 키가 하나로 같지 않거나 비어 있습니다.",
    todo: "올린 파일을 모두 같은 회차의 것으로 통일하세요. 파일마다 Meta의 회차 키가 같은지 확인한 뒤 전체를 다시 업로드하세요.",
  },
  INVALID_BATCH: {
    title: "회차 키 형식이 올바르지 않습니다",
    reason: "원본의 회차 키가 YYYY-1 · YYYY-2 또는 YYYY-N-분야 형식이 아닙니다.",
    todo: "원본 Meta의 회차 키를 형식에 맞게 고친 뒤 다시 업로드하세요.",
  },
  EXAM_DATE_MISMATCH: {
    title: "응시일이 운영 기준과 다릅니다",
    reason: "응시자 목록의 응시일이 운영 기준표의 응시일과 같지 않습니다.",
    todo: "응시자 목록과 운영 기준표의 응시일을 맞춘 뒤 다시 업로드하세요.",
  },
  NO_FILES: {
    title: "원본 파일이 없습니다",
    reason: "서버가 처리할 원본 파일을 찾지 못했습니다.",
    todo: "Word·Excel 원본을 모두 선택해 다시 업로드하세요.",
  },
  UNSUPPORTED_FILE: {
    title: "지원하지 않는 파일 형식입니다",
    reason: "Word(.docx)와 Excel(.xlsx) 외의 파일이 포함돼 있습니다.",
    todo: "ZIP·PDF 등은 빼고 .docx / .xlsx 원본만 다시 업로드하세요.",
  },
  UNSUPPORTED_SCHEMA: {
    title: "원본 입력 형식이 맞지 않습니다",
    reason: "원본 파일의 입력 형식 버전이 이 처리 흐름과 맞지 않습니다.",
    todo: "변환기로 최신 입력 형식의 파일을 다시 만든 뒤 업로드하세요.",
  },
  SOURCE_FILE_TOO_LARGE: {
    title: "파일이 너무 큽니다",
    reason: "현재 업로드 범위는 파일당 10 MB 미만입니다.",
    todo: "크기가 큰 파일을 줄이거나 나눈 뒤 다시 업로드하세요.",
  },
  DUPLICATE_SOURCE: {
    title: "같은 유형의 파일이 두 개 이상입니다",
    reason: "같은 종류의 원본이 중복으로 올라왔습니다.",
    todo: "유형별로 파일을 하나씩만 남긴 뒤 다시 업로드하세요.",
  },
  DUPLICATE_SOURCE_FILE: {
    title: "파일 이름이 중복됩니다",
    reason: "대소문자만 다른 이름을 포함해 같은 이름의 파일이 있습니다.",
    todo: "파일 이름이 겹치지 않게 바꾼 뒤 다시 업로드하세요.",
  },
  SOURCE_FILE_SET_MISMATCH: {
    title: "업로드 파일 목록이 서버 기록과 다릅니다",
    reason: "서버에 저장된 파일 목록이 업로드 명세와 맞지 않습니다.",
    todo: "잠시 후에도 같으면 새 요청으로 전체 파일을 다시 업로드하고, 반복되면 앱 관리자에게 알려 주세요.",
  },
  SOURCE_SIZE_MISMATCH: {
    title: "저장된 파일 크기가 다릅니다",
    reason: "서버에 저장된 파일 크기가 업로드 명세와 다릅니다. 업로드 중 손상됐을 수 있습니다.",
    todo: "새 요청으로 전체 파일을 다시 업로드하세요. 반복되면 앱 관리자에게 알려 주세요.",
  },
  INVALID_SOURCE_MANIFEST: {
    title: "업로드 명세를 읽을 수 없습니다",
    reason: "원본 파일 명세의 형식이 올바르지 않습니다.",
    todo: "새 요청으로 다시 업로드하고, 반복되면 앱 관리자에게 알려 주세요.",
  },
  SOURCE_IO_ERROR: {
    title: "서버가 원본 파일을 읽지 못했습니다",
    reason: "서버에서 원본 파일을 읽는 중 오류가 났습니다.",
    todo: "새 요청으로 다시 업로드하고, 반복되면 앱 관리자에게 알려 주세요.",
  },
  MISSING_SHEET: {
    title: "필요한 시트가 없습니다",
    reason: "원본 Excel에 처리에 필요한 시트가 빠져 있습니다.",
    todo: "원본의 시트 이름을 확인해 빠진 시트를 채운 뒤 다시 업로드하세요. 오류 상세에 시트 이름이 있습니다.",
  },
  EMPTY_SHEET: {
    title: "비어 있는 시트가 있습니다",
    reason: "원본 Excel의 시트에 내용이 없습니다.",
    todo: "비어 있는 시트에 데이터를 채우거나 올바른 파일로 바꿔 다시 업로드하세요.",
  },
  INVALID_HEADERS: {
    title: "열 이름이 올바르지 않습니다",
    reason: "원본 시트의 열 이름이 비어 있거나 중복돼 있습니다.",
    todo: "머리글 행을 확인해 열 이름이 겹치거나 비지 않게 고친 뒤 다시 업로드하세요.",
  },
  MISSING_COLUMN: {
    title: "필수 열이 없거나 비어 있습니다",
    reason: "원본 시트에 필요한 열이 없거나 값이 비어 있습니다.",
    todo: "오류 상세의 열 이름을 확인해 채운 뒤 다시 업로드하세요.",
  },
  ROW_COUNT_MISMATCH: {
    title: "행 수가 운영 기준표와 다릅니다",
    reason: "운영 기준표에 적힌 행 수와 원본의 실제 행 수가 맞지 않습니다.",
    todo: "원본에서 행이 빠지거나 더해지지 않았는지 확인하세요. 파일을 바꿨다면 운영 기준표도 함께 맞춘 뒤 전체를 다시 업로드하세요.",
  },
  MISSING_SOURCE: {
    title: "운영 기준표가 요구하는 원본이 없습니다",
    reason: "운영 기준표에 적힌 원본 시트가 올린 파일에 없습니다.",
    todo: "빠진 원본 파일을 추가해 전체를 다시 업로드하세요.",
  },
  MISSING_CRITERIA: {
    title: "운영 기준표 설정이 빠졌습니다",
    reason: "운영 기준표의 필수 설정이 비어 있습니다.",
    todo: "운영 기준표 Settings의 필수 항목을 채운 뒤 다시 업로드하세요.",
  },
  INVALID_CRITERIA: {
    title: "운영 기준이 올바르지 않습니다",
    reason: "운영 기준표의 값이 허용되지 않는 형태입니다.",
    todo: "운영 기준표의 해당 값을 고친 뒤 다시 업로드하세요.",
  },
  INVALID_RULES: {
    title: "점수 규칙을 읽을 수 없습니다",
    reason: "점수 규칙(등급 하한·가중치·유지 기간)의 형식이나 값이 올바르지 않습니다.",
    todo: "앱의 규칙 화면에서 저장된 규칙을 확인하고 고친 뒤 다시 처리하세요.",
  },
  UNMATCHED_EMPLOYEE_EMAIL: {
    title: "이메일이 인사 정보와 일치하지 않습니다",
    reason: "응시·성적 원본의 이메일 중 인사 정보나 응시자 목록에서 찾을 수 없는 것이 있습니다.",
    todo: "원본의 이메일을 인사 정보와 맞춘 뒤 새로 업로드하세요. 오류 샘플을 올렸다면 예상된 거절 결과입니다.",
  },
  UNMATCHED_APPLICATION: {
    title: "이메일이 신청 정보와 일치하지 않습니다",
    reason: "응시·성적 원본의 이메일 중 신청 정보에서 찾을 수 없는 것이 있습니다.",
    todo: "신청 정보와 응시·성적 원본의 이메일을 맞춘 뒤 새로 업로드하세요.",
  },
  UNMATCHED_QUESTION_TITLE: {
    title: "문항 제목이 해설지와 일치하지 않습니다",
    reason: "성적 원본의 문항 제목이 Word 해설지 기준에 없습니다.",
    todo: "문항 제목을 해설지와 맞춘 뒤 다시 업로드하세요.",
  },
  MISSING_RESPONSE: {
    title: "문항 성적이 누락됐습니다",
    reason: "응시자의 문항 성적이 일부 빠져 있습니다.",
    todo: "응시자별 문항 성적이 모두 있는지 확인한 뒤 다시 업로드하세요.",
  },
  REVIEW_LIMIT_EXCEEDED: {
    title: "검수 대상이 기준을 넘어 처리를 보류했습니다",
    reason: "자동 처리 결과 중 검수 대상이 허용 건수를 넘었습니다.",
    todo: "입력 데이터와 규칙에 오류가 없는지 먼저 확인한 뒤 다시 업로드하세요.",
  },
  UserAssertionExpired: {
    title: "도구 연결 인증이 만료됐습니다",
    reason: "원본을 읽는 도구의 인증이 만료됐습니다. 파일 내용의 문제는 아닙니다.",
    todo: "운영자가 도구 연결을 다시 확인한 뒤 새 요청으로 진행해야 합니다. 같은 파일을 반복해서 올리지 마세요.",
  },
  TRANSPORT_TOOL_UNAVAILABLE: {
    title: "처리 도구에 연결할 수 없습니다",
    reason: "원본을 읽는 도구에 연결하지 못했습니다. 파일 내용의 문제는 아닙니다.",
    todo: "운영자가 도구 연결을 확인한 뒤 새 요청으로 진행해야 합니다. 같은 파일을 반복해서 올리지 마세요.",
  },
  // 해설지(Word) 문제
  WORD_METADATA_REQUIRED: {
    title: "해설지에서 회차·직무분야를 읽지 못했습니다",
    reason: "Word 해설지에 회차와 직무분야가 하나씩 정확히 적혀 있어야 하는데 확인되지 않았습니다.",
    todo: "해설지 머리말의 회차·직무분야가 각각 하나씩 있는지 확인하고 고친 뒤 다시 업로드하세요.",
  },
  DUPLICATE_WORD_FIELD: {
    title: "해설지에 같은 항목이 두 번 적혀 있습니다",
    reason: "Word 해설지의 문항 항목 중 같은 이름이 중복돼 있습니다.",
    todo: "오류 상세에 나온 항목이 해설지에 한 번만 있도록 고친 뒤 다시 업로드하세요.",
  },
  WORD_REVIEW_REQUIRED: {
    title: "해설지에서 문항 표를 찾지 못했습니다",
    reason: "Word 해설지 안에 읽을 수 있는 문항 표가 없습니다.",
    todo: "해설지에 문항 표가 있는지, 표 모양이 기존 해설지와 같은지 확인한 뒤 다시 업로드하세요.",
  },
  MISSING_QUESTIONS: {
    title: "문항 기준을 만들 해설지가 없습니다",
    reason: "문항 기준을 읽어 올 Word 해설지가 한 건도 올라오지 않았습니다.",
    todo: "직무분야별 Word 해설지를 함께 선택해 전체 파일을 다시 업로드하세요.",
  },
  DUPLICATE_OR_UNKNOWN_QUESTION: {
    title: "해설지의 문항 제목 또는 직무분야를 확인해 주세요",
    reason: "해설지에 같은 문항 제목이 중복되거나 운영 기준표에 없는 직무분야가 있습니다.",
    todo: "해설지의 문항 제목이 중복되지 않는지, 직무분야 이름이 운영 기준표와 같은지 확인한 뒤 다시 업로드하세요.",
  },
  QUESTION_POINTS_MISMATCH: {
    title: "문항 배점 합계가 100점이 아닙니다",
    reason: "한 직무분야의 문항 배점을 모두 더해도 100점이 되지 않습니다.",
    todo: "해설지의 문항별 배점을 확인해 합계가 100점이 되게 고친 뒤 다시 업로드하세요.",
  },
  INVALID_CORE_SKILLS: {
    title: "핵심스킬 정의표에 문제가 있습니다",
    reason: "운영 기준표의 핵심스킬 정의(CoreSkills 시트)가 규칙에 맞지 않습니다.",
    todo: "오류 상세에 나온 위치의 핵심스킬 정의를 고친 뒤 운영 기준표를 다시 올려 전체를 새로 업로드하세요.",
  },
  SKILL_NOT_IN_DEFINITION: {
    title: "해설지의 스킬명이 정의표에 없습니다",
    reason: "해설지 문항의 핵심스킬 이름이 운영 기준표의 핵심스킬 정의에 없습니다.",
    todo: "오류 상세에 적힌 스킬명을 정의표의 이름과 똑같이 맞춰 해설지를 고친 뒤 다시 업로드하세요.",
  },
  // 운영 기준표(Settings) 문제
  UNSUPPORTED_ROUNDING: {
    title: "지원하지 않는 반올림 방식입니다",
    reason: "운영 기준표의 반올림 설정이 이 처리 흐름이 지원하는 값이 아닙니다.",
    todo: "운영 기준표의 반올림 설정을 지원하는 값(버림 또는 반올림)으로 고친 뒤 다시 업로드하세요.",
  },
  INVALID_SCORE_POLICY: {
    title: "점수 정책 값이 기준과 다릅니다",
    reason: "자격증 가산점(최대 5점)과 최종 점수 상한(100점) 설정이 명세와 다릅니다.",
    todo: "운영 기준표의 가산점·최종 점수 상한을 명세에 맞게 고친 뒤 다시 업로드하세요.",
  },
  INVALID_SKILL_BANDS: {
    title: "스킬 진단 구간 값이 올바르지 않습니다",
    reason: "스킬 진단의 강점 기준 점수가 보완 기준 점수보다 높지 않습니다.",
    todo: "운영 기준표의 스킬 진단 구간을 고친 뒤 다시 업로드하세요.",
  },
  INVALID_TRACK_WEIGHT: {
    title: "본진단 가중치가 기준과 다릅니다",
    reason: "본진단 비중은 바이브 대상 직무분야 80%, 그 외 100%여야 합니다.",
    todo: "운영 기준표의 직무분야별 가중치를 기준에 맞게 고친 뒤 다시 업로드하세요.",
  },
  VIBE_WEIGHT_NOT_REDUCED: {
    title: "바이브 대상 직무의 본진단 가중치가 100%입니다",
    reason: "바이브 대상 직무분야는 본진단 80%에 바이브 점수를 더합니다. 운영 규칙에 100%로 남아 있으면 점수가 부풀려져 처리를 멈췄습니다.",
    todo: "규칙 화면에서 해당 직무분야의 본진단 가중치를 0.8로 고쳐 새 버전으로 저장한 뒤 다시 처리하세요.",
  },
  NON_VIBE_WEIGHT_REDUCED: {
    title: "바이브 대상이 아닌 직무의 본진단 가중치가 100%가 아닙니다",
    reason: "바이브 대상이 아닌 직무분야는 바이브 점수 없이 본진단 100%로 점수를 냅니다. 운영 규칙에 100%보다 작게 남아 있으면 점수가 깎여 처리를 멈췄습니다.",
    todo: "규칙 화면에서 해당 직무분야의 본진단 가중치를 1로 고쳐 새 버전으로 저장한 뒤 다시 처리하세요.",
  },
  INVALID_GRADES: {
    title: "등급 기준 점수가 명세와 다릅니다",
    reason: "등급을 나누는 기준 점수(90·75·60·0)가 운영 기준표와 맞지 않습니다.",
    todo: "운영 기준표의 등급 기준 점수를 명세대로 고친 뒤 다시 업로드하세요.",
  },
  // 바이브(Vibe) 성적 문제
  INVALID_VIBE_TRACK: {
    title: "바이브 대상 직무분야가 맞지 않습니다",
    reason: "바이브 대상으로 지정한 직무분야가 직무 기준에 없거나, 문항 기준의 바이브 여부와 다릅니다.",
    todo: "운영 기준표의 바이브 대상 직무분야와 해설지의 직무분야를 서로 맞춘 뒤 다시 업로드하세요.",
  },
  INVALID_VIBE_STATUS: {
    title: "바이브 진행상태 값이 올바르지 않습니다",
    reason: "바이브 진행상태는 「응시완료」 또는 「미진행」만 쓸 수 있습니다.",
    todo: "바이브 성적의 진행상태 칸을 두 값 중 하나로 고친 뒤 다시 업로드하세요.",
  },
  VIBE_LEGACY_COLUMN: {
    title: "바이브 성적에 예전 열이 남아 있습니다",
    reason: "바이브 성적 파일에 더 이상 쓰지 않는 「종합점수」 열이 있습니다.",
    todo: "변환기로 최신 형식의 바이브 성적을 다시 만들어 업로드하세요.",
  },
  UNEXPECTED_VIBE_EMPLOYEE: {
    title: "바이브 성적에 신청하지 않은 사람이 있습니다",
    reason: "바이브 성적의 이메일 중 신청정보에 없는 사람이 있습니다.",
    todo: "바이브 성적과 신청정보의 응시자 명단이 같은지 확인한 뒤 다시 업로드하세요.",
  },
  VIBE_SCORE_STATUS_MISMATCH: {
    title: "바이브 점수와 진행상태가 맞지 않습니다",
    reason: "진행상태와 점수가 어긋납니다. 예를 들어 미진행인데 점수가 있거나, 응시완료인데 점수가 없습니다.",
    todo: "바이브 성적의 진행상태와 점수를 서로 맞게 고친 뒤 다시 업로드하세요.",
  },
  // 원본 데이터 값 문제
  FORMULA_INPUT: {
    title: "원본에 수식이 들어 있습니다",
    reason: "원본 Excel 칸에 계산 수식이 있어 확정된 값을 읽을 수 없습니다.",
    todo: "수식이 있는 칸을 값으로 바꿔 저장한 뒤 다시 업로드하세요.",
  },
  MISSING_VALUE: {
    title: "꼭 필요한 값이 비어 있습니다",
    reason: "원본의 필수 칸 중 비어 있는 곳이 있습니다.",
    todo: "오류 상세에 나온 항목을 채운 뒤 다시 업로드하세요.",
  },
  NUMBER_OUT_OF_RANGE: {
    title: "숫자가 허용 범위를 벗어났습니다",
    reason: "원본의 숫자 값이 허용되는 범위 밖에 있습니다.",
    todo: "오류 상세에 나온 항목의 숫자를 허용 범위 안으로 고친 뒤 다시 업로드하세요.",
  },
  INVALID_HISTORY: {
    title: "과거 등급 기록을 확인해 주세요",
    reason: "과거 등급·응시일·유효 만료일 중 서로 맞지 않는 값이 있습니다.",
    todo: "인사 정보의 과거 등급 기록을 확인해 고친 뒤 다시 업로드하세요.",
  },
  CORRECT_FLAG_MISMATCH: {
    title: "문항 정오답과 획득점수가 맞지 않습니다",
    reason: "문항 성적에서 정답 여부와 획득 점수가 서로 어긋납니다.",
    todo: "문항 성적의 정오답과 획득점수가 일치하는지 확인해 고친 뒤 다시 업로드하세요.",
  },
  COMPARISON_PARTICIPANT_MISMATCH: {
    title: "대조용 성적과 응시자 명단이 다릅니다",
    reason: "대조용 성적(results)에 있는 사람과 응시자 목록의 사람이 같지 않습니다.",
    todo: "두 파일의 응시자 명단을 맞춘 뒤 다시 업로드하세요.",
  },
  UNMATCHED_CERTIFICATE_EMPLOYEE: {
    title: "자격증 명단에 인사 정보에 없는 사람이 있습니다",
    reason: "자격증 정보의 이메일이 인사 정보에서 찾아지지 않습니다.",
    todo: "자격증 정보의 이메일이 인사 정보와 같은지 확인한 뒤 다시 업로드하세요.",
  },
  MIXED_APPLICATION_BATCH: {
    title: "신청정보에 다른 회차가 섞여 있습니다",
    reason: "신청정보 안에 선택한 회차가 아닌 신청 건이 들어 있습니다.",
    todo: "신청정보에서 다른 회차 신청 건을 빼고 다시 업로드하세요.",
  },
  UNKNOWN_SOURCE_TYPE: {
    title: "원본 파일의 종류를 알 수 없습니다",
    reason: "파일 안의 구성이 이 처리 흐름이 아는 원본 종류와 맞지 않습니다.",
    todo: "변환기로 만든 원본인지, 파일이 바뀌지 않았는지 확인한 뒤 다시 업로드하세요.",
  },
  SOURCE_HASH_MISMATCH: {
    title: "원본 파일 내용이 업로드 때와 다릅니다",
    reason: "처리 단계에서 읽은 파일의 내용이 업로드 때의 내용과 달라 믿고 쓸 수 없습니다.",
    todo: "파일을 수정하지 말고 같은 원본을 새 요청으로 다시 업로드하세요. 반복되면 앱 관리자에게 알리세요.",
  },
  // 검수 사유가 실패 설명에 함께 나오는 경우
  TOTAL_SCORE_MISMATCH: {
    title: "문항 합계와 응시자 총점이 다릅니다",
    reason: "문항 점수를 더한 값과 원본의 응시자 총점이 맞지 않습니다.",
    todo: "원본의 문항 성적과 응시자 총점을 확인해 고친 뒤 다시 업로드하세요.",
  },
  COMPARISON_TOTAL_MISMATCH: {
    title: "대조용 총점이 다릅니다",
    reason: "대조용 성적(results)의 총점이 계산된 총점과 다릅니다.",
    todo: "대조용 성적과 문항 성적 중 틀린 쪽을 찾아 고친 뒤 다시 업로드하세요.",
  },
  MISSING_VIBE_STATUS: {
    title: "바이브 응시 기록이 없습니다",
    reason: "바이브 대상자인데 응시 또는 미진행 기록이 없습니다.",
    todo: "바이브 성적에 해당 응시자의 진행상태를 채운 뒤 다시 업로드하세요.",
  },
  CERTIFICATE_NAME_MISMATCH: {
    title: "자격증 이름이 인정 목록과 다릅니다",
    reason: "보유 자격증의 이름이 운영 기준표의 인정 자격증 이름과 맞지 않습니다.",
    todo: "자격증 이름을 인정 목록과 같게 고친 뒤 다시 업로드하세요.",
  },
  // 도구 출력 읽기·저장 단계(운영자 확인 영역)
  MISSING_CORE_SKILLS_LOADER: {
    title: "처리 스크립트 구성이 빠져 있습니다",
    reason: "운영 기준표에 핵심스킬 정의가 있는데 이를 읽는 스크립트 파일이 없습니다.",
    todo: "앱 관리자가 처리 스킬 패키지를 다시 올려야 합니다. 같은 파일을 반복해서 올리지 마세요.",
  },
  INVALID_DIAGNOSIS: {
    title: "진단 문장이 작성 규칙에 맞지 않습니다",
    reason: "자동 작성된 진단 문장이 문장 수·길이·금지 표현 등의 규칙을 통과하지 못했습니다.",
    todo: "앱 관리자에게 오류 상세를 전달해 원인을 확인한 뒤 새 요청으로 진행하세요.",
  },
  RESULT_PAYLOAD_VALIDATION_FAILED: {
    title: "결과 저장용 자료 검증에 실패했습니다",
    reason: "처리 결과를 저장하기 전의 확인 단계에서 값이 맞지 않았습니다.",
    todo: "앱 관리자에게 오류 상세를 전달해 원인을 확인한 뒤 새 요청으로 진행하세요.",
  },
  SOURCE_READ_FAILED: {
    title: "원본 파일을 읽어 오지 못했습니다",
    reason: "처리 단계가 올린 원본을 끝까지 읽지 못해 처리를 멈췄습니다. 파일 내용의 문제가 아닐 수 있습니다.",
    todo: "잠시 뒤 새 요청으로 다시 처리하세요. 반복되면 오류 상세의 파일 이름과 함께 앱 관리자에게 알려 주세요.",
  },
  // 원본을 구간으로 나눠 처리하는 단계(계획 · 구간 · 합치기)
  PLAN_INVALID: {
    title: "처리 계획을 만들지 못했습니다",
    reason: "원본을 구간으로 나누는 계획이 올바르지 않습니다. 응시자가 없거나 식별 키가 겹쳤을 수 있습니다.",
    todo: "응시자 목록을 확인한 뒤 새 요청으로 다시 업로드하세요. 반복되면 앱 관리자에게 알려 주세요.",
  },
  INVALID_NORMALIZED: {
    title: "처리 중간 결과를 읽을 수 없습니다",
    reason: "구간을 나누는 데 필요한 1단계 결과가 없거나 형식이 맞지 않습니다.",
    todo: "새 요청으로 다시 업로드하세요. 반복되면 앱 관리자에게 알려 주세요.",
  },
  PLAN_ORDER_MISMATCH: {
    title: "계획을 세운 뒤 원본이 바뀐 것 같습니다",
    reason: "구간 계획을 세운 뒤 응시자 순서나 인원이 달라졌습니다.",
    todo: "업로드 중에 원본을 바꾸지 않았는지 확인하고 새 요청으로 전체 파일을 다시 업로드하세요.",
  },
  CHUNK_TOO_LARGE: {
    title: "구간 결과 파일이 너무 큽니다",
    reason: "한 구간의 결과가 저장 크기 한도를 넘었습니다. 진단 문장이 아주 길 때 생길 수 있습니다.",
    todo: "앱 관리자에게 알려 구간 크기 설정을 낮춰 달라고 하세요.",
  },
  CHUNK_INCONSISTENT: {
    title: "구간 결과가 계획과 맞지 않습니다",
    reason: "구간 결과의 구간 번호·시도 번호·인원이 계획과 다릅니다.",
    todo: "앱 관리자에게 알려 주세요. 끝난 구간은 보존되어 있습니다.",
  },
  CHUNK_FILE_EXISTS: {
    title: "같은 시도의 결과 파일이 이미 있습니다",
    reason: "같은 구간·같은 시도 번호의 파일이 이미 있고 내용이 달라서 덮어쓰지 않고 멈췄습니다.",
    todo: "앱 관리자에게 알려 주세요. 관리자가 그 구간 행을 다시 돌리면 새 시도 번호로 이어집니다.",
  },
  CHUNKS_INCOMPLETE: {
    title: "아직 끝나지 않은 구간이 있습니다",
    reason: "모든 구간이 끝나야 결과를 합칠 수 있습니다. 끝난 구간은 그대로 보존됩니다.",
    todo: "잠시 기다리세요. 오래 걸리면 앱 관리자에게 알려 주세요.",
  },
  DIAG_MODE_UNSUPPORTED: {
    title: "선택한 진단 방식을 아직 지원하지 않습니다",
    reason: "이 처리 흐름은 Agent 진단 방식만 지원합니다.",
    todo: "앱 관리자에게 알려 주세요.",
  },
  INDEX_INCONSISTENT: {
    title: "합친 결과 목록이 구간 파일과 맞지 않습니다",
    reason: "결과 목록의 파일 이름·크기·내용이 구간 파일과 달라 결과를 열지 않았습니다.",
    todo: "새 요청으로 다시 업로드하세요. 반복되면 앱 관리자에게 알려 주세요.",
  },
  // 부모가 Running으로 남는 상태의 코드라 보통은 처리 중 카드의 경고로 보인다. 부모가 Failed로 끝난 경우를 위해 사유도 둔다.
  CHUNK_RETRIES_EXHAUSTED: {
    title: "일부 구간을 끝내지 못했습니다",
    reason: "구간을 정해진 횟수만큼 다시 시도했지만 끝내지 못했습니다. 끝난 구간은 안전합니다.",
    todo: "앱 관리자에게 알려 주세요. 관리자가 실패한 구간 행의 Status를 Queued로 바꾸면 그 구간만 다시 처리합니다.",
  },
  // 앱이 직접 처리하는 경로(src/pipeline)의 코드
  APP_SOURCE_CHANGED: {
    title: "처리를 이어가려는데 원본이 바뀌었습니다",
    reason: "처음 처리를 시작할 때 확인한 원본 파일과 지금 저장소에 있는 파일의 크기나 내용이 다릅니다.",
    todo: "원본을 바꾸지 않았는지 확인하고, 필요하면 올바른 파일로 새로 올려 처리를 다시 시작하세요.",
  },
  APP_SAVE_FAILED: {
    title: "처리 결과를 저장하지 못했습니다",
    reason: "앱이 결과 파일이나 처리 기록을 저장하는 중 오류가 나 처리를 멈췄습니다. 끝난 구간은 보존되어 있습니다.",
    todo: "새로고침한 뒤 같은 회차를 다시 처리하세요. 반복되면 오류 상세와 함께 앱 관리자에게 알려 주세요.",
  },
  APP_RESUME_NO_SOURCES: {
    title: "이어서 처리할 원본 기록이 없습니다",
    reason: "이전 처리에 사용한 원본 파일 목록이 남아 있지 않아 이어서 처리할 수 없습니다.",
    todo: "원본을 다시 올려 새로 처리하세요. 반복되면 앱 관리자에게 알려 주세요.",
  },
  DIAG_CHUNK_FAILED: {
    title: "진단 문장을 받지 못한 구간이 있습니다",
    reason: "AI가 보낸 진단 문장이 정해진 형식에 맞지 않아 여러 번 다시 요청했지만 해결되지 않아 처리를 멈췄습니다. 결과는 공개되지 않았습니다.",
    todo: "같은 회차에서 「처리 시작」을 다시 누르세요. 같은 오류가 반복되면 오류 상세와 함께 앱 관리자에게 알려 주세요.",
  },
  APP_UNEXPECTED: {
    title: "처리 중 예상하지 못한 오류가 났습니다",
    reason: "앱이 처리하는 중 사유가 정리되지 않은 오류가 나 처리를 멈췄습니다.",
    todo: "앱 관리자에게 아래 오류 상세를 전달해 원인을 확인한 뒤 새 요청으로 진행하세요.",
  },
  // 처리 요청을 만들다가 탭이 닫힌 흔적(Run 기록이 정리)이라 처리는 시작되지 않았다
  RUN_ORPHANED: {
    title: "처리 요청을 만들다가 중단됐습니다",
    reason: "처리를 시작하기 전에 화면이 닫히거나 연결이 끊겨 이 요청은 시작되지 않았습니다. 결과에는 영향이 없습니다.",
    todo: "같은 회차에서 「처리 시작」을 다시 누르세요.",
  },
  RUN_LOCKED: {
    title: "같은 회차를 다른 곳이 먼저 처리하고 있습니다",
    reason: "같은 회차를 다른 화면이 동시에 시작해 이 요청은 시작하지 않았습니다. 먼저 시작한 처리가 계속됩니다.",
    todo: "먼저 시작한 처리가 끝날 때까지 기다린 뒤 결과를 확인하세요.",
  },
  RUN_CLAIM_FAILED: {
    title: "처리 요청을 시작하지 못했습니다",
    reason: "회차에 처리 요청을 연결하는 도중 저장소 오류가 나 이 요청은 시작되지 않았습니다. 결과에는 영향이 없습니다.",
    todo: "잠시 뒤 같은 회차에서 「처리 시작」을 다시 누르세요. 반복되면 앱 관리자에게 알려 주세요.",
  },
  // 앱 안 변환기가 원본을 처리용 자료로 바꾸지 못했다. 구체 사유(암호 걸린 엑셀 등)는 오류 상세의 [실패] 줄에 있다
  CONVERSION_FAILED: {
    title: "원본을 처리용 자료로 바꾸지 못했습니다",
    reason: "올린 원본을 처리용 자료로 바꾸는 중 원본 내용이 처리 기준에 맞지 않아 멈췄습니다. 대부분 원본 파일이나 값의 문제입니다.",
    todo: "아래 「오류 상세」의 [실패] 줄에 적힌 파일과 내용을 확인해 원본을 고친 뒤 다시 처리하세요. 원인을 모르겠으면 오류 상세를 앱 관리자에게 전달하세요.",
  },
};

// 결과를 저장한 뒤 다시 읽어 확인하는 단계의 오류
for (const code of ["RESULT_UPLOAD_FAILED", "RESULT_VERIFY_FAILED"]) {
  ENTRIES[code] = {
    title: "결과 저장을 확인하지 못했습니다",
    reason: "결과 파일을 저장했다고 했지만 다시 읽어 확인하니 크기나 내용이 맞지 않았습니다.",
    todo: "새 요청으로 다시 업로드하세요. 반복되면 앱 관리자에게 알려 주세요.",
  };
}

// 도구 출력을 읽어 처리 폴더에 옮기는 단계의 오류: 사용자가 파일을 고칠 문제가 아니라 운영자가 확인할 문제다.
for (const code of ["DUPLICATE_TOOL_OUTPUT_FILE", "INPUT_DIRECTORY_EXISTS", "INVALID_RUN_ID", "INVALID_TOOL_OUTPUT_FILE",
  "INVALID_TOOL_OUTPUT_MAPPING", "INVALID_TOOL_OUTPUT_PAYLOAD", "SOURCE_PATH_MISMATCH", "TOOL_OUTPUT_DOWNLOAD_FAILED",
  "TOOL_OUTPUT_FILE_SET_MISMATCH", "TOOL_OUTPUT_NAME_MISMATCH", "TOOL_OUTPUT_TOO_LARGE", "UNSUPPORTED_SOURCE_ARCHIVE",
  "INVALID_SOURCE_ARCHIVE", "INVALID_TOOL_OUTPUT_BASE64", "INVALID_TOOL_OUTPUT_JSON", "SOURCE_STAGING_IO_ERROR"]) {
  ENTRIES[code] = {
    title: "원본을 처리 단계로 옮기지 못했습니다",
    reason: "업로드한 원본을 처리 단계로 전달하는 중 확인이 실패했습니다. 파일 내용의 문제가 아닐 수 있습니다.",
    todo: "앱 관리자에게 아래 오류 코드와 오류 상세를 전달해 원인을 확인한 뒤 새 요청으로 진행하세요. 같은 파일을 반복해서 올리지 마세요.",
  };
}

for (const code of ["INVALID_EMAIL", "INVALID_NUMBER", "INVALID_DATE", "INVALID_BOOLEAN", "DUPLICATE_OR_EMPTY_KEY", "DUPLICATE_RESPONSE",
  "DUPLICATE_EMPLOYEE_NO", "PERSON_KEY_COLLISION", "INVALID_HISTORY_VALIDITY", "NO_PARTICIPANTS"]) {
  ENTRIES[code] = {
    title: "원본 데이터 값을 확인해 주세요",
    reason: "원본 안의 값(형식·중복·누락)이 처리 기준에 맞지 않습니다.",
    todo: "오류 상세의 위치 안내를 보고 원본의 해당 값을 고친 뒤 다시 업로드하세요.",
  };
}

/** 사유가 정리된 오류 코드 목록(누락 방지 시험용) */
export function knownFailureCodes(): string[] {
  return Object.keys(ENTRIES);
}

const GENERIC: Entry = {
  title: "처리가 중단됐습니다",
  reason: "자동 처리 중 오류가 나 중단됐습니다. 이 오류 코드는 아직 앱에 사유가 정리돼 있지 않습니다.",
  todo: "아래 오류 코드와 오류 상세를 앱 관리자에게 전달해 원인을 확인하세요. 원인을 해결한 뒤 새 요청으로 진행하세요.",
};

const BATCH_KEY = /(?<![\d-])(\d{4}-[1-5](?:-[A-Za-z][A-Za-z0-9_]*)?)(?!\d|-\d)/g;
const BATCH_CODES = new Set(["WRONG_WORKSPACE", "CRITERIA_BATCH_MISMATCH", "MIXED_BATCH"]);
const CODE_LIKE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;

export interface FailureSource {
  error: string;
  /** Snapshot.logs 항목: action은 「Error · 코드」 형식 */
  logs?: { time?: string; action: string; detail: string }[];
}

function knownCodeIn(text: string): string | null {
  let best: { code: string; at: number } | null = null;
  for (const code of Object.keys(ENTRIES)) {
    const at = text.search(new RegExp(`(?<![A-Za-z0-9_])${code}(?![A-Za-z0-9_])`));
    if (at >= 0 && (!best || at < best.at)) best = { code, at };
  }
  return best?.code ?? null;
}

export function batchKeysIn(text: string): string[] {
  return [...new Set([...text.matchAll(BATCH_KEY)].map(match => match[1]))];
}

function pairBatch(code: string | null, selected: string | undefined, text: string): FailureExplanation["batch"] {
  if (!code || !BATCH_CODES.has(code) || !selected) return null;
  const others = batchKeysIn(text).filter(key => key !== selected);
  return others.length === 1 ? { selected, found: others[0] } : null;
}

/** 실패한 실행의 사유를 만든다. 실패가 아니면 null. selectedBatchKey는 지금 화면에서 선택한 회차 키. */
export function explainFailure(status: string | undefined, source: FailureSource, selectedBatchKey?: string): FailureExplanation | null {
  if (status !== "Failed") return null;
  const errorLogs = [...source.logs ?? []]
    .filter(log => /^Error\b/.test(log.action))
    .sort((a, b) => (Date.parse(b.time ?? "") || 0) - (Date.parse(a.time ?? "") || 0));
  const pools = [source.error, ...errorLogs.map(log => `${log.action} ${log.detail}`)];

  let code: string | null = null;
  let pool = source.error;
  for (const text of pools) {
    const found = knownCodeIn(text);
    if (found) { code = found; pool = text; break; }
  }
  if (!code) {
    for (const text of pools) {
      const found = text.match(CODE_LIKE)?.[0];
      if (found) { code = found; pool = text; break; }
    }
  }

  const entry = code ? ENTRIES[code] : undefined;
  const text = [source.error, pool].join("\n");
  const batch = pairBatch(code, selectedBatchKey, text);
  const special = code === "CONVERSION_FAILED" ? conversionCauses(pools) : null;
  return {
    code, known: !!entry,
    title: special?.title ?? entry?.title ?? GENERIC.title,
    reason: special?.reason ?? entry?.reason ?? GENERIC.reason,
    todo: special?.todo ?? entry?.todo ?? GENERIC.todo,
    batch,
    causes: code === "CONVERSION_FAILED" ? parseCauses(pools) : null,
  };
}

/** 변환기(crBuild.ts)가 대상 응시자 0명으로 멈출 때 쓰는 문구. 문구가 바뀌면 CONVERSION_FAILED 일반 안내로 넘어간다 */
export const NO_PARTICIPANTS_MARK = "변환할 응시자가 없습니다";

// J92: 변환기가 제외한 완료자를 까닭별로 따로 센다. 순서는 변환기 문구 순서. results는 0이 아닐 때만 문구에 있다.
// J91 뒤로 신청차수가 다른 완료자는 결과 파일의 차수로 처리하므로 까닭에 없다
const EXCLUSIONS = [
  { key: "absent", pattern: /^[^\n]*?인사 파일에 없는 완료자 (\d+)명/, label: "인사 파일에 없는 완료자", tip: "올린 인사 파일이 최신인지, 그 응시자들이 인사 파일에 들어 있는지" },
  { key: "unreadable", pattern: /^[^\n]*?신청 분야를 읽을 수 없는 완료자 (\d+)명/, label: "신청 분야를 읽을 수 없는 완료자", tip: "인사 파일의 신청 분야가 표준 분야 이름으로 적혀 있는지" },
  { key: "barred", pattern: /^[^\n]*?신청여부가 O가 아닌 완료자 (\d+)명/, label: "신청여부가 O가 아닌 완료자", tip: "인사 파일의 신청여부(O·X)가 맞는지" },
] as const;
const NO_RESULT = /^[^\n]*?최종 점수\(results\) 파일에 없는 완료자 (\d+)명/;
const NO_PARTICIPANTS_TAIL = " 이 분야에 응시자가 없는 것이 맞다면 이 분야는 넘어가도 됩니다.";
const LEGACY_NOTE = " 지금은 응시를 마친 사람을 인사 파일의 신청차수와 관계없이 결과 파일의 차수로 처리하므로, 다시 처리하면 남은 제외 인원이 까닭별로 나옵니다.";

// 서버 기록은 저장 길이에서 잘릴 수 있다. 숫자 뒤에 끝 표시(쉼표·괄호·「명」)까지 있는 것만 믿는다. 이름 등은 꺼내지 않는다
function noParticipants(text: string): (Entry & { complete: boolean }) | null {
  // RunError와 서버 기록이 서로 다른 길이에서 잘릴 수 있어 표시가 나온 곳마다 찾아 처음 확인되는 값을 쓴다
  const tails = text.split(NO_PARTICIPANTS_MARK).slice(1);
  if (!tails.length) return null;
  const find = (pattern: RegExp) => tails.map(tail => pattern.exec(tail)?.[1]).find(value => value !== undefined);
  const statuses = find(/^[^\n]*?Monito 상태별 인원 \{([^{}\n]*)\}/);
  const completed = statuses === undefined ? null : Number(/'완료':\s*(\d+)(?=\s*(?:,|$))/.exec(statuses)?.[1] ?? 0);
  // 지금 문구: 「인사 정보가 맞지 않아 제외한 완료자 N명 - 까닭별 인원」
  const total = find(/^[^\n]*?제외한 완료자 (\d+)명 - /);
  // 예전(J91·J92 전, 14364eb까지) 문구는 신청차수·인사 파일에 없음·신청 분야·신청여부로 뺀 인원을 「신청차수가 달라 제외한 완료자」 하나로 합쳐 셌다
  const legacy = total === undefined ? find(/^[^\n]*?신청차수가 달라 제외한 완료자 (\d+)명/) : undefined;
  const parts = EXCLUSIONS.map(item => ({ ...item, count: total === undefined ? undefined : find(item.pattern) }));
  const noResult = find(NO_RESULT);
  const known = parts.filter(part => part.count !== undefined);
  let excluded: string | null = null;
  if (total !== undefined) {
    const listed = [...known.map(part => `${part.label} ${Number(part.count)}명`), ...(noResult === undefined ? [] : [`최종 점수(results) 파일에 없는 완료자 ${Number(noResult)}명`])];
    excluded = `제외한 완료자 ${Number(total)}명${listed.length ? ` (${listed.join(" / ")})` : ""}`;
  } else if (legacy !== undefined) {
    excluded = `제외한 완료자 ${Number(legacy)}명 (예전 기록이라 까닭별 인원이 나뉘어 있지 않습니다)`;
  }
  const counts = [completed === null ? null : `Monito 결과의 응시 완료 ${completed}명`, excluded].filter(Boolean);
  const tips: string[] = known.filter(part => Number(part.count) > 0).map(part => part.tip);
  if (noResult !== undefined && Number(noResult) > 0) tips.push("Monito 최종 점수(results) 파일에 그 응시자들이 들어 있는지");
  if (!tips.length) {
    tips.push("선택한 회차·분야와 올린 Monito 결과 파일이 맞는지");
    // 제외 인원을 모르면(잘린 기록 · 예전 기록) 인사 파일 쪽도 함께 본다. 제외가 0명이면 인사 파일 문제는 아니다
    if (total === undefined || Number(total) > 0) tips.push("올린 인사 파일이 최신인지, 응시 완료자들이 인사 파일에 들어 있는지");
  }
  return {
    title: "이 분야는 처리할 응시자가 없습니다",
    reason: "처리 대상 응시자가 0명이라 변환을 멈췄습니다. 앱 고장이 아니라 올린 자료의 문제입니다. " +
      (counts.length ? `확인된 인원: ${counts.join(", ")}.` : "자세한 인원은 아래 「오류 상세」에서 볼 수 있습니다."),
    todo: `${tips.join(", ")} 확인하세요.${total === undefined ? LEGACY_NOTE : ""}${NO_PARTICIPANTS_TAIL}`,
    complete: total !== undefined ? known.length === EXCLUSIONS.length : legacy !== undefined,
  };
}

// ── 변환 실패(CONVERSION_FAILED)의 [실패] 줄을 분야별 쉬운 말로 ──
// 변환기 문구가 바뀌어 유형을 못 알아보면 그 줄의 원문 요약(메일 주소·이름은 가림)을 그대로 보여 준다. 일반 안내만 뜨지 않게 한다.

const FAIL_TAG = "[실패]";
const LOG_TAG = /\[(?:실패|원인|가정|안내|경고|완료|요약)\]/g;
const ELLIPSIS = /(?:…|\.\.\.)$/;
/** 기록 끝에 걸린 줄이 이 글자로 끝나면 문장이 끝난 것으로 본다. 아니면 저장 길이에서 잘린 것으로 본다 */
const FINISHED = /[.。)\]」'"다요]$/;
const AGGREGATE = /^변환하지 못한 차수 \d+개/;
const FIELD_LABELS = [...ALL_SITTINGS.keys()].sort((a, b) => b.length - a.length);
const SHOWN_TITLES = 5;
const RAW_LIMIT = 200;
const CUT_NOTE = " (기록이 잘려 일부만 보입니다.)";
const CONVERSION_TITLE = "원본을 처리용 자료로 바꾸지 못했습니다";
const EMAIL_LIKE = /[^\s@'"「」()[\]{}<>,;:]+@[^\s@'"「」()[\]{}<>,;:]+/g;
const NAMED = /((?:이름|성명|응시자명)\s*[:：=]?\s*)「?[가-힣A-Za-z]{2,20}」?/g;

interface FailLine { body: string; partial: boolean }
interface Cause extends Entry { kind: string; field: string | null; partial: boolean }

function addLine(found: FailLine[], line: FailLine): void {
  for (let i = 0; i < found.length; i++) {
    const old = found[i];
    if (old.body === line.body) { old.partial &&= line.partial; return; }
    if (line.partial && old.body.startsWith(line.body)) return;
    if (old.partial && line.body.startsWith(old.body)) { found[i] = line; return; }
  }
  found.push(line);
}

/** RunError와 검증 로그 Detail에서 [실패] 줄을 모두 꺼낸다. 같은 줄이 여러 곳에서 다른 길이로 잘렸으면 긴 쪽을 쓴다 */
export function conversionFailureLines(texts: readonly string[]): FailLine[] {
  const found: FailLine[] = [];
  for (const text of texts) {
    let at = text.indexOf(FAIL_TAG);
    while (at >= 0) {
      LOG_TAG.lastIndex = at + FAIL_TAG.length;
      const next = LOG_TAG.exec(text);
      let body = text.slice(at + FAIL_TAG.length, next ? next.index : text.length).replace(/\s+/g, " ").trim();
      let partial = false;
      if (ELLIPSIS.test(body)) { partial = true; body = body.replace(ELLIPSIS, "").trimEnd(); }
      else if (!next && !FINISHED.test(body)) partial = true;
      if (body) addLine(found, { body, partial });
      at = next ? text.indexOf(FAIL_TAG, next.index) : -1;
    }
  }
  return found;
}

function splitField(body: string): { field: string | null; rest: string } {
  for (const label of FIELD_LABELS) if (body.startsWith(`${label}:`)) return { field: label, rest: body.slice(label.length + 1).trim() };
  return { field: null, rest: body };
}

const masked = (text: string): string => text.replace(EMAIL_LIKE, "(메일 주소)").replace(NAMED, "$1(가림)");
const clip = (text: string, limit: number): string => {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit - 1).join("").trimEnd() + "…";
};

function causeOf({ body, partial }: FailLine): Cause {
  const { field, rest } = splitField(body);
  if (rest.includes("맞는 Set이 없습니다")) {
    const sets = /\((\d+)개 Set을 비교\)/.exec(rest)?.[1];
    return {
      kind: "set-none", field, partial: false,
      title: "문항 Word의 문항 제목이 Monito 결과와 맞지 않습니다",
      reason: `문항 Word의 문항 제목이 Monito 결과와 맞지 않습니다${sets ? ` (올린 문항 Word ${Number(sets)}개 Set을 모두 비교)` : ""}.`,
      todo: "이 회차·분야에 맞는 문항 Word를 올렸는지 확인하세요. Word의 문항 제목이 Monito 결과 파일의 「[점수] - 문항 제목」 열과 같아야 합니다.",
    };
  }
  if (rest.includes("맞는 Set이 여러 개입니다")) {
    return {
      kind: "set-many", field, partial: false,
      title: "어느 문항 Word(Set)인지 가릴 수 없습니다",
      reason: "문항 제목이 Monito 결과와 맞는 문항 Word Set이 둘 이상입니다.",
      todo: "이 회차에 쓴 Set의 문항 Word만 남기고 다시 올리세요.",
    };
  }
  const unmapped = /매핑 안 된 문항 (\d+)건:\s*(.*)$/.exec(rest);
  if (unmapped) {
    const count = Number(unmapped[1]);
    const titles = [...unmapped[2].matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map(match => (match[1] ?? match[2]).replace(/\\(.)/g, "$1"));
    const shown = titles.slice(0, SHOWN_TITLES).map(title => `「${title}」`).join(", ");
    const more = count - Math.min(titles.length, SHOWN_TITLES);
    return {
      kind: "unmapped", field, partial: partial && titles.length < count,
      title: "문항표에 없는 문항이 있습니다",
      reason: `Monito 결과에 있는 문항 ${count}개가 문항표에 없습니다${shown ? `: ${shown}` : ""}${more > 0 ? ` 외 ${more}개` : ""}.`,
      todo: "문항표(매핑표)와 문항 Word에 해당 문항을 추가한 뒤 다시 처리하세요.",
    };
  }
  if (rest.includes(NO_PARTICIPANTS_MARK)) {
    const { complete, ...entry } = noParticipants(rest) as Entry & { complete: boolean };
    return { ...entry, kind: "no-participants", field, partial: partial && !complete };
  }
  const labelled = [ENCRYPTED_OFFICE_MESSAGE, OLE_OFFICE_MESSAGE].some(message => rest.includes(message.slice(0, 20)));
  if (labelled || (/(엑셀|Word) 파일을 열 수 없습니다/.test(rest) && /DRM|암호/.test(rest))) {
    const file = /^(.+?\.(?:xlsx|docx|xls|doc)):/i.exec(rest)?.[1];
    return {
      kind: "locked", field, partial: false,
      title: "원본 파일을 열 수 없습니다 (암호·문서보안 확인)",
      reason: `${file ? `「${file}」 ` : ""}파일을 열 수 없습니다. ` +
        (labelled ? "보안(민감도) 레이블로 암호화됐거나 예전 Office 형식(.xls·.doc)일 수 있습니다." : "암호·문서보안(DRM)이 걸려 있거나 손상됐을 수 있습니다."),
      todo: "그 파일의 암호·문서보안(DRM)·보안 레이블을 풀고 .xlsx(Word는 .docx)로 다시 저장해 올리세요.",
    };
  }
  const text = clip(masked(rest), RAW_LIMIT);
  return {
    kind: "raw", field, partial: partial || text.endsWith("…"),
    title: CONVERSION_TITLE,
    reason: `변환기 기록: ${text}${/[.。…]$/.test(text) ? "" : "."}`,
    todo: "적힌 파일과 값을 확인해 원본을 고친 뒤 다시 처리하세요. 원인을 모르겠으면 아래 「오류 상세」를 앱 관리자에게 전달하세요.",
  };
}

/** CONVERSION_FAILED의 화면 안내. [실패] 줄이 있으면 분야별 원인을, 없으면 응시자 0명 표시만 찾는다(없으면 null = 일반 안내) */
function conversionCauses(pools: readonly string[]): Entry | null {
  const lines = conversionFailureLines(pools);
  const specific = lines.filter(line => !AGGREGATE.test(splitField(line.body).rest));
  const causes = (specific.length ? specific : lines).map(causeOf);
  if (!causes.length) return noParticipants(pools.join("\n"));
  const sentence = (cause: Cause) => `${cause.field ? `${cause.field}: ` : ""}${cause.reason}${cause.partial ? CUT_NOTE : ""}`;
  if (causes.length === 1) return { title: causes[0].title, reason: sentence(causes[0]), todo: causes[0].todo };
  const kinds = new Set(causes.map(cause => cause.kind));
  return {
    title: kinds.size === 1 && !kinds.has("raw") ? causes[0].title : `${CONVERSION_TITLE} (원인 ${causes.length}건)`,
    reason: causes.map(cause => `· ${sentence(cause)}`).join("\n"),
    todo: [...new Set(causes.map(cause => cause.todo))].join(" "),
  };
}