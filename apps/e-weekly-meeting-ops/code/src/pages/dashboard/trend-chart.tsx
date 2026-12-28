import {
  Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { WEEKLY_TREND } from "@/lib/mock";
import { cn } from "@/lib/utils";

const CUR_WEEK = WEEKLY_TREND[WEEKLY_TREND.length - 1].week;
const weekLabel = (w: string) => (w === CUR_WEEK ? "이번 주" : w.replace("-", "."));

const TREND_SERIES = [
  { key: "created", label: "생성", color: "var(--chart-d)", kind: "bar" as const },
  { key: "done", label: "완료", color: "var(--chart-b)", kind: "bar" as const },
  { key: "onTime", label: "기한 준수율", color: "var(--chart-a)", kind: "line" as const },
];

export function TrendLegend() {
  return (
    <div className="mr-1 hidden items-center gap-3 text-caption text-fg-muted sm:flex">
      {TREND_SERIES.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span
            className={cn(s.kind === "bar" ? "size-2 rounded-[2px]" : "h-0.5 w-3 rounded-full")}
            style={{ background: s.color }}
          />
          {s.label}
        </span>
      ))}
    </div>
  );
}

interface TipItem { dataKey?: string | number; value?: number | string; color?: string }
function ChartTip({ active, payload, label }: { active?: boolean; payload?: readonly TipItem[]; label?: string | number }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-36 rounded-ctl border border-line bg-surface px-3 py-2 text-caption shadow-overlay">
      <div className="mb-1.5 font-semibold text-fg">{weekLabel(String(label))} 주간</div>
      <div className="flex flex-col gap-1">
        {TREND_SERIES.map((s) => {
          const p = payload.find((x) => x.dataKey === s.key);
          if (!p) return null;
          return (
            <div key={s.key} className="flex items-center gap-2">
              <span className={cn(s.kind === "bar" ? "size-2 rounded-[2px]" : "h-0.5 w-2.5 rounded-full")} style={{ background: s.color }} />
              <span className="text-fg-muted">{s.label}</span>
              <span className="tabular ml-auto pl-4 font-semibold text-fg">
                {p.value}{s.key === "onTime" ? "%" : "건"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const tick = { fontSize: 12, fill: "var(--fg-muted)" };

export function WeeklyTrendChart() {
  return (
    <ResponsiveContainer width="100%" height={248}>
      <ComposedChart data={WEEKLY_TREND} margin={{ top: 8, right: 0, bottom: 0, left: -12 }} barGap={3} barCategoryGap="28%">
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--chart-grid)" />
        <XAxis dataKey="week" tickFormatter={weekLabel} axisLine={false} tickLine={false} tick={tick} dy={6} />
        <YAxis yAxisId="n" axisLine={false} tickLine={false} tick={tick} allowDecimals={false} width={40} />
        <YAxis
          yAxisId="pct" orientation="right" domain={[60, 100]} ticks={[60, 70, 80, 90, 100]}
          axisLine={false} tickLine={false} tick={tick} tickFormatter={(v: number) => `${v}%`} width={44}
        />
        <Tooltip content={<ChartTip />} cursor={{ fill: "var(--hover)" }} />
        <Bar yAxisId="n" dataKey="created" name="생성" fill="var(--chart-d)" fillOpacity={0.55} radius={[3, 3, 0, 0]} maxBarSize={18} />
        <Bar yAxisId="n" dataKey="done" name="완료" fill="var(--chart-b)" radius={[3, 3, 0, 0]} maxBarSize={18} />
        <Line
          yAxisId="pct" type="monotone" dataKey="onTime" name="기한 준수율" stroke="var(--chart-a)" strokeWidth={2}
          dot={{ r: 3, strokeWidth: 2, fill: "var(--surface)" }} activeDot={{ r: 4.5, strokeWidth: 0, fill: "var(--chart-a)" }}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
