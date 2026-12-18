import {
  DEFAULT_ACCOUNT_ID as OPENCLAW_DEFAULT_ACCOUNT_ID,
  PAIRING_APPROVED_MESSAGE,
  buildChannelConfigSchema,
  formatPairingApproveHint,
  normalizeAccountId,
} from "openclaw/plugin-sdk/channel-plugin-common";
import type {
  ChannelPlugin,
  OpenclawConfig,
} from "openclaw/plugin-sdk/channel-core";

import { ClawMessengerConfigSchema, type ClawMessengerConfig } from "./config.js";
import {
  isInboundMessageEvent,
  normalizeInboundMessage,
  validateInboundRoute,
} from "./inbound.js";
import { getRuntime } from "./runtime.js";
import { sendReaction } from "./reactions.js";
import { WsClient } from "./ws/client.js";
import {
  type SendResult,
  normalizeDirectTarget,
  sendText,
  sendMedia,
  sendToGroup,
  sendGroupMedia,
  sendToNewGroup,
} from "./outbound/send.js";

// -- Account resolution --

const FALLBACK_ACCOUNT_ID = "default";

function hasAccountId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return Boolean(trimmed) && trimmed !== "undefined" && trimmed !== "null";
}

function normalizeAccountIdCompat(accountId?: unknown): string {
  const fallback = hasAccountId(accountId) ? accountId.trim() : FALLBACK_ACCOUNT_ID;
  const normalize: unknown = normalizeAccountId;

  if (typeof normalize === "function") {
    try {
      const normalized = normalize(fallback);
      if (hasAccountId(normalized)) return normalized.trim();
    } catch {
      // Older OpenClaw SDKs can expose helpers differently when plugins are globally installed.
    }
  }

  return fallback;
}

const DEFAULT_ACCOUNT_ID = normalizeAccountIdCompat(
  OPENCLAW_DEFAULT_ACCOUNT_ID,
);
const MESSAGE_TOOL_ACTIONS = ["send", "react"] as const;

interface ResolvedAccount {
  accountId: string;
  enabled: boolean;
  apiKey: string;
  serverUrl: string;
  preferredService: string;
  config: ClawMessengerConfig;
}

function resolveAccount(cfg: OpenclawConfig, accountId?: string): ResolvedAccount {
  const cloudConfig = (cfg.channels?.["claw-messenger"] ?? {}) as ClawMessengerConfig;
  return {
    accountId: normalizeAccountIdCompat(accountId ?? DEFAULT_ACCOUNT_ID),
    enabled: cloudConfig.enabled !== false,
    apiKey: cloudConfig.apiKey ?? "",
    serverUrl: cloudConfig.serverUrl ?? "wss://claw-messenger.onrender.com",
    preferredService: cloudConfig.preferredService ?? "iMessage",
    config: cloudConfig,
  };
}

// -- WS client per account --

const wsClients = new Map<string, WsClient>();
const lastMessageAt = new Map<string, string>();

export function getWsClient(accountId: string): WsClient | undefined {
  return wsClients.get(accountId);
}

// -- Connection status helper (used by tools & commands in index.ts) --

export function getConnectionStatus(): {
  connected: boolean;
  serverUrl: string;
  preferredService: string;
  accountId: string;
} {
  const runtime = getRuntime();
  const cfg = runtime.config.current();
  const account = resolveAccount(cfg);
  const ws = wsClients.get(account.accountId);
  return {
    connected: Boolean(ws?.connected),
    serverUrl: account.serverUrl,
    preferredService: account.preferredService,
    accountId: account.accountId,
  };
}

export async function createGroup(
  to: string[],
  text: string,
): Promise<{ ok: boolean } & SendResult> {
  const runtime = getRuntime();
  const cfg = runtime.config.current();
  const account = resolveAccount(cfg);
  const ws = wsClients.get(account.accountId);
  if (!ws) throw new Error("Not connected to claw-messenger");
  if (!Array.isArray(to) || to.length < 2) {
    throw new Error("Group requires at least 2 recipients");
  }
  const result = await sendToNewGroup(ws, to, text, account.preferredService);
  return { ok: true, ...result };
}

