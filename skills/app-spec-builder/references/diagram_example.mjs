// 앱 명세서 그림 4장(HTML)을 만드는 코드. 지금 들어 있는 내용은 A사 예시입니다.
// 사용: node diagram_example.mjs <출력 폴더>
// 다른 업무에 쓸 때: NAME과 「데이터」 표시가 붙은 부분(arch 안의 상자 글, steps, rows, cmpRows, 목표 문장)만 바꿉니다.
// CSS와 그리는 함수는 그대로 둡니다. 그림 2 칸 수와 그림 3 높이는 steps · rows 개수에 맞춰 저절로 바뀝니다.
// 결과 HTML은 브라우저로 열어 확인하고, 화면 크기는 HTML 맨 위 size 주석을 따릅니다.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2] || ".";
mkdirSync(out, { recursive: true });

const NAME = "A사"; // 데이터: 업무 이름
const C = { 실무자: "#d9822b", 앱: "#2f6fdd", AI: "#7a4cc2", "자동 흐름": "#1f8a8a", 외부: "#8a3b3b", 데이터: "#4a5568", 입력: "#5b6577" };
const tag = (o) => `<span class="tag" style="background:${C[o]}">${o}</span>`;
const legend = (arr) => `<div class="legend">${arr.map(tag).join("")}<span class="lg-x">점선: 아직 없음 · 연동 예정</span></div>`;

