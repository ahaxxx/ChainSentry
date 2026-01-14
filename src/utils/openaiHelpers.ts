export function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  if (!trimmed.startsWith("```")) {
    return trimmed;
  }
  const endIndex = trimmed.indexOf("```", 3);
  if (endIndex === -1) {
    return trimmed;
  }
  return trimmed.slice(trimmed.indexOf("\n") + 1, endIndex).trim();
}

export function extractMessageContent(messageContent: unknown): string {
  if (typeof messageContent === "string") {
    return messageContent;
  }
  if (Array.isArray(messageContent)) {
    return messageContent
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && "text" in part) {
          const maybeText = (part as { text?: string }).text;
          return typeof maybeText === "string" ? maybeText : "";
        }
        return "";
      })
      .join("\n")
      .trim();
  }
  if (messageContent && typeof messageContent === "object") {
    const maybeText = (messageContent as { text?: string }).text;
    return typeof maybeText === "string" ? maybeText : "";
  }
  return "";
}