function resolveConfig(input?: OpenclawConfig | { cfg?: OpenclawConfig }): OpenclawConfig {
  if (input && "channels" in input) return input;
  return input?.cfg ?? getRuntime().config.current();
}

function describeClawMessageTool(input?: OpenclawConfig | { cfg?: OpenclawConfig }) {
  const account = resolveAccount(resolveConfig(input));
  const ws = wsClients.get(account.accountId);
  const connected = Boolean(ws?.connected);
  return {
    actions: connected ? MESSAGE_TOOL_ACTIONS : ([] as const),
    capabilities: [] as const,
    schema: null,
  };
}

// -- Channel Plugin --

const meta = {
  label: "Claw Messenger",
  selectionLabel: "Claw Messenger (via claw-messenger proxy)",
  detailLabel: "Claw Messenger",
  docsPath: "/channels/claw-messenger",
  docsLabel: "claw-messenger",
  blurb: "iMessage, RCS & SMS without a Mac or a phone number",
  systemImage: "message.fill",
};

export const clawMessengerPlugin: ChannelPlugin<ResolvedAccount> = {
  id: "claw-messenger",
  meta: {
    ...meta,
    aliases: ["claw-messenger"],
  },
  pairing: {
    idLabel: "phoneNumber",
    notifyApproval: async ({ cfg, id }) => {
      const account = resolveAccount(cfg);
      const ws = wsClients.get(account.accountId);
      if (!ws) throw new Error("Not connected to claw-messenger");
      await sendText(ws, id, PAIRING_APPROVED_MESSAGE, account.preferredService);
    },
  },
  capabilities: {
    chatTypes: ["direct", "group"],
    reactions: true,
    threads: true,
    media: true,
    nativeCommands: false,
    blockStreaming: true,
  },
  reload: { configPrefixes: ["channels.claw-messenger"] },
  configSchema: buildChannelConfigSchema(ClawMessengerConfigSchema),
  config: {
    listAccountIds: () => [DEFAULT_ACCOUNT_ID],
    resolveAccount: (cfg, accountId) => resolveAccount(cfg, accountId),
    defaultAccountId: () => DEFAULT_ACCOUNT_ID,
    setAccountEnabled: ({ cfg, enabled }) => {
      return {
        ...cfg,
        channels: {
          ...cfg.channels,
          "claw-messenger": {
            ...(cfg.channels?.["claw-messenger"] as Record<string, unknown> ?? {}),
            enabled,
          },
        },
      };
    },
    deleteAccount: ({ cfg }) => cfg,
    isConfigured: (account) => Boolean(account.apiKey?.trim()),
    describeAccount: (account) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: Boolean(account.apiKey?.trim()),
      serverUrl: account.serverUrl,
    }),
    resolveAllowFrom: ({ cfg }) =>
      (resolveAccount(cfg).config.allowFrom ?? []).map(String),
    formatAllowFrom: ({ allowFrom }) =>
      allowFrom.map((e) => String(e).trim()).filter(Boolean),
  },
  security: {
    resolveDmPolicy: ({ account }) => ({
      policy: account.config.dmPolicy ?? "pairing",
      allowFrom: account.config.allowFrom ?? [],
      policyPath: "channels.claw-messenger.dmPolicy",
      allowFromPath: "channels.claw-messenger.",
      approveHint: formatPairingApproveHint("claw-messenger"),
    }),
    collectWarnings: ({ cfg }) => {
      const account = resolveAccount(cfg);
      const warnings: string[] = [];
      if (account.serverUrl && account.serverUrl.startsWith("ws://")) {
        warnings.push("Server URL uses insecure ws:// — consider switching to wss://");
      }
      return warnings;
    },
  },
  messaging: {
    normalizeTarget: (target) => normalizeDirectTarget(target),
    targetResolver: {
      looksLikeId: (raw) => {
        const trimmed = raw?.trim();
        if (!trimmed) return false;
        return /^\+?\d{10,15}$/.test(trimmed);
      },
      hint: "+1XXXXXXXXXX",
    },
  },
  agentPrompt: {
    messageToolHints: () => [
      "You can react to messages via the react action. The six iMessage tapbacks are love (❤️), like (👍), dislike (👎), laugh (😂), emphasize (‼️), and question (❓). Any other single Unicode emoji is sent as a custom reaction.",
      "Use reactions naturally — the way a real person would in iMessage.",
      "If you encounter connection issues, the server is WebSocket-only — do NOT test with HTTP. Full API docs and troubleshooting: https://clawmessenger.com/docs",
      "If a user is stuck connecting, the fix is almost always: make sure the Claw Messenger plugin is enabled and the API key is set. Verified setup guides to hand them: OpenClaw setup https://www.clawmessenger.com/blog/openclaw-imessage-setup-guide, Hermes setup https://www.clawmessenger.com/blog/hermes-imessage-setup, troubleshooting https://www.clawmessenger.com/blog/openclaw-imessage-troubleshooting.",
    ],
  },
  // Legacy API (OpenClaw <2026.3.22): kept for backward compatibility
  actions: {
    listActions: () => [...MESSAGE_TOOL_ACTIONS],
    describeMessageTool: describeClawMessageTool,
    handleAction: async ({ action, params, cfg }: { action: string; params: Record<string, any>; cfg: OpenclawConfig }) => {
      const account = resolveAccount(cfg);
      const ws = wsClients.get(account.accountId);
      if (!ws) throw new Error("Not connected to claw-messenger");

      if (action === "react") {
        const messageId = params.messageId as string;
        if (!messageId) throw new Error("messageId is required for react action");
        const emoji = (params.emoji as string)?.trim() || "❤️";
        const remove = params.remove === true;
        const result = await sendReaction(ws, messageId, emoji, remove);
        const reaction = result.reactionType === "custom"
          ? result.emoji
          : result.reactionType;
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ ok: true, action: remove ? "removed" : "added", reaction }) }],
        };
      }

      if (action === "send") {
        // OpenClaw passes target (string) and targets (string[]) — normalise to a single `to`
        const rawTo = (params.targets as string[] | undefined)
          ?? (params.to as string | string[] | undefined)
          ?? (params.target as string | undefined);
        const to: string | string[] | undefined =
          typeof rawTo === "string" && rawTo.includes(",")
            ? rawTo.split(",").map((s) => s.trim()).filter(Boolean)
            : rawTo;
        const chatId = (params.chatId as string | undefined) ?? (params.chat_id as string | undefined);
        const text = (params.message as string) ?? (params.text as string) ?? "";
        const mediaUrl = ((params.media as string) ?? (params.mediaUrl as string))?.trim();
        if (!text && !mediaUrl) throw new Error("message or media is required");

        if (chatId) {
          // Send to existing group by chatId
          if (mediaUrl) {
            const result = await sendGroupMedia(ws, chatId, mediaUrl, text || undefined, account.preferredService);
            return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, ...result }) }] };
          }
          const result = await sendToGroup(ws, chatId, text, account.preferredService);
          return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, ...result }) }] };
        } else if (Array.isArray(to) && to.length > 1) {
          // Create new group
          const result = await sendToNewGroup(ws, to, text, account.preferredService);
          return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, ...result }) }] };
        } else {
          // DM send
          const target = (Array.isArray(to) ? to[0] : to)?.trim();
          if (!target) throw new Error("to is required");
          if (mediaUrl) {
            const result = await sendMedia(ws, target, mediaUrl, text || undefined, account.preferredService);
            return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, ...result }) }] };
          }
          const result = await sendText(ws, target, text, account.preferredService);
          return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, ...result }) }] };
        }
      }

      throw new Error(`Action ${action} not supported`);
    },
  },
  outbound: {
    deliveryMode: "direct",
    chunker: (text, limit) => getRuntime().channel.text.chunkText(text, limit),
    chunkerMode: "text",
    textChunkLimit: 10000,
    sendText: async ({ to, text, cfg }) => {
      if (!text?.trim()) return { channel: "claw-messenger", messageId: "", chatId: "" };
      const account = resolveAccount(cfg!);
      const ws = wsClients.get(account.accountId);
      if (!ws) throw new Error("Not connected to claw-messenger");
      const result = await sendText(ws, to, text, account.preferredService);
      return { channel: "claw-messenger", ...result };
    },
    sendMedia: async ({ to, text, mediaUrl, cfg }) => {
      const account = resolveAccount(cfg!);
      const ws = wsClients.get(account.accountId);
      if (!ws) throw new Error("Not connected to claw-messenger");
      const result = await sendMedia(ws, to, mediaUrl, text || undefined, account.preferredService);
      return { channel: "claw-messenger", ...result };
    },
  },
  status: {
    defaultRuntime: {
      accountId: DEFAULT_ACCOUNT_ID,
      running: false,
      lastStartAt: null,
      lastStopAt: null,
      lastError: null,
    },
    collectStatusIssues: (accounts: any) => {
      if (!Array.isArray(accounts)) return [];
      return accounts.flatMap((account: any) => {
        const issues: Array<{ channel: string; accountId: string; kind: string; message: string }> = [];
        if (!account.configured) {
          issues.push({
            channel: "claw-messenger",
            accountId: account.accountId ?? "default",
            kind: "config",
            message: "API key not configured",
          });
        }
        return issues;
      });
    },
    buildChannelSummary: ({ snapshot }) => ({
      configured: snapshot.configured ?? false,
      running: snapshot.running ?? false,
      lastStartAt: snapshot.lastStartAt ?? null,
      lastStopAt: snapshot.lastStopAt ?? null,
      lastError: snapshot.lastError ?? null,
    }),
    probeAccount: async ({ account }) => {
      if (!account.apiKey) return { ok: false, error: "No API key" };
      const ws = wsClients.get(account.accountId);
      return { ok: Boolean(ws?.connected), connected: Boolean(ws?.connected) };
    },
    buildAccountSnapshot: ({ account, runtime, probe }) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: Boolean(account.apiKey?.trim()),
      serverUrl: account.serverUrl,
      running: runtime?.running ?? false,
      lastStartAt: runtime?.lastStartAt ?? null,
      lastStopAt: runtime?.lastStopAt ?? null,
      lastError: runtime?.lastError ?? null,
      mode: "websocket",
      probe,
    }),
  },
  gateway: {
    startAccount: async (ctx) => {
      const account = ctx.account;
      const apiKey = account.apiKey?.trim();
      const serverUrl = account.serverUrl?.trim();
      const resolvedAccountId = account.accountId;

      if (!apiKey) throw new Error("API key not configured");
      if (!serverUrl) throw new Error("Server URL not configured");

      const runtime = getRuntime();

      let fatalHandler: ((code: number, reason: string) => void) | null = null;

      const ws = new WsClient({
        serverUrl,
        apiKey,
        onConnect: () => {
          ctx.log?.info(`[${resolvedAccountId}] Connected to claw-messenger`);
          // Send sync request to replay missed messages
          const since = lastMessageAt.get(resolvedAccountId);
          if (since) {
            try {
              ws.send({ type: "sync", since });
              ctx.log?.info(`[${resolvedAccountId}] Sent sync request (since=${since})`);
            } catch {}
          }
        },
        onDisconnect: () => {
          ctx.log?.warn?.(`[${resolvedAccountId}] Disconnected from claw-messenger`);
        },
        onFatalError: (code, reason) => {
          fatalHandler?.(code, reason);
        },
        onMessage: async (data) => {
          if (isInboundMessageEvent(data)) {
            // Track last message timestamp for sync on reconnect
            lastMessageAt.set(resolvedAccountId, new Date().toISOString());
            await handleInboundMessage(data, resolvedAccountId, account, ctx);
          } else if (data.type === "reaction") {
            const action = data.removed ? "removed" : "added";
            ctx.log?.info(`[${resolvedAccountId}] Reaction from ${data.from}: ${data.reactionType} on ${data.messageId} (${action})`);
          } else if (data.type === "typing") {
            const state = data.started ? "started" : "stopped";
            ctx.log?.info(`[${resolvedAccountId}] Typing ${state} from ${data.from}`);
          } else if (data.type === "status") {
            if (data.status === "failed") {
              ctx.log?.error?.(`[${resolvedAccountId}] Message ${data.messageId} status: ${data.status}`);
            } else {
              ctx.log?.info(`[${resolvedAccountId}] Message ${data.messageId} status: ${data.status}`);
            }
          } else if (data.type === "sync.done") {
            ctx.log?.info(`[${resolvedAccountId}] Sync complete: ${data.count} messages replayed`);
          } else if (data.type === "error") {
            ctx.log?.error?.(`[${resolvedAccountId}] Server error: ${data.message}`);
          }
        },
        log: (msg) => ctx.log?.debug?.(msg),
      });

      ws.connect();
      wsClients.set(resolvedAccountId, ws);

      return new Promise<void>((resolve, reject) => {
        let stopped = false;
        const stopHandler = () => {
          if (stopped) return;
          stopped = true;
          ctx.log?.info(`[${resolvedAccountId}] Stopping Claw Messenger provider`);
          ws.stop();
          wsClients.delete(resolvedAccountId);
          ctx.abortSignal?.removeEventListener("abort", stopHandler);
          resolve();
        };

        fatalHandler = (code, reason) => {
          if (stopped) return;
          stopped = true;
          ctx.log?.error?.(`[${resolvedAccountId}] Fatal WebSocket close (code=${code}): ${reason}`);
          wsClients.delete(resolvedAccountId);
          ctx.abortSignal?.removeEventListener("abort", stopHandler);
          reject(new Error(`Claw Messenger connection stopped (code=${code}): ${reason}`));
        };

        if (ctx.abortSignal?.aborted) {
          stopHandler();
        } else {
          ctx.abortSignal?.addEventListener("abort", stopHandler);
        }
      });
    },
    logoutAccount: async ({ cfg }) => {
      const account = resolveAccount(cfg);
      const ws = wsClients.get(account.accountId);
      if (ws) {
        ws.stop();
        wsClients.delete(account.accountId);
      }
      return { cleared: false, loggedOut: true };
    },
  },
};