const CSS = `
*{box-sizing:border-box}html,body{margin:0;padding:0}
body{font-family:"Malgun Gothic","Microsoft GothicNeo",sans-serif;color:#1d2433;background:#eef0f4;word-break:keep-all}
.slide{position:relative;width:1920px;padding:34px 64px 30px}
.top{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #1f2a44;padding-bottom:10px;margin-bottom:18px}
.kick{font-size:20px;color:#5b6577;font-weight:700}
h1{margin:4px 0 0;font-size:38px;color:#1f2a44;font-weight:700}
.legend{display:flex;gap:8px;align-items:center}
.lg-x{font-size:16px;color:#5b6577;margin-left:10px;border:2px dashed #8a93a5;padding:2px 8px;background:#fff}
.tag{display:inline-block;white-space:nowrap;color:#fff;font-size:16px;padding:2px 9px;font-weight:700}
.st{display:inline-block;white-space:nowrap;font-size:15px;padding:1px 8px;border:1px solid #1f2a44;color:#1f2a44;background:#fff;font-weight:700;margin:3px 3px 0 0}
.note{font-size:18px;color:#5b6577;margin-top:14px;line-height:1.5}
.note b{color:#1f2a44}
.dash{border-style:dashed!important}
/* 1 구성도 */
.arch{display:grid;grid-template-columns:300px 50px 1fr 50px 1fr 50px 330px;align-items:stretch}
.col{background:#fff;border:1px solid #c9d0dc;display:flex;flex-direction:column}
.colh{color:#fff;font-weight:700;font-size:21px;padding:10px 14px}
.colh small{display:block;font-weight:400;font-size:15px;opacity:.9}
.colb{padding:12px;display:flex;flex-direction:column;gap:10px;flex:1}
.bx{border:2px solid #c9d0dc;padding:10px 13px;font-size:18px;line-height:1.45;background:#fff}
.bx b{display:block;font-size:19px;color:#1f2a44;margin-bottom:2px}
.bx .tag{font-size:13px;padding:1px 6px;margin-left:6px;vertical-align:2px}
.cn{display:flex;align-items:center;justify-content:center;font-size:30px;color:#1f2a44;font-weight:700}
.band{margin-top:18px;background:#fff;border:1px solid #c9d0dc;display:flex;align-items:stretch}
.bandh{width:300px;color:#fff;font-weight:700;font-size:21px;padding:12px 14px}
.bandh small{display:block;font-weight:400;font-size:15px;opacity:.9}
.chain{display:flex;align-items:center;gap:8px;padding:12px 16px;flex:1;flex-wrap:nowrap}
.chain .bx{flex:1}
.chain .ar{font-size:24px;color:#1f2a44;font-weight:700}
/* 2 흐름 띠 */
.strip{display:grid;gap:0}
.strip.s8 .chip{margin-right:22px;padding:14px 10px 12px}
.strip.s8 .chip .nm{font-size:22px}
.strip.s8 .chip .do{font-size:18px}
.strip.s8 .tag{font-size:14px;padding:2px 6px}
.strip.s10 .chip{margin-right:20px;padding:12px 8px 10px}
.strip.s10 .chip .nm{font-size:19px}
.strip.s10 .chip .do{font-size:16px}
.strip.s10 .chip .no{font-size:14px}
.strip.s10 .tag{font-size:12px;padding:1px 4px}
.strip.s10 .st{font-size:12px;padding:1px 4px}
.strip.s8 .chip:not(:last-child)::after,.strip.s10 .chip:not(:last-child)::after{right:-17px;border-left-width:13px;border-top-width:9px;border-bottom-width:9px}
.chip{position:relative;background:#fff;border:2px solid #c9d0dc;margin-right:26px;padding:16px 14px 14px;min-height:470px;display:flex;flex-direction:column;gap:8px}
.chip:last-child{margin-right:0}
.chip:not(:last-child)::after{content:"";position:absolute;right:-22px;top:46px;border-left:16px solid #1f2a44;border-top:11px solid transparent;border-bottom:11px solid transparent}
.chip.h{border:3px solid #d9822b;background:#fff7ef}
.chip .no{font-size:16px;color:#5b6577;font-weight:700}
.chip .nm{font-size:27px;font-weight:700;color:#1f2a44;line-height:1.3}
.chip .do{font-size:21px;line-height:1.5;color:#1d2433;flex:1}
.chip .sl{font-size:14px;color:#5b6577;font-weight:700;margin-top:4px}
.sum{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:22px}
.sbox{background:#fff;border:1px solid #c9d0dc;padding:18px 22px;font-size:21px;line-height:1.6}
.sbox.h{border:3px solid #d9822b;background:#fff7ef}
.sbox b.t{display:block;font-size:20px;color:#1f2a44;margin-bottom:4px}
/* 3 상세 흐름 */
.lanes{position:relative;display:grid;grid-template-columns:190px repeat(7,1fr);border-left:1px solid #c9d0dc;border-top:1px solid #c9d0dc;background:#fff}
.lanes>div{border-right:1px solid #e1e5ec;border-bottom:1px solid #e1e5ec;padding:8px 9px;min-height:96px;display:flex;align-items:center}
.lanes .lh{color:#fff;font-weight:700;font-size:19px;min-height:0;padding:8px;flex-direction:column;justify-content:center;text-align:center;line-height:1.25}
.lanes .lh small{display:block;font-weight:400;font-size:13px;opacity:.9}
.lanes .sp{flex-direction:column;align-items:flex-start;justify-content:center;background:#f6f7f9;font-weight:700;color:#1f2a44;font-size:18px;line-height:1.3}
.lanes .sp i{font-style:normal;font-size:14px;color:#5b6577;font-weight:700}
.lanes .sp.h{background:#fff1e3;border-left:6px solid #d9822b}
.lanes .rowh{background:#fffaf4}
.nd{position:relative;z-index:2;width:100%;border:2px solid;padding:6px 8px;font-size:15px;line-height:1.4;background:#fff}
.nd b{display:block;font-size:16px;color:#1f2a44}
svg.ov{position:absolute;left:0;top:0;pointer-events:none;z-index:1}
/* 4 비교 */
.goal{display:flex;align-items:center;gap:18px;background:#1f2a44;color:#fff;padding:14px 22px;font-size:24px;font-weight:700;margin-bottom:18px}
.goal span{font-size:18px;font-weight:400;color:#c9d1e0}
.cmp{display:grid;grid-template-columns:250px 1fr 60px 1fr;row-gap:14px;grid-auto-rows:minmax(0,auto)}
.cmp .h{font-size:19px;font-weight:700;color:#5b6577;padding:0 4px 2px}
.cmp .k{background:#f6f7f9;border:1px solid #c9d0dc;font-weight:700;color:#1f2a44;font-size:24px;padding:16px 18px;min-height:150px;display:flex;align-items:center}
.cmp .a{background:#fff;border:1px solid #c9d0dc;padding:18px 20px;font-size:22px;line-height:1.45;color:#3a4252}
.cmp .a em{display:block;font-style:normal;font-weight:700;color:#8a3b3b;font-size:20px;margin-top:6px}
.cmp .b{background:#fff;border:2px solid #1f2a44;padding:18px 20px;font-size:22px;line-height:1.45}
.cmp .b .tag{font-size:16px;padding:1px 6px;margin-right:4px}
.cmp .ar{display:flex;align-items:center;justify-content:center;font-size:30px;color:#1f2a44;font-weight:700}
`;

