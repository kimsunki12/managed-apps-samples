import type {
  Account,
  DocItem,
  LinkItem,
  Draft,
  FeedbackLine,
} from "@/lib/stuiq";

/** db 로 읽어온 한 벌 + 이번 달 피드백. */
export interface Bundle {
  accounts: Account[];
  documents: DocItem[];
  links: LinkItem[];
  drafts: Draft[];
  feedback: FeedbackLine[];
}