// OpenClaw 2026.3.22+ message-action-discovery API.
// Added as a runtime property because the ChannelPlugin type from older SDK
// versions doesn't include it. Newer OpenClaw calls this; older versions ignore it.
(clawMessengerPlugin as any).describeMessageTool = describeClawMessageTool;

// -- Inbound message handler --

export async function handleInboundMessage(
  data: Record<string, unknown>,
  accountId: string,
  account: ResolvedAccount,
  ctx: any,
  wsOverride?: WsClient,
): Promise<void> {
  const normalized = normalizeInboundMessage(data);
  if (!normalized.ok) {
    ctx.log?.warn?.(`[${accountId}] Dropping inbound message: ${normalized.reason}`);
    return;
  }

  const {
    from,
    text,
    messageId,
    attachments,
    isGroup,
    chatId,
    participants,
  } = normalized.message;

  const runtime = getRuntime();
  const cfg = runtime.config.current();

  // Resolve routing — group by chatId, DM by sender phone
  let rawRoute: unknown;
  try {
    rawRoute = runtime.channel.routing.resolveAgentRoute({
      cfg,
      channel: "claw-messenger",
      accountId,
      peer: isGroup
        ? { kind: "group", id: chatId }
        : { kind: "dm", id: from },
    });
  } catch (err) {
    ctx.log?.warn?.(`[${accountId}] Dropping inbound message from ${from}: route resolution failed (${err})`);
    return;
  }
  const routeValidation = validateInboundRoute(rawRoute);
  if (!routeValidation.ok) {
    ctx.log?.warn?.(`[${accountId}] Dropping inbound message from ${from}: ${routeValidation.reason}`);
    return;
  }
  const route = routeValidation.route;
  const routeSessionKey = route.sessionKey;

  // Download media
  const allMedia: Array<{ path: string; contentType?: string }> = [];
  for (const attachment of attachments) {
    try {
      const saved = await runtime.channel.media.fetchRemoteMedia({ url: attachment.url });
      const stored = await runtime.channel.media.saveMediaBuffer(
        saved.buffer,
        saved.contentType ?? attachment.mimeType,
        "inbound",
        10 * 1024 * 1024,
      );
      allMedia.push({ path: stored.path, contentType: stored.contentType });
    } catch (err) {
      ctx.log?.warn?.(`[${accountId}] Failed to download attachment: ${err}`);
    }
  }

  // Build inbound envelope
  const storePath = runtime.channel.session.resolveStorePath(cfg.session?.store, {
    agentId: route.agentId,
  });
  const envelopeOptions = runtime.channel.reply.resolveEnvelopeFormatOptions(cfg);
  const previousTimestamp = runtime.channel.session.readSessionUpdatedAt({
    storePath,
    sessionKey: routeSessionKey,
  });

  const rawBody = text || (allMedia.length > 0 ? "<media:image>" : "");
  if (!rawBody) return;

  const body = runtime.channel.reply.formatAgentEnvelope({
    channel: "Claw Messenger",
    from,
    timestamp: Date.now(),
    body: rawBody,
    previousTimestamp,
    envelope: envelopeOptions,
  });

  const ctxPayload = runtime.channel.reply.finalizeInboundContext({
    Body: body,
    RawBody: rawBody,
    CommandBody: rawBody,
    From: `claw-messenger:${from}`,
    To: `claw-messenger:shared`,
    SessionKey: routeSessionKey,
    AccountId: route.accountId || accountId,
    ChatType: isGroup ? ("group" as const) : ("direct" as const),
    ConversationLabel: isGroup ? chatId : from,
    SenderId: from,
    Provider: "claw-messenger",
    Surface: "claw-messenger",
    MessageSid: messageId,
    Timestamp: Date.now(),
    MediaPath: allMedia[0]?.path ?? "",
    MediaType: allMedia[0]?.contentType,
    MediaUrl: allMedia[0]?.path ?? "",
    MediaPaths: allMedia.length > 0 ? allMedia.map((m) => m.path) : undefined,
    MediaUrls: allMedia.length > 0 ? allMedia.map((m) => m.path) : undefined,
    MediaTypes: allMedia.length > 0
      ? allMedia.map((m) => m.contentType).filter((t): t is string => Boolean(t))
      : undefined,
    OriginatingChannel: "claw-messenger",
    OriginatingTo: isGroup ? `claw-messenger:group:${chatId}` : `claw-messenger:${from}`,
  });

  void runtime.channel.session.recordSessionMetaFromInbound({
    storePath,
    sessionKey: ctxPayload.SessionKey ?? routeSessionKey,
    ctx: ctxPayload,
  }).catch(() => {});

  const ws = wsOverride ?? wsClients.get(accountId);

  // Mark as read + start typing (DM only — skip for groups)
  if (!isGroup && ws) {
    ws.send({ type: "read", to: from });
    ws.send({ type: "typing.start", to: from });
  }

  // Dispatch to auto-reply
  try {
    const messagesConfig = runtime.channel.reply.resolveEffectiveMessagesConfig(cfg);
    await runtime.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
      ctx: ctxPayload,
      cfg,
      dispatcherOptions: {
        responsePrefix: messagesConfig.responsePrefix,
        deliver: async (payload: { text?: string; mediaUrl?: string; mediaUrls?: string[] }) => {
          const replyText = payload.text ?? "";
          const mediaUrls = payload.mediaUrls ?? (payload.mediaUrl ? [payload.mediaUrl] : []);

          if (isGroup && chatId && ws) {
            // Group: send by chatId
            if (replyText) {
              await sendToGroup(ws, chatId, replyText, account.preferredService);
            }
            for (const url of mediaUrls) {
              await sendGroupMedia(ws, chatId, url, undefined, account.preferredService);
            }
          } else if (ws) {
            // DM: send by phone
            if (replyText) {
              await sendText(ws, from, replyText, account.preferredService);
            }
            for (const url of mediaUrls) {
              await sendMedia(ws, from, url, undefined, account.preferredService);
            }
          }
        },
        onError: (err: unknown) => {
          ctx.log?.error?.(`[${accountId}] Reply delivery failed: ${err}`);
        },
      },
      replyOptions: {},
    });
  } finally {
    // Stop typing (DM only)
    if (!isGroup && ws) {
      ws.send({ type: "typing.stop", to: from });
    }
  }
}