const page = (w, h, body, extra = "") =>
  `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><!--size:${w}x${h}--><style>${CSS}</style></head><body><div class="slide" style="width:${w}px;min-height:${h}px">${body}</div>${extra}</body></html>`;
const head = (n, title) =>
  `<div class="top"><div><div class="kick">${NAME} 앱 명세서 · 그림 ${n}</div><h1>${title}</h1></div>${legend(["실무자", "앱", "AI", "자동 흐름", "외부"])}</div>`;

// ---------- 1. 시스템 구성도 (데이터: col · bx 안의 글) ----------
const bx = (t, body, who, cls = "") =>
  `<div class="bx ${cls}" style="border-color:${C[who] || "#c9d0dc"}"><b>${t}${who ? tag(who) : ""}</b>${body}</div>`;
const col = (h, sub, color, boxes) =>
  `<div class="col"><div class="colh" style="background:${color}">${h}<small>${sub}</small></div><div class="colb">${boxes.join("")}</div></div>`;

const arch = `${head(1, "시스템 구성도")}
<div class="arch">
${col("① 입력", "실무자가 올리는 원본", C.입력, [
  bx("원본 파일", "분야별 시험 결과 · 해설지 문항 · 문항-핵심스킬 연결표 · 인사 기본사항 (.xlsx · .docx, 5MB 미만)", "실무자"),
  bx("올리는 곳", "앱 「데이터 · 처리 현황」 화면. 같은 이름 파일은 거부", "실무자"),
])}
<div class="cn">→</div>
${col("② 처리", "계산 · 양식은 앱, AI는 새로 쓰는 글만", "#2f3b55", [
  bx("앱 안의 처리", "파일 변환 · 채점 · 결과 파일 저장 · 다시 읽어 확인. 60초마다 폴더 정리. 끊겨도 이어서 처리", "앱"),
  bx("진단 문장 에이전트", "점수를 보고 진단 문장만 작성. 이름 · 이메일은 받지 않음. 아직 만들지 않음", "AI", "dash"),
  bx("AI 질문 에이전트", "결과 대시보드 질문에 집계 숫자로 답", "AI"),
])}
<div class="cn">⇄</div>
${col("③ 데이터", "SharePoint · 모든 상태를 여기에 기록", C.데이터, [
  bx("파일 보관함", "원본 · 결과 조각 파일 · 결과지 PDF", ""),
  bx("처리용 목록 4개", "실행 기록 · 회차 · 진단 · 검증 이력", ""),
  bx("안내 목록 3개", "결과 안내 · 대상자 · 해설지 링크", ""),
  bx("AI 질문 대기열", "대시보드 질문과 답", ""),
])}
<div class="cn">⇄</div>
${col("④ 실무자 화면", "앱 메뉴 6개", C.앱, [
  bx("운영 담당자 · 검수자", "데이터 · 처리 현황 / 성적표 · 검수 / 메일 미리보기 / 결과 대시보드 / 운영 현황 / 규칙 관리", "실무자"),
  bx("규칙 관리", "점수 · 등급 기준을 화면에서 보고 관리", "앱"),
])}
</div>
<div class="band">
  <div class="bandh" style="background:${C["자동 흐름"]}">⑤ 메일 발송 · 승인<small>결과 안내 목록의 상태를 보고 움직임</small></div>
  <div class="chain">
    ${bx("검증 흐름", "이메일 · 중복 · 빈 칸 점검", "자동 흐름")}<span class="ar">→</span>
    ${bx("테스트 · 승인 흐름", "샘플 3통 발송, 승인 요청", "자동 흐름")}<span class="ar">→</span>
    ${bx("승인 앱", "승인자가 승인 (최대 1일)", "실무자")}<span class="ar">→</span>
    ${bx("본 발송 흐름", "승인 뒤 10분 안 시작, 동시 4통", "자동 흐름")}<span class="ar">→</span>
    ${bx("응시자 메일함", "지금은 테스트 사서함만", "외부")}
  </div>
</div>
<div class="band" style="margin-top:12px">
  <div class="bandh" style="background:${C.외부}">⑥ 외부<small>앱 밖에서 받아 쓰는 것</small></div>
  <div class="chain">
    ${bx("시험 시스템 정오답 링크", "지금은 모의 값. 연동 예정", "외부", "dash")}
    ${bx("해설지 링크", "분야 · 차수별 PDF 공유 주소", "외부")}
    ${bx("예약 점검", "예약 발송을 5분마다 확인", "자동 흐름")}
  </div>
</div>
<div class="note"><b>연결 방식</b> · 구성 요소끼리 직접 부르지 않고 SharePoint 상태를 읽고 움직임. 직접 부르는 길은 3개뿐: 앱 → 진단 문장 에이전트, 승인 · 예약 흐름 → 본 발송, 앱 → AI 질문 에이전트</div>`;

