import type { Tag } from "../types";

export function TagView({ tag }: { tag: Tag }) {
  return (
    <span className={`tag ${tag.tone}`}>
      {tag.spin && <span className="spin" />}
      {tag.text}
    </span>
  );
}
