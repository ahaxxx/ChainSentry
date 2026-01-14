import { FlowAnalysisRecord } from "../../flows/types";

export type FlowNoteCommandPayload = {
  flowId?: string;
  src?: string;
  sink?: string;
  note?: string;
  autoNote?: string;
};

export type FlowWithNote = FlowAnalysisRecord & {
  note?: string;
  autoReviewNote?: string;
};

export function summarizeText(value: string, maxLength = 80): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return "";
  }
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, maxLength)}…`
    : singleLine;
}
