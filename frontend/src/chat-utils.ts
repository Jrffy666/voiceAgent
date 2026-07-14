export interface ChatPartLike {
  type?: unknown;
  text?: unknown;
}

export interface ChatMessageLike {
  parts?: readonly ChatPartLike[];
}

export function getMessageText(message: ChatMessageLike): string {
  return (message.parts ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("");
}

export function hasToolPart(message: ChatMessageLike): boolean {
  return (message.parts ?? []).some(
    (part) => typeof part.type === "string" && (part.type.startsWith("tool-") || part.type === "dynamic-tool"),
  );
}
