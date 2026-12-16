import {
  emptyPluginConfigSchema,
  type OpenclawPluginApi,
} from "openclaw/plugin-sdk/plugin-entry";
import { Type } from "@sinclair/typebox";

import { clawMessengerPlugin, getConnectionStatus, getWsClient, createGroup } from "./channel.js";
import { setRuntime, getRuntime } from "./runtime.js";

const VALID_SERVICES = ["iMessage", "RCS", "SMS"] as const;

const plugin = {
  id: "claw-messenger",
  name: "Claw Messenger",
  description: "iMessage, RCS & SMS without a Mac or a phone number",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenclawPluginApi) {
    setRuntime(api.runtime);
    api.registerChannel({ plugin: clawMessengerPlugin });

    // -- Agent Tools --

    api.registerTool({
      name: "claw_messenger_status",
      label: "Claw Messenger Status",
      description: "Check claw-messenger connection status and account info",
      parameters: Type.Object({}),
      async execute() {
        const status = getConnectionStatus();
        return {
          content: [{ type: "text" as const, text: JSON.stringify(status, null, 2) }],
        };
      },
    });

    api.registerTool({
      name: "claw_messenger_switch_service",
      label: "Switch Messaging Service",
      description: "Switch the preferred messaging service for future outbound messages (iMessage, RCS, or SMS)",
      parameters: Type.Object({
        service: Type.Union(
          [Type.Literal("iMessage"), Type.Literal("RCS"), Type.Literal("SMS")],
          { description: "The messaging service to switch to" },
        ),
      }),
      async execute(_toolCallId: string, params: unknown) {
        const { service } = params as { service: string };
        if (!VALID_SERVICES.includes(service as any)) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: `Invalid service "${service}". Must be one of: ${VALID_SERVICES.join(", ")}` }) }],
          };
        }
        const runtime = getRuntime();
        await runtime.config.mutateConfigFile({
          afterWrite: { mode: "auto" },
          mutate(draft) {
            draft.channels ??= {};
            draft.channels["claw-messenger"] = {
              ...(draft.channels["claw-messenger"] as Record<string, unknown> ?? {}),
              preferredService: service,
            };
          },
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ ok: true, preferredService: service }) }],
        };
      },
    });

    api.registerTool({
      name: "claw_messenger_create_group",
      label: "Create iMessage/RCS/SMS Group",
      description:
        "Create a new group chat and send the first message. Pass an array of E.164 phone numbers (at least 2) and the initial message text. Returns the chatId to use for future messages to this group.",
      parameters: Type.Object({
        to: Type.Array(Type.String(), {
          description: "Array of E.164 phone numbers (e.g. [\"+12125551234\", \"+14155559876\"])",
          minItems: 2,
        }),
        text: Type.String({ description: "The initial message to send to the group" }),
      }),
      async execute(_toolCallId: string, params: unknown) {
        const { to, text } = params as { to: string[]; text: string };
        try {
          const result = await createGroup(to, text);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
          };
        } catch (err: any) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: err.message }) }],
          };
        }
      },
    });

    api.registerTool({
      name: "claw_messenger_diagnose",
      label: "Claw Messenger Diagnostics",
      description:
        "Generate a diagnostic report of recent connection issues, errors, and plugin state. " +
        "Optionally submits the report to the Claw Messenger server for support analysis.",
      parameters: Type.Object({
        submit: Type.Boolean({
          description: "If true, submit the report to the server for the Claw Messenger team to review",
          default: false,
        }),
      }),
      async execute(_toolCallId: string, params: unknown) {
        const { submit } = params as { submit: boolean };
        const status = getConnectionStatus();
        const ws = getWsClient(status.accountId);
        const diagnostics = ws?.getDiagnostics() ?? { errors: [], connectionLog: [] };

        const report = {
          plugin_version: "0.1.19",
          node_version: process.version,
          connected: status.connected,
          server_url: status.serverUrl,
          preferred_service: status.preferredService,
          errors: diagnostics.errors,
          connection_log: diagnostics.connectionLog,
        };

        let submitted = false;
        if (submit && status.connected) {
          try {
            const runtime = getRuntime();
            const cfg = runtime.config.current();
            const account = (cfg.channels?.["claw-messenger"] ?? {}) as Record<string, unknown>;
            const apiKey = (account.apiKey as string) ?? "";
            const serverUrl = (account.serverUrl as string) ?? "https://claw-messenger.onrender.com";

            const baseUrl = serverUrl.replace("wss://", "https://").replace("ws://", "http://").replace(/\/ws\/?$/, "");
            const resp = await fetch(`${baseUrl}/api/diagnostics`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${apiKey}`,
              },
              body: JSON.stringify({
                plugin_version: report.plugin_version,
                node_version: report.node_version,
                errors: report.errors,
                connection_log: report.connection_log,
                metadata: { connected: report.connected, server_url: report.server_url },
              }),
            });
            submitted = resp.ok;
          } catch {
            // Submission is best-effort
          }
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({ ...report, submitted_to_server: submitted }, null, 2),
          }],
        };
      },
    });

    // -- Auto-Reply Commands --

    api.registerCommand({
      name: "cm-status",
      label: "Claw Messenger Status",
      description: "Show claw-messenger connection state, server URL, and preferred service",
      acceptsArgs: false,
      async handler() {
        const s = getConnectionStatus();
        return {
          text: [
            `Connected: ${s.connected ? "yes" : "no"}`,
            `Server: ${s.serverUrl}`,
            `Preferred Service: ${s.preferredService}`,
            `Account: ${s.accountId}`,
          ].join("\n"),
        };
      },
    });

    api.registerCommand({
      name: "cm-switch",
      label: "Switch Messaging Service",
      description: "Switch the preferred messaging service (iMessage, RCS, SMS)",
      acceptsArgs: true,
      async handler(ctx: { args?: string }) {
        const arg = ctx.args?.trim();
        if (!arg) {
          return { text: `Usage: /cm-switch <service>\nValid services: ${VALID_SERVICES.join(", ")}` };
        }
        const match = VALID_SERVICES.find((s) => s.toLowerCase() === arg.toLowerCase());
        if (!match) {
          return { text: `Invalid service "${arg}". Must be one of: ${VALID_SERVICES.join(", ")}` };
        }
        const runtime = getRuntime();
        await runtime.config.mutateConfigFile({
          afterWrite: { mode: "auto" },
          mutate(draft) {
            draft.channels ??= {};
            draft.channels["claw-messenger"] = {
              ...(draft.channels["claw-messenger"] as Record<string, unknown> ?? {}),
              preferredService: match,
            };
          },
        });
        return { text: `Preferred service switched to ${match}` };
      },
    });
  },
};

export default plugin;
