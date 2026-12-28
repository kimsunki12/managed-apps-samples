// 핵심스킬 방사형 차트. 축 수는 스킬 수(문항 없는 스킬은 이미 빠진 상태)를 따른다. 축은 12시에서 시계 방향으로 옆 카드 순서와 같다
interface Props {
  skills: { name: string; rate: number }[];
  /** 그림 가로 폭(그림 단위). 글자 크기는 고정(RADAR_FONT)이라, 폭이 좁을수록 화면에서 글자가 상대적으로 커진다 */
  size?: number;
}

import { layoutRadar, radarLabelLines, RADAR_LINE, type RadarLayout } from "../domain/chartLayout";

// 배치 계산은 수십 ms가 걸려, 검수 화면에서 글을 고칠 때마다 다시 하지 않도록 이름 · 폭이 같으면 다시 쓴다
const layouts = new Map<string, RadarLayout>();
function cachedLayout(names: string[], size: number): RadarLayout {
  const key = `${size}\u0000${names.join("\u0000")}`;
  let hit = layouts.get(key);
  if (!hit) { hit = layoutRadar(names.map(radarLabelLines), size); layouts.set(key, hit); }
  return hit;
}

/** 그림 좌표를 소수 둘째 자리로 줄여 SVG 글자를 짧게 한다 (점수가 아니다) */
const coord = (v: number) => Math.round(v * 100) / 100;

export function SkillRadar({ skills, size = 270 }: Props) {
  const n = skills.length;
  if (n < 3) return <p className="rr-radar-empty">축이 3개 미만이라 방사형을 그리지 않습니다</p>;
  // 이름표가 다각형 · 눈금선과 겹치지 않는 가장 큰 반지름과 이름표 자리를 구한다. 전체 이름은 옆 카드에 있다
  const { width, top, height, cx, cy, r, labels } = cachedLayout(skills.map((s) => s.name), size);
  const pt = (i: number, ratio: number) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return [coord(cx + r * ratio * Math.cos(a)), coord(cy + r * ratio * Math.sin(a))] as const;
  };
  const poly = (ratio: number) => skills.map((_, i) => pt(i, ratio).join(",")).join(" ");
  const dataPts = skills.map((s, i) => pt(i, Math.max(0, Math.min(100, s.rate)) / 100));
  return (
    <svg viewBox={`0 ${top} ${width} ${height}`} className="rr-radar" role="img" aria-label="핵심스킬별 정답률">
      {[0.25, 0.5, 0.75, 1].map((k) => (
        <polygon key={k} points={poly(k)} className="rr-radar-grid" />
      ))}
      {skills.map((_, i) => {
        const [x, y] = pt(i, 1);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} className="rr-radar-axis" />;
      })}
      <polygon points={dataPts.map((p) => p.join(",")).join(" ")} className="rr-radar-data" />
      {dataPts.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={2.6} className="rr-radar-dot" />)}
      {labels.map((l, i) => (
        <text key={skills[i].name} x={coord(l.x)} y={coord(l.y)} textAnchor="middle" className="rr-radar-label">
          {l.lines.map((line, k) => <tspan key={k} x={coord(l.x)} dy={k === 0 ? 0 : RADAR_LINE}>{line}</tspan>)}
        </text>
      ))}
    </svg>
  );
}