// ---------- 2. 업무 흐름 띠 (데이터: steps, 아래 sum 상자 글. h:1 = 실무자 STEP, 주황) ----------
const steps = [
  { nm: "원본 올리기", who: ["실무자"], h: 1, do: "시험 결과 · 인사 자료 파일을 앱에 올림. 확인표 확정 뒤 처리 시작", st: ["대기"] },
  { nm: "점수 · 진단 문장 만들기", who: ["앱", "AI"], do: "변환 · 채점 · 결과 파일 저장. 진단 문장 작성과 점검", st: ["처리 중", "검수 대기"] },
  { nm: "검수 · 확정", who: ["실무자"], h: 1, do: "성적표와 진단 문장 확인. 점수는 고칠 수 없음", st: ["완료", "회차 확정"] },
  { nm: "결과지 PDF", who: ["실무자", "앱"], h: 1, do: "사람마다 결과지 PDF. 본인만 읽기", st: [] },
  { nm: "안내 목록 · 검증", who: ["실무자", "자동 흐름"], h: 1, do: "발송 목록 작성. 이메일 · 중복 · 빈 칸 자동 점검", st: ["작성중", "검증완료"] },
  { nm: "테스트 · 승인", who: ["자동 흐름", "실무자"], h: 1, do: "테스트 메일 3통 확인 뒤 승인자가 승인", st: ["승인요청", "예약됨(선택)"] },
  { nm: "발송", who: ["자동 흐름"], do: "응시자에게 결과 메일. 실패 10건이면 멈춤", st: ["발송중", "발송종료"] },
];
// STEP 수만큼 칸을 나눔. 8개부터 글자를 줄이고, 10개부터 더 줄임. 12개가 넘으면 STEP을 묶음
const stripCls = steps.length >= 10 ? "s10" : steps.length >= 8 ? "s8" : "";
const strip = `${head(2, "업무 흐름")}
<div class="strip ${stripCls}" style="grid-template-columns:repeat(${steps.length},1fr)">${steps
  .map(
    (s, i) => `<div class="chip ${s.h ? "h" : ""}"><div class="no">STEP ${i + 1}</div><div class="nm">${s.nm}</div><div>${s.who.map(tag).join(" ")}</div><div class="do">${s.do}</div>${
      s.st.length ? `<div class="sl">결과 상태</div><div>${s.st.map((x) => `<span class="st">${x}</span>`).join("")}</div>` : ""
    }</div>`
  )
  .join("")}</div>
<div class="sum">
  <div class="sbox h"><b class="t">실무자가 하는 일 (주황)</b>원본 올리기 · 검수와 확정 · 결과지 PDF 만들기 · 안내 목록 작성 · 테스트 메일 확인과 승인</div>
  <div class="sbox"><b class="t">맡기는 일</b>${tag("앱")} 변환 · 채점 · 파일 저장 · 다시 읽어 확인 &nbsp; ${tag("AI")} 진단 문장만 &nbsp; ${tag("자동 흐름")} 점검 · 발송</div>
</div>
<div class="note"><b>읽는 방향</b> · 왼쪽 → 오른쪽. 칸 아래 결과 상태가 바뀌면 다음 STEP 시작</div>`;

