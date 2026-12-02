import type { Message } from "ai/types/provider";

export interface SummarizeResult {
  summary: string
  originalCount: number
  compacted: boolean
  firstKeptMessage: null | Message
}
