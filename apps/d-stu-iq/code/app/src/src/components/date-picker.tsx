/*
 * 날짜 하나 고르기.
 *
 * `<input type="date">` 는 브라우저가 그리는 것이라, 달력을 열려면 오른쪽
 * 끝의 작은 아이콘을 정확히 눌러야 한다. 칸 어디를 눌러도 안 열려서
 * 처음 쓰는 사람은 달력이 있는 줄도 모른다.
 *
 * 그래서 단추로 바꾸고 달력을 직접 띄운다. 칸 아무 데나 누르면 열린다.
 *
 * 주고받는 값은 `YYYY-MM-DD` 글자다 — 위키 문서의 날짜가 그 꼴이라
 * 그대로 견주면 되고, 시간대 때문에 하루가 밀리는 일도 없다.
 */
import { useState } from "react";
import { CalendarIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { t } from "@/lib/demo";

/** `YYYY-MM-DD` → Date. 시간대에 흔들리지 않게 각 자리를 직접 넣는다. */
function toDate(s: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Date → `YYYY-MM-DD`. `toISOString` 은 UTC 로 바꿔 하루가 밀린다. */
function toText(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const WEEK_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function DatePicker({
  value,
  onChange,
  min,
  max,
  placeholder = t("날짜를 고르세요", "Pick a date"),
  disabled,
  className,
  "data-testid": testId,
}: {
  value: string;
  onChange: (v: string) => void;
  /** `YYYY-MM-DD`. 이보다 앞선 날은 고를 수 없다. */
  min?: string;
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}) {
  const [open, setOpen] = useState(false);
  const picked = toDate(value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          data-testid={testId}
          className={cn(
            "w-full justify-start font-normal",
            !picked && "text-muted-foreground",
            className,
          )}
        >
          <CalendarIcon className="size-4" />
          {picked ? (
            <>
              {value}
              <span className="text-muted-foreground">
                ({t(WEEK[picked.getDay()], WEEK_EN[picked.getDay()])})
              </span>
            </>
          ) : (
            placeholder
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={picked}
          defaultMonth={picked}
          captionLayout="dropdown"
          autoFocus
          disabled={[
            ...(min ? [{ before: toDate(min) as Date }] : []),
            ...(max ? [{ after: toDate(max) as Date }] : []),
          ]}
          onSelect={(d) => {
            if (!d) return;
            onChange(toText(d));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
