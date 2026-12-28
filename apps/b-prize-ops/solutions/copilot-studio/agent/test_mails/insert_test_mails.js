// 테스트 메일 4건을 IntakeMails 에 넣는다 (Cowork 연결 전 에이전트 테스트용)
// 사용법: SharePoint 사이트에서 F12 → Console → 붙여넣기. 넣을 때마다 T1 트리거가 메일 수만큼 실행된다.
// 시나리오: ①표준양식 1건 ②한 메일에 경품 2건(주차별) ③①과 같은 이벤트의 수량 변경 메일(병합·충돌) ④경품과 무관한 메일
(async () => {
  const MAILS = [
    {
      Title: "[영화 군체] 현장 경품 이벤트 진행 요청의 건",
      Sender: "user31@partner.example", Body:
`안녕하세요, ABC픽처스 마케팅팀 김혜진입니다.
<군체> 개봉 기념 현장 경품 이벤트 진행 요청드립니다.

영화명: 군체
경품내용: 오리지널 티켓 (OT)
진행기간: 10/15(수) ~ 10/21(화)
수량: 3,000매
배송사: 한진택배
연락처: 김혜진 010-1234-5678
회수/폐기: 폐기

감사합니다.
ABC픽처스 드림` },
    {
      Title: "와일드 씽 주차별 특전 안내",
      Sender: "user33@partner.example", Body:
`Fabrikam 담당자님 안녕하세요. 와일드필름 이수민입니다.
와일드 씽 주차별 특전 아래와 같이 진행 부탁드립니다.

| 주차 | 특전 | 기간 | 수량 |
| 1주차 | A3 포스터 | 10/22~10/28 | 2,000 |
| 2주차 | 아트카드 세트 | 10/29~11/4 | 1,500 |

배송은 Contoso대한통운으로 10/20 입고 예정이며 담당은 이수민(010-2222-3333)입니다.
잔여분은 회수 부탁드립니다.` },
    {
      Title: "RE: [영화 군체] 현장 경품 이벤트 진행 요청의 건 - 수량 변경",
      Sender: "user31@partner.example", Body:
`안녕하세요, 김혜진입니다.
앞서 요청드린 군체 오리지널 티켓 수량이 내부 사정으로 2,500매로 변경되었습니다.
기간(10/15~10/21) 및 나머지 조건은 동일합니다.
번거롭게 해드려 죄송합니다.` },
    {
      Title: "10월 배급사 정기 미팅 일정 공유",
      Sender: "user32@partner.example", Body:
`안녕하세요. 10월 정기 미팅은 10/8(수) 오후 3시 용산 사옥에서 진행합니다.
안건: 4분기 개봉 라인업 공유. 참석 여부 회신 부탁드립니다.` },
  ];
  const m = location.pathname.match(/^\/(?:sites|teams)\/[^/]+/);
  const guess = location.origin + (m ? m[0] : "");
  const H = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
  const ci = await (await fetch(`${guess}/_api/contextinfo`, { method: "POST", headers: H })).json();
  const site = ci.WebFullUrl, digest = ci.FormDigestValue;
  const stamp = Date.now();
  for (const [i, x] of MAILS.entries()) {
    const r = await fetch(`${site}/_api/web/lists/getbytitle('IntakeMails')/items`, {
      method: "POST", headers: { ...H, "X-RequestDigest": digest },
      body: JSON.stringify({ ...x, MessageId: `TEST-${stamp}-${i + 1}`, ReceivedAt: new Date().toISOString(),
        Mailbox: "TEST", ProcessStatus: "신규" }),
    });
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    console.log("추가:", x.Title);
  }
  console.log("%c✅ 테스트 메일 4건 적재", "color:green;font-weight:bold");
})().catch((e) => console.error("❌", e));
