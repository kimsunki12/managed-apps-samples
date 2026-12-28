// 확인 창의 키보드 규칙 (검토 C#5·#10·#11·#13). React · DOM 없이 판단만 해 시험으로 고정한다.
//   - Esc는 창을 닫는다(안전한 쪽 = 취소).
//   - Tab · Shift+Tab은 창 안의 단추 사이만 돈다(창 밖 화면으로 나가지 않는다).
export type DialogKey = "close" | { focus: number } | null;

/** index는 지금 초점이 있는 단추의 순서(창 밖이면 -1), count는 창 안의 누를 수 있는 요소 수 */
export function dialogKeyAction(key: string, shiftKey: boolean, index: number, count: number): DialogKey {
  if (key === "Escape" || key === "Esc") return "close";
  if (key !== "Tab") return null;
  if (count <= 0) return { focus: -1 };
  if (shiftKey) return { focus: index <= 0 ? count - 1 : index - 1 };
  return { focus: index < 0 || index >= count - 1 ? 0 : index + 1 };
}
