import { useEffect, useState } from "react";
import {
  BookOpenIcon,
  MegaphoneIcon,
  HandshakeIcon,
  ClipboardListIcon,
  AlertTriangleIcon,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WikiTab } from "@/components/stuiq/wiki-tab";
import { VocTab } from "@/components/stuiq/voc-tab";
import { MsxTab } from "@/components/stuiq/msx-tab";
import { AnalyticsTab } from "@/components/stuiq/analytics-tab";
import { IncidentsTab } from "@/components/stuiq/incidents-tab";
import { AskPanel, AskButton } from "@/components/stuiq/ask-panel";
import { cn } from "@/lib/utils";
import { ConfidentialBadge } from "@/components/stuiq/shared";
import { isDemoMode, t } from "@/lib/demo";

/**
 * STU IQ · 화면에 보이는 탭 셋.
 *
 *   WIKI  회사 문서를 읽는다        wiki/companies/*.md
 *   VOC   기간별 제품 요구를 모아   여러 회사 → 본사 Escalation List
 *   ISSUE 고객사 기술 이슈를 한자리 db/incidents.json
 *   MSX   사람이 거래를 골라 반영   db/deals.json + Dataverse
 *
 * 옛 VOC(회사 하나 → 폼 한 장)는 `VOC_Forms` 로 이름을 바꿔 숨겼다.
 * 아래 SHOW_VOC_FORMS 를 true 로 두면 다시 나온다. 코드는 지우지 않았다 —
 * 폼을 다시 쓸 수 있고, 지웠다가 되살리는 것보다 이쪽이 안전하다.
 *
 * 이름이 헷갈릴 수 있어 적어 둔다. 지금 「VOC」라고 적힌 탭의 알맹이는
 * AnalyticsTab 이다. 값(value)은 `analytics` 그대로 두었다 — 바꾸면
 * 사람들이 즐겨찾기해 둔 주소가 깨진다.
 *
 * 예전의 개요·계정·거래·확인 필요·코멘트 다섯 탭은 걷어냈다.
 * 자료를 딜에 자동으로 붙이던 구조(links.json)를 폐기했기 때문이다 —
 * 정확도를 한 번도 재지 못한 채였고, 이제는 사람이 고른 것만 남긴다.
 */
const SHOW_VOC_FORMS = false;
export function HomePage() {
  const [ask, setAsk] = useState(false);
  const [wide, setWide] = useState(false);

  // 앱을 항상 다크 모드로 표시.
  useEffect(() => {
    const el = document.documentElement;
    el.classList.add("dark");
    el.classList.remove("light");
  }, []);

  // Cmd/Ctrl + J — 물어보기 열고 닫기. Cmd+K 는 위키 찾기가 이미 쓰고 있다.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setAsk((v) => !v);
      }
      if (e.key === "Escape") setAsk(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      {/*
        패널이 열리면 본문을 왼쪽으로 좁힌다.
        패딩을 바깥 껍데기에 두는 이유가 있다 -- 안쪽 상자의 `lg:px-8` 과
        같은 층에 두면 화면이 넓을 때 그쪽이 이겨서 본문이 패널에 가린다
        (2026-08-31 실측). 층을 나누면 그런 다툼이 없다.
      */}
      <div
        className={cn(
          "transition-[padding] duration-300 ease-out",
          ask && (wide ? "lg:pr-[760px]" : "lg:pr-[500px]"),
        )}
      >
        <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">STU IQ</h1>
              <ConfidentialBadge />
              {isDemoMode() && (
                <span
                  className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-300"
                  title={t("데모 데이터 — 실제 고객 자료가 아닙니다", "Demo data — not real customer information")}
                >
                  DEMO DATA
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              메일·회의가 도착하면 회사 문서가 저절로 갱신됩니다. 사람이 하는 일은{" "}
              <b>읽고, 고르고, 확인하는 것</b>입니다.
            </p>
          </div>

          <Tabs defaultValue="wiki" className="mt-6">
            <TabsList>
              <TabsTrigger value="wiki" className="gap-1.5">
                <BookOpenIcon className="size-4" /> WIKI
              </TabsTrigger>
              <TabsTrigger value="analytics" className="gap-1.5">
                <MegaphoneIcon className="size-4" /> VOC
              </TabsTrigger>
              {SHOW_VOC_FORMS && (
                <TabsTrigger value="voc" className="gap-1.5">
                  <ClipboardListIcon className="size-4" /> VOC_Forms
                </TabsTrigger>
              )}
              <TabsTrigger value="incidents" className="gap-1.5">
                <AlertTriangleIcon className="size-4" /> ISSUE
              </TabsTrigger>
              <TabsTrigger value="msx" className="gap-1.5">
                <HandshakeIcon className="size-4" /> MSX
              </TabsTrigger>
            </TabsList>

            <TabsContent value="wiki" className="mt-4">
              <WikiTab />
            </TabsContent>
            <TabsContent value="analytics" className="mt-4">
              <AnalyticsTab />
            </TabsContent>
            {SHOW_VOC_FORMS && (
              <TabsContent value="voc" className="mt-4">
                <VocTab />
              </TabsContent>
            )}
            <TabsContent value="incidents" className="mt-4">
              <IncidentsTab />
            </TabsContent>
            <TabsContent value="msx" className="mt-4">
              <MsxTab />
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <AskButton hidden={ask} onClick={() => setAsk(true)} />
      <AskPanel open={ask} wide={wide} onWide={setWide} onClose={() => setAsk(false)} />
    </>
  );
}
