// 「원본 파일 올리기(①) + 원본 파일 자동 정리」를 한 묶음으로 단다. 저장소를 받아 두 화면의 두뇌를 만들고, 업로드가 끝나면 정리가 목록을 새로 읽게 잇는다.
// 연결: App.tsx 원본 업로드 현황 근처에 `<SourceIntakePanel store={liveStore()} onChanged={reload} />`를 한 줄 더한다(store가 null이면 안내만 보인다).
import { useEffect, useMemo, useRef } from "react";
import "./sourceIntake.css";
import { UploadPanel } from "./UploadPanel";
import { SortInboxPanel } from "./SortInboxPanel";
import { createUploadScreen, type UploadScreenStore } from "../domain/uploadScreen";
import { createSortScreen } from "../domain/sortScreen";
import { throttleSignal } from "../domain/throttleSignal";
import { appRunner } from "../pipeline/appProcessing";

export interface SourceIntakePanelProps {
  /** ResultStore(실제 연결은 createLiveStore). 아직 연결 전이면 null */
  store: UploadScreenStore | null;
  /** 읽기 전용 샘플 등으로 쓰기를 막아야 할 때의 안내 */
  readOnlyReason?: string | null;
  /** 파일을 올리거나 옮겨 원천 현황이 바뀌었을 때(목록을 다시 읽게 하는 용도) */
  onChanged?(): void;
}

export function SourceIntakePanel({ store, readOnlyReason, onChanged }: SourceIntakePanelProps) {
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; }, [onChanged]);

  const screens = useMemo(() => {
    if (!store) return null;
    // 자동 정리 차례는 이 탭이 처리 중이거나 탭이 안 보이거나 429로 멈춘 동안 건너뛴다(J94)
    const sort = createSortScreen({ store, onMoved: () => changed.current?.(), canAutoRun: () => !appRunner.busy() && throttleSignal.canAutoPoll() });
    const upload = createUploadScreen({
      store,
      onUploaded: async (_report, { rootCount }) => { await sort.afterUpload(rootCount); changed.current?.(); },
    });
    return { sort, upload };
  }, [store]);

  if (!screens) {
    return <section className="panel-card si-wrap"><p className="si-note">SharePoint 저장소 연결을 준비하는 중입니다. 연결되면 원본 파일 올리기와 자동 정리가 나타납니다.</p></section>;
  }
  return (
    <div className="si-stack">
      <UploadPanel screen={screens.upload} disabledReason={readOnlyReason} />
      <SortInboxPanel screen={screens.sort} disabledReason={readOnlyReason} />
    </div>
  );
}