// ---------- 3. 단계별 상세 흐름 (데이터: rows. a = 화살표 [출발 열, 도착 열], 다른 행은 "r행번호.열") ----------
const L = [
  ["in", "입력", "원본 파일", C.입력],
  ["ui", "실무자 화면", "앱", C.앱],
  ["data", "데이터", "SharePoint", C.데이터],
  ["app", "앱 안의 처리", "변환 · 채점 · 저장", "#2f3b55"],
  ["flow", "자동 흐름", "메일 · 승인", C["자동 흐름"]],
  ["ag", "에이전트", "AI", C.AI],
  ["ext", "외부", "메일함 · 링크", C.외부],
];
const laneColor = Object.fromEntries(L.map((l) => [l[0], l[3]]));
const n = (t, b, st, dash) => ({ t, b, st, dash });
const rows = [
  { no: "STEP 1-1", s: "원본 올리기", who: "실무자", h: 1, c: { in: n("원본 파일", ".xlsx · .docx, 5MB 미만"), ui: n("데이터 · 처리 현황", "파일 올림. 같은 이름 거부"), data: n("파일 보관함", "원본 저장"), app: n("폴더 정리", "60초마다") }, a: [["in", "ui"], ["ui", "data"], ["app", "data"]] },
  { no: "STEP 1-2", s: "처리 시작", who: "실무자", h: 1, c: { ui: n("확인표 확정", "처리 시작 누름"), data: n("실행 기록", "규칙 파일 고정", ["대기"]) }, a: [["ui", "data"]] },
  { no: "STEP 2-1", s: "변환 · 채점", who: "앱", c: { data: n("실행 기록", "", ["처리 중"]), app: n("잠금 · 변환 · 채점", "10명 단위로 나눠 처리") }, a: [["r1.data", "app"], ["app", "data"]] },
  { no: "STEP 2-2", s: "진단 문장", who: "AI", c: { data: n("진단 목록", "문장과 점검 결과"), app: n("문장 요청 · 점검", "이름 · 이메일 빼고 보냄. 최대 3번 시도"), ag: n("진단 문장 에이전트", "점수 보고 문장만 작성. 아직 만들지 않음", null, 1) }, a: [["app", "ag"], ["app", "data"]] },
  { no: "STEP 2-3", s: "결과 저장", who: "앱", c: { data: n("파일 보관함 · 색인", "100명 넘으면 보류", ["검수 대기"]), app: n("결과 파일 저장", "다시 읽어 지문 비교") }, a: [["app", "data"]] },
  { no: "STEP 3", s: "검수 · 확정", who: "실무자", h: 1, c: { ui: n("성적표 · 검수", "진단 문장 확인. 점수는 못 고침"), data: n("실행 · 회차", "", ["완료", "확정"]) }, a: [["r4.data", "ui"], ["ui", "data"]] },
  { no: "STEP 4", s: "결과지 PDF", who: "실무자", h: 1, c: { ui: n("결과지 PDF 만들기", "사람마다 1장"), data: n("결과지 PDF", "본인만 읽기") }, a: [["ui", "data"]] },
  { no: "STEP 5", s: "안내 목록 · 검증", who: "실무자", h: 1, c: { ui: n("메일 미리보기", "안내 목록 작성"), data: n("결과 안내 목록", "", ["작성중", "검증완료"]), flow: n("검증 흐름", "1분 안 시작. 이메일 · 중복 · 빈 칸 점검"), ext: n("정오답 링크", "지금은 모의 값. 연동 예정", null, 1) }, a: [["ui", "data"], ["data", "flow"], ["ext", "flow"]] },
  { no: "STEP 6", s: "테스트 · 승인", who: "실무자", h: 1, c: { data: n("결과 안내 목록", "", ["승인요청"]), flow: n("테스트 · 승인 흐름", "샘플 3통. 예약하면 5분마다 점검"), ext: n("승인 앱", "승인자 승인. 최대 1일") }, a: [["r7.data", "flow"], ["flow", "ext"]] },
  { no: "STEP 7", s: "본 발송", who: "자동 흐름", c: { data: n("결과 안내 목록", "", ["발송중", "발송종료"]), flow: n("본 발송 흐름", "승인 뒤 10분 안. 동시 4통. 실패 10건이면 멈춤"), ext: n("응시자 메일함", "지금은 테스트 사서함만") }, a: [["r8.ext", "flow"], ["flow", "ext"], ["flow", "data"]] },
  { no: "발송 뒤", s: "결과 보기", who: "실무자", h: 1, c: { ui: n("결과 대시보드", "차트 · AI에게 질문"), data: n("AI 질문 대기열", "질문과 답"), ag: n("AI 질문 에이전트", "집계 숫자만. 5명 미만 칸은 「기타」") }, a: [["ui", "data"], ["data", "ag"]] },
];
let cells = `<div class="lh" style="background:#1f2a44">단계</div>` + L.map((l) => `<div class="lh" style="background:${l[3]}">${l[1]}<small>${l[2]}</small></div>`).join("");
const arrows = [];
rows.forEach((r, i) => {
  cells += `<div class="sp ${r.h ? "h" : ""}"><i>${r.no}</i>${r.s}<span style="margin-top:4px">${tag(r.who)}</span></div>`;
  for (const [k] of L) {
    const v = r.c[k];
    cells += `<div class="${r.h ? "rowh" : ""}">${
      v ? `<div class="nd ${v.dash ? "dash" : ""}" id="r${i}.${k}" style="border-color:${laneColor[k]}"><b>${v.t}</b>${v.b}${v.st ? `<div>${v.st.map((x) => `<span class="st">${x}</span>`).join("")}</div>` : ""}</div>` : ""
    }</div>`;
  }
  for (const [f, t] of r.a) arrows.push([f.includes(".") ? f : `r${i}.${f}`, t.includes(".") ? t : `r${i}.${t}`]);
});
const detailH = 250 + rows.length * 100; // 행 하나에 약 100px. 글이 길어 잘리면 늘림
const detail = `${head(3, "단계별 상세 흐름")}
<div class="lanes" id="lanes">${cells}<svg class="ov" id="ov"></svg></div>
<div class="note"><b>읽는 방법</b> · 행은 STEP(번호는 그림 2와 같음), 열은 맡는 곳. 주황 행은 실무자가 하는 STEP. 네모 안 배지는 그 STEP이 끝난 뒤 상태</div>`;
const arrowJs = `<script>
const A=${JSON.stringify(arrows)};
const box=document.getElementById("lanes"),sv=document.getElementById("ov"),R=box.getBoundingClientRect();
sv.setAttribute("width",R.width);sv.setAttribute("height",R.height);
sv.innerHTML='<defs><marker id="m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="#1f2a44"/></marker></defs>';
for(const [f,t] of A){const a=document.getElementById(f),b=document.getElementById(t);if(!a||!b){console.log("miss",f,t);continue}
const p=a.getBoundingClientRect(),q=b.getBoundingClientRect();let x1,y1,x2,y2,d;
const sameRow=Math.abs(p.top-q.top)<40;
if(sameRow){if(q.left>p.right){x1=p.right;x2=q.left}else{x1=p.left;x2=q.right}y1=p.top+p.height/2-R.top;y2=q.top+q.height/2-R.top;x1-=R.left;x2-=R.left;
const dx=(x2-x1)/2;d="M"+x1+","+y1+" C"+(x1+dx)+","+y1+" "+(x2-dx)+","+y2+" "+x2+","+y2;}
else{x1=p.left+p.width/2-R.left;y1=p.bottom-R.top;x2=q.left+q.width/2-R.left;y2=q.top-R.top;const dy=(y2-y1)/2;d="M"+x1+","+y1+" C"+x1+","+(y1+dy)+" "+x2+","+(y2-dy)+" "+x2+","+y2;}
sv.innerHTML+='<path d="'+d+'" fill="none" stroke="#1f2a44" stroke-width="2.2" marker-end="url(#m)"/>';}
</script>`;

