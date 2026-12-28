import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// Custom tone-aware tokens: register them so tailwind-merge doesn't treat
// text-caption/body/... as colours or drop h-row/rounded-card etc.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["caption", "body", "strong", "title", "page", "metric"] }],
      "font-weight": ["fw-head"],
      h: [{ h: ["row", "ctl"] }],
      p: [{ p: ["card"] }],
      px: [{ px: ["page"] }],
      gap: [{ gap: ["sect"] }],
      w: [{ w: ["nav"] }],
      rounded: [{ rounded: ["tag", "ctl", "card", "panel"] }],
      shadow: [{ shadow: ["card", "raised", "overlay"] }],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
