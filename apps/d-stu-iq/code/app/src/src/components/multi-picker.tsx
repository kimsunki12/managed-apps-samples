import { useMemo, useState } from "react";
import { CheckIcon, ChevronsUpDownIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { t } from "@/lib/demo";

export interface PickerOption {
  value: string;
  label: string;
  /** 오른쪽에 작게 붙는 보조 정보(예: "자료 21건"). */
  hint?: string;
}

/**
 * 여러 개를 고를 수 있는 목록. 검색으로 좁혀 고른다.
 *
 * 회사가 490곳이라 <select> 로는 찾을 수가 없다. 게다가 한 번에 여러 곳을
 * 골라 함께 보고 싶다는 요구가 있어 다중 선택으로 만든다.
 */
export function MultiPicker({
  options,
  value,
  onChange,
  placeholder = t("선택하세요", "Select"),
  searchPlaceholder = t("검색", "Search"),
  emptyText = t("찾는 항목이 없습니다.", "No matching items."),
  /** "외 2곳" 처럼 뒤에 붙는 낱말. 회사면 "곳", 거래면 "건". */
  unit = "개",
  disabled,
  className,
  "data-testid": testId,
}: {
  options: PickerOption[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  unit?: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}) {
  const [open, setOpen] = useState(false);
  // 검색어를 직접 쥔다. 하나 고르고 나면 비워야 하기 때문이다.
  //
  // 안 비우면 목록이 방금 검색한 것 하나로 좁혀진 채 멈춘다. 회사가 539곳이라
  // 검색 없이는 못 찾는데, 고른 뒤에도 그 검색어가 남아 있으면 다음 회사가
  // 아예 안 보인다. 그래서 "여러 개를 못 고른다"로 보인다(8/25 재현).
  const [query, setQuery] = useState("");

  const byValue = useMemo(() => {
    const m = new Map<string, PickerOption>();
    for (const o of options) m.set(o.value, o);
    return m;
  }, [options]);

  /**
   * 검색으로 좁힌 것.
   *
   * ⚠ **cmdk 의 자동 걸러내기를 끄고 직접 거른다.** 「보이는 것 모두 고르기」가
   * 정말 보이는 것과 같아야 하기 때문이다. cmdk 기본 걸러내기는 점수를 매기는
   * 방식이라 밖에서 똑같이 흉내 낼 수 없고, 어긋나면 화면에 없는 것이 함께
   * 골라진다 — 그러면 고른 수가 맞지 않아 사람이 고장인 줄 안다.
   *
   * 낱말을 띄어 적으면 모두 들어간 것만 남긴다("contoso bio" → Contoso Bioscience).
   */
  const visible = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return options;
    return options.filter((o) => {
      const hay = `${o.label} ${o.hint ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [options, query]);

  /** 보이는 것이 이미 다 골라져 있나. 단추 글을 정하는 데 쓴다. */
  const allVisibleOn =
    visible.length > 0 && visible.every((o) => value.includes(o.value));

  function toggle(v: string) {
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
    setQuery("");
  }

  /**
   * 보이는 것을 한꺼번에 고르거나 뺀다.
   *
   * 검색어를 지우지 않는다 — 「Contoso」로 좁혀 한꺼번에 고른 뒤 결과를 눈으로
   * 확인하려는 흐름이라, 여기서 목록이 통째로 돌아가 버리면 곤란하다.
   */
  function toggleVisible() {
    const vs = visible.map((o) => o.value);
    if (allVisibleOn) {
      const drop = new Set(vs);
      onChange(value.filter((x) => !drop.has(x)));
    } else {
      onChange([...value, ...vs.filter((v) => !value.includes(v))]);
    }
  }

  const label =
    value.length === 0
      ? placeholder
      : value.length === 1
        ? (byValue.get(value[0])?.label ?? value[0])
        : `${byValue.get(value[0])?.label ?? value[0]}${t(` 외 ${value.length - 1}${unit}`, ` +${value.length - 1} more`)}`;

  return (
    <div className={cn("space-y-2", className)}>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            data-testid={testId}
            className="w-full justify-between font-normal"
          >
            <span className={cn("truncate", value.length === 0 && "text-muted-foreground")}>
              {label}
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] p-0"
          align="start"
        >
          <Command shouldFilter={false}>
            <CommandInput
              placeholder={searchPlaceholder}
              value={query}
              onValueChange={setQuery}
            />

            {/*
              모두 고르기. 목록 맨 위에 붙박이로 둔다.
              160곳을 하나씩 누르게 두면 쓸 수가 없다 — 「전체를 고르는 선택지가
              없다」는 말을 듣고 넣었다. 검색으로 좁힌 뒤 누르면 그만큼만 골라져
              「Contoso 계열만」 같은 것도 한 번에 된다.
            */}
            <div className="flex items-center justify-between gap-2 border-b px-2 py-1.5">
              <span className="text-xs text-muted-foreground">
                {query.trim()
                  ? t(`검색 결과 ${visible.length}${unit}`, `${visible.length} found`)
                  : t(`모두 ${options.length}${unit}`, `${options.length} total`)}
                {value.length > 0 &&
                  t(` · 고른 것 ${value.length}${unit}`, ` · ${value.length} selected`)}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 px-2 text-xs"
                disabled={!visible.length}
                onClick={toggleVisible}
                data-testid={testId ? `${testId}-all` : undefined}
              >
                {allVisibleOn
                  ? query.trim()
                    ? t("보이는 것 빼기", "Deselect shown")
                    : t("모두 빼기", "Deselect all")
                  : query.trim()
                    ? t(`보이는 ${visible.length}${unit} 고르기`, `Select ${visible.length} shown`)
                    : t(`모두 고르기 (${options.length}${unit})`, `Select all (${options.length})`)}
              </Button>
            </div>

            <CommandList className="max-h-72">
              <CommandEmpty>{emptyText}</CommandEmpty>
              <CommandGroup>
                {visible.map((o) => {
                  const on = value.includes(o.value);
                  return (
                    <CommandItem
                      key={o.value}
                      // value 는 검색 대상이다. label 을 넣어야 이름으로 찾을 수 있다.
                      value={o.label}
                      onSelect={() => toggle(o.value)}
                    >
                      <CheckIcon
                        className={cn("size-4 shrink-0", on ? "opacity-100" : "opacity-0")}
                      />
                      <span className="flex-1 truncate">{o.label}</span>
                      {o.hint && (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {o.hint}
                        </span>
                      )}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <Badge key={v} variant="secondary" className="gap-1 font-normal">
              <span className="max-w-52 truncate">{byValue.get(v)?.label ?? v}</span>
              <button
                type="button"
                onClick={() => toggle(v)}
                aria-label={t(
                  `${byValue.get(v)?.label ?? v} 빼기`,
                  `Remove ${byValue.get(v)?.label ?? v}`,
                )}
                className="rounded-sm hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          ))}
          {value.length > 1 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onChange([])}
            >
              {t("모두 지우기", "Clear all")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
