// 문장 안의 구(phrase) · 낱말 단위 줄바꿈 (결정기록 J101, Contoso 고객 담당자 2026-11-20 17:52 Teams).
//   · 낱말은 두 줄로 잘리지 않고, 구는 문장 안에 있어도 한 줄에 둔다. 문장은 낱말 · 구 경계에서만 줄을 바꾼다
// 분야명 · 문구는 결과지 규칙의 모양만 쓴 가상 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { sentenceUnits } from "../src/domain/reportLayout.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const units = (text: string, fields: string[] = []) => sentenceUnits(text, fields).map(([s, e]) => text.slice(s, e));

test("괄호 구는 앞에 붙은 낱말 · 뒤 문장부호와 한 덩어리다: 「주 기술분야(DS(Data Analyst))」 · 「(최대 5점).」", () => {
  const text = "역량평가에는 주 기술분야(DS(Data Analyst)) 등급이 반영되며, 주 기술분야 Target 등급을 달성 시, 타 기술분야에서 Advanced 이상을 취득한 경우 역량평가 반영 결과에 1점이 가점됩니다 (최대 5점).";
  const got = units(text, ["DS(Data Analyst)"]);
  for (const unit of ["주 기술분야(DS(Data Analyst))", "주 기술분야", "Target 등급을", "타 기술분야에서", "(최대 5점)."]) assert.ok(got.includes(unit), `${unit} ∈ ${JSON.stringify(got)}`);
  assert.ok(got.includes("달성") && got.includes("반영되며,"), "구가 아닌 낱말은 하나씩 남는다");
  assert.equal(got.join(" "), text, "단위는 빈칸 경계라 이어 붙이면 원문이다");
  assert.deepEqual(units("※ 분야별 가점 자격증 보유 시 +5점 (개수 무관, 최대 5점)").slice(-1), ["(개수 무관, 최대 5점)"]);
});

test("용어 · 분야명 · 영문 용어 묶음 · 「→ 다음 낱말」은 한 덩어리, 짝이 안 맞는 괄호는 건너뛴다", () => {
  assert.deepEqual(units("3점 (양호) +1 → 4점 (우수)"), ["3점 (양호)", "+1", "→ 4점 (우수)"]);
  assert.deepEqual(units("이번 Security(보안진단/침투테스트) 결과는", ["Security(보안진단/침투테스트)"]), ["이번", "Security(보안진단/침투테스트)", "결과는"]);
  assert.deepEqual(units("RDS Multi-AZ 구성과 Auto Scaling 정책"), ["RDS Multi-AZ", "구성과", "Auto Scaling", "정책"]);
  assert.deepEqual(units("Jr.Specialist · Specialist 기준"), ["Jr.Specialist · Specialist", "기준"]);
  assert.deepEqual(units("열린 괄호( 만 있는 글"), ["열린", "괄호(", "만", "있는", "글"]);
  assert.deepEqual(units(""), []);
});

test("자격증 이름 칸: 낱말 중간에서 끊던 overflow-wrap:anywhere를 기본에서 빼고, 화면 · PDF가 같은 맞춤 함수를 부른다", () => {
  const css = readFileSync(join(root, "src/components/resultReport.css"), "utf8");
  assert.match(css, /\.rr-cert td \{ font-weight:700; white-space:normal; vertical-align:middle; \}/);
  assert.match(css, /\.rr-cert td\.rr-cert-name-break[^{]*\{[^}]*overflow-wrap:anywhere/, "72%로 줄여도 넘칠 때만 쓰는 마지막 수단");
  const pdf = readFileSync(join(root, "src/data/renderReportPdf.tsx"), "utf8");
  assert.ok(/fitTargetBasis\(report\);[\s\S]{0,200}?fitCertNames\(report\);/.test(pdf), "PDF는 쪽 나눔 전에 자격증 이름을 맞춘다");
  assert.ok(readFileSync(join(root, "src/components/CertTable.tsx"), "utf8").includes("fitCertNames(table)"));
});
