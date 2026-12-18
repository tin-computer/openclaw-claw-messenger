import { normalizeE164 } from "openclaw/plugin-sdk/account-resolution";
import type { WsClient } from "../ws/client.js";

export interface SendResult {
  messageId: string;
  chatId: string;
  status?: string;
  requestedService?: string;
  selectedService?: string;
  fallbackAllowed?: boolean;
  fallbackReason?: string;
  deliveryStage?: string;
  errorCode?: string;
  retryable?: boolean;
  setupProof?: {
    required?: boolean;
    status?: string;
    message?: string;
  };
}

/**
 * Saved recipients can carry a channel prefix ("claw-messenger:+1555...", or an
 * older one). Our own prefix always comes off. Any other comes off only when a
 * phone number or an email address follows it, so chat ids are left alone.
 */
function stripLegacyNamespacePrefix(target: string): string {
  const prefix = /^(?:claw-messenger:|[a-z][a-z0-9-]*:(?=\s*(?:\+?[\d(]|[^\s:@]+@)))\s*/i;
  let normalized = target.trim();
  while (prefix.test(normalized)) normalized = normalized.replace(prefix, "").trim();
  return normalized;
}

function fallbackNormalizeE164(input: string): string | null {
  if (!input) return null;
  const stripped = input.trim().replace(/[\s\-().]/g, "");
  if (/^\+\d{10,15}$/.test(stripped)) return stripped;
  if (/^\d{10,15}$/.test(stripped)) return `+${stripped}`;
  return null;
}

function normalizeE164Compat(input: string): string | null {
  const sdkNormalize = typeof normalizeE164 === "function" ? normalizeE164 : null;
  if (sdkNormalize) {
    try {
      return sdkNormalize(input);
    } catch {
      // Older OpenClaw builds may not expose a callable normalizeE164 helper yet.
    }
  }
  return fallbackNormalizeE164(input);
}

export function normalizeDirectTarget(target: string): string | null {
  const stripped = stripLegacyNamespacePrefix(target);
  if (!stripped) return null;
  return normalizeE164Compat(stripped) ?? stripped;
}

export async function sendText(
  ws: WsClient,
  to: string,
  text: string,
  service?: string,
): Promise<SendResult> {
  return sendMessage(ws, to, [{ type: "text", value: text }], service);
}

export async function sendMedia(
  ws: WsClient,
  to: string,
  mediaUrl: string,
  text?: string,
  service?: string,
): Promise<SendResult> {
  const parts: Array<{ type: string; value?: string; url?: string }> = [];
  if (text) parts.push({ type: "text", value: text });
  parts.push({ type: "media", url: mediaUrl });
  return sendMessage(ws, to, parts, service);
}

const UPGRADE_NEXT_URL = "https://www.clawmessenger.com/billing?upgrade=next";

function formatSendError(resp: Record<string, unknown>, fallback: string): Error {
  const base =
    typeof resp.error === "string" && resp.error.trim().length > 0 ? resp.error.trim() : fallback;
  const upgradeUrl =
    typeof resp.upgradeUrl === "string" && resp.upgradeUrl.trim().length > 0
      ? resp.upgradeUrl.trim()
      : undefined;
  const errorCode = typeof resp.errorCode === "string" ? resp.errorCode : "";
  if (upgradeUrl && !base.includes(upgradeUrl)) {
    return new Error(`${base} Upgrade: ${upgradeUrl}`);
  }
  if (
    (errorCode === "phone_route_limit_reached" || errorCode === "monthly_message_limit_reached") &&
    !base.includes("clawmessenger.com/billing")
  ) {
    return new Error(`${base} Upgrade: ${UPGRADE_NEXT_URL}`);
  }
  return new Error(base);
}

export async function sendMessage(
  ws: WsClient,
  to: string,
  parts: Array<Record<string, unknown>>,
  service?: string,
): Promise<SendResult> {
  const normalizedTarget = normalizeDirectTarget(to);
  if (!normalizedTarget) {
    throw new Error("Recipient is required");
  }

  const resp = await ws.request({
    type: "send",
    to: normalizedTarget,
    parts,
    ...(service ? { service } : {}),
  });

  if (resp.ok) {
    return sendResultFromResponse(resp);
  }

  throw formatSendError(resp, "Send failed");
}

// -- Group send functions --

export async function sendToGroup(
  ws: WsClient,
  chatId: string,
  text: string,
  service?: string,
): Promise<SendResult> {
  return sendGroupMessage(ws, chatId, [{ type: "text", value: text }], service);
}

export async function sendGroupMedia(
  ws: WsClient,
  chatId: string,
  mediaUrl: string,
  text?: string,
  service?: string,
): Promise<SendResult> {
  const parts: Array<{ type: string; value?: string; url?: string }> = [];
  if (text) parts.push({ type: "text", value: text });
  parts.push({ type: "media", url: mediaUrl });
  return sendGroupMessage(ws, chatId, parts, service);
}

async function sendGroupMessage(
  ws: WsClient,
  chatId: string,
  parts: Array<Record<string, unknown>>,
  service?: string,
): Promise<SendResult> {
  const resp = await ws.request({
    type: "send",
    chatId,
    parts,
    ...(service ? { service } : {}),
  });

  if (resp.ok) {
    return sendResultFromResponse(resp, chatId);
  }

  throw formatSendError(resp, "Group send failed");
}

export async function sendToNewGroup(
  ws: WsClient,
  to: string[],
  text: string,
  service?: string,
): Promise<SendResult> {
  const normalizedTargets = to
    .map((target) => normalizeDirectTarget(target))
    .filter((target): target is string => Boolean(target));

  if (normalizedTargets.length < 2) {
    throw new Error("Group requires at least 2 recipients");
  }

  const resp = await ws.request({
    type: "send",
    to: normalizedTargets,
    parts: [{ type: "text", value: text }],
    ...(service ? { service } : {}),
  });

  if (resp.ok) {
    return sendResultFromResponse(resp);
  }

  throw formatSendError(resp, "Group creation failed");
}

function sendResultFromResponse(
  resp: Record<string, unknown>,
  fallbackChatId = "",
): SendResult {
  return {
    messageId: (resp.messageId as string) ?? "",
    chatId: (resp.chatId as string) ?? fallbackChatId,
    status: resp.status as string | undefined,
    requestedService: resp.requestedService as string | undefined,
    selectedService: resp.selectedService as string | undefined,
    fallbackAllowed: resp.fallbackAllowed as boolean | undefined,
    fallbackReason: resp.fallbackReason as string | undefined,
    deliveryStage: resp.deliveryStage as string | undefined,
    errorCode: resp.errorCode as string | undefined,
    retryable: resp.retryable as boolean | undefined,
    setupProof: resp.setupProof as SendResult["setupProof"] | undefined,
  };
}
