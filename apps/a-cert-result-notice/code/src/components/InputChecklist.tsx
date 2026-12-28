// 업로드할 파일과 필수 열 안내 (01_요구사항.md 4절, 10-26 인사기본사항 양식, 기술분야명 표준화 리스트 261026)
// 화면 안내만 한다. 실제 검증은 처리 단계(process_inputs.py)가 한다
import "./inputChecklist.css";

const FILES: { no: string; name: string; unit: string; key: string; cols: string[]; notes: string[] }[] = [
  {
    no: "①", name: "Monito 결과 파일 (quiz_and_essay_results)", unit: "표준 기술분야 × 차수마다 1개", key: "email · 문항 제목",
    cols: ["email", "[점수] - <문제 제목> (문항마다)"],
    notes: ["파일명에서 기술분야·차수를 읽는다. 표준명 27개 리스트(261026)의 파일명 규칙을 따른다", "파일명 예외: 「_온라인_」이 들어간 이름, AI의 「1차수._」, Security의 「SECU(…)」"],
  },
  {
    no: "②", name: "응시자 인사기본사항", unit: "회차마다 1개 (전 분야)", key: "전자 메일 주소",
    cols: ["성명", "직급", "하위영역명", "26년 신청 분야", "26년 신청여부 (O/X = 응시 여부)", "전자 메일 주소", "자격증 가점 여부 (O면 +5점, 필수)", "가점 반영 자격증 (결과지에 보일 이름, ;로 구분, 필수)", "바이브코딩 점수 (20점 만점 환산)", "리더 해당여부 (Y/N)", "기술전문가 여부 (Y, 10-26 추가)"],
    notes: ["자격증 가점은 「자격증 가점 여부」와 「가점 반영 자격증」 두 열로만 정한다(Contoso 고객 담당자 11-18). 두 열 중 하나라도 없으면 올리지 않는다. 두 열이 서로 맞지 않는 행은 올릴 때 알린다", "26년 신청여부 X인 대상자는 변환기가 NotApplied 시트로 내보내고, 처리가 신청했지만 결과가 없는 사람과 함께 미응시자(normalized.json의 notTaken)로 앱에 넘긴다. 이 목록이 없으면 대시보드 응시율은 응시자만 대상으로 100%로 나온다"],
  },
  {
    no: "③", name: "문항–핵심스킬 매핑", unit: "기술분야 × 세트마다 시트 1개", key: "문항 제목",
    cols: ["문항 제목", "핵심스킬 (표준 핵심스킬명)"],
    notes: ["① 열 이름의 문제 제목과 정확히 맞아야 한다. 안 맞는 문항은 오류로 띄운다", "문항이 없는 스킬은 방사형 축에서 뺀다"],
  },
];

const FIXED = ["기술인증제 및 기준 정보 통합파일 (변환에 필요. 자격증 가점 판정에는 쓰지 않음, J98)", "기술분야별 핵심스킬 정의 (261026)", "기술분야명 표준화 리스트 (261026)"];

export function InputChecklist() {
  return (
    <section className="panel-card ic-wrap" aria-label="업로드할 파일">
      <h2>업로드할 파일</h2>
      <div className="ic-grid">
        {FILES.map((f) => (
          <article key={f.no} className="ic-file">
            <h3><span>{f.no}</span>{f.name}</h3>
            <dl><dt>단위</dt><dd>{f.unit}</dd><dt>연결 키</dt><dd>{f.key}</dd></dl>
            <b>필수 열</b>
            <ul className="ic-cols">{f.cols.map((c) => <li key={c}>{c}</li>)}</ul>
            <ul className="ic-notes">{f.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </article>
        ))}
      </div>
      <p className="ic-fixed"><b>회차마다 올리지 않는 기준 정보</b> {FIXED.join(" · ")}</p>
    </section>
  );
}