// ---------- 4. 지금과 바뀐 뒤 (데이터: cmpRows, goal 문장) ----------
const cmpRows = [
  ["자료 모으기 · 점수 계산", "분야별 파일을 Excel로 손으로 합침. 가점 · 상한 · 반올림도 손으로 적용", "모으기 · 검토 · 계산 합계 약 40시간", [["앱"], "원본을 올리면 앱이 회차 · 분야를 알아보고 이메일로 사람별로 묶어 채점. 점수 · 등급 규칙은 규칙 관리 화면에서 관리"]],
  ["진단 문장", "사람이 직접 씀", "", [["AI", "실무자"], "에이전트가 초안 작성, 담당자는 검수만"]],
  ["개인별 메일", "Outlook으로 한 통씩 보냄. 받는 사람과 내용이 엇갈릴 위험", "합계 약 15시간", [["자동 흐름", "실무자"], "자동 점검 · 테스트 메일 3통 · 승인 뒤 한꺼번에 발송"]],
  ["분석 · 보고서", "Excel · PowerPoint로 차트를 매번 새로 만듦", "합계 약 40시간", [["앱"], "결과 대시보드(차트 21개)와 결과 표 내려받기. AI에게 집계 질문"]],
];
const cmp = `${head(4, "지금과 바뀐 뒤")}
<div class="goal">목표 · 13.7일 · 3명 → 1일 · 1명<span>바뀐 뒤 실제 걸리는 시간은 아직 재지 않음</span></div>
<div class="cmp">
<div class="h">일</div><div class="h">지금 (교육 담당 팀 3명)</div><div></div><div class="h">바뀐 뒤 (담당자 1명 + 앱 · AI · 자동 흐름)</div>
${cmpRows
  .map(
    ([k, a, t, [who, b]]) => `<div class="k">${k}</div><div class="a">${a}${t ? `<em>${t}</em>` : ""}</div><div class="ar">→</div><div class="b"><div style="margin-bottom:5px">${who.map(tag).join(" ")}</div>${b}</div>`
  )
  .join("")}
</div>
<div class="note"><b>남는 사람 일</b> · 원본 올리기, 검수와 확정, 발송 승인</div>`;

writeFileSync(join(out, "01_시스템구성도.html"), page(1920, 1080, arch));
writeFileSync(join(out, "02_업무흐름.html"), page(1920, 1080, strip));
writeFileSync(join(out, "03_단계별상세흐름.html"), page(1920, detailH, detail, arrowJs));
writeFileSync(join(out, "04_지금과_바뀐뒤.html"), page(1920, 1080, cmp));
console.log("ok", arrows.length, "arrows");
