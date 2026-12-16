export interface InboundAttachment {
  url: string;
  mimeType?: string;
}

export interface NormalizedInboundMessage {
  from: string;
  text: string;
  messageId: string;
  attachments: InboundAttachment[];
  isGroup: boolean;
  chatId: string;
  participants: string[];
}

export interface ResolvedInboundRoute {
  sessionKey: string;
  accountId: string;
  agentId?: string;
  mainSessionKey?: string;
  [key: string]: unknown;
}

export type InboundMessageValidation =
  | { ok: true; message: NormalizedInboundMessage }
  | { ok: false; reason: string };

export type InboundRouteValidation =
  | { ok: true; route: ResolvedInboundRoute }
  | { ok: false; reason: string };

function nonBlankString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeAttachments(value: unknown): InboundAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((attachment) => {
    if (!attachment || typeof attachment !== "object") return [];
    const url = nonBlankString((attachment as { url?: unknown }).url);
    if (!url) return [];
    const mimeType = nonBlankString((attachment as { mimeType?: unknown }).mimeType) ?? undefined;
    return [{ url, mimeType }];
  });
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(nonBlankString).filter((item): item is string => Boolean(item));
}

export function isInboundMessageEvent(data: Record<string, unknown>): boolean {
  return data.type === "message";
}

export function normalizeInboundMessage(data: Record<string, unknown>): InboundMessageValidation {
  const isGroup = data.isGroup === true;
  const from = nonBlankString(data.from);
  if (!from) {
    return { ok: false, reason: "missing sender" };
  }

  const chatId = nonBlankString(data.chatId) ?? "";
  if (isGroup && !chatId) {
    return { ok: false, reason: "missing group chatId" };
  }

  return {
    ok: true,
    message: {
      from,
      text: nonBlankString(data.text) ?? "",
      messageId: nonBlankString(data.messageId) ?? "",
      attachments: normalizeAttachments(data.attachments),
      isGroup,
      chatId,
      participants: normalizeStringArray(data.participants),
    },
  };
}

export function validateInboundRoute(route: unknown): InboundRouteValidation {
  if (!route || typeof route !== "object") {
    return { ok: false, reason: "missing route" };
  }

  const sessionKey = nonBlankString((route as { sessionKey?: unknown }).sessionKey);
  if (!sessionKey) {
    return { ok: false, reason: "missing route sessionKey" };
  }

  return {
    ok: true,
    route: {
      ...(route as Record<string, unknown>),
      sessionKey,
      accountId: nonBlankString((route as { accountId?: unknown }).accountId) ?? "",
    },
  };
}
