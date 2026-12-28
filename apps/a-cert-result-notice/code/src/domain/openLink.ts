// 앱 밖 주소(SharePoint 파일·폴더) 열기. Managed App은 sandbox iframe 안에서 돌아서 <a target="_blank">가 조용히 막힐 수 있다.
// 그래서 클릭 때 window.open을 직접 부르고, 열렸는지 알 수 있게 "noopener" 없이 연 뒤 opener만 끊는다
// ("noopener"를 주면 성공해도 항상 null이 돌아와 실패와 구분할 수 없다).

export type WindowOpener = (url: string, target: string) => { opener: unknown } | null | undefined;

/** 새 탭으로 열었으면 true. 팝업이 막혔거나(null) 예외가 나면 false */
export function openInNewTab(url: string, open: WindowOpener | undefined): boolean {
  if (!open) return false;
  try {
    const w = open(url, "_blank");
    if (!w) return false;
    try { w.opener = null; } catch { /* 다른 출처 창이면 무시 */ }
    return true;
  } catch {
    return false;
  }
}

export type ClipboardLike = { writeText(text: string): Promise<void> } | undefined;

/** 클립보드에 넣었으면 true. sandbox에서 클립보드 권한이 없으면 false */
export async function copyToClipboard(text: string, clipboard: ClipboardLike): Promise<boolean> {
  if (!clipboard) return false;
  try { await clipboard.writeText(text); return true; } catch { return false; }
}
