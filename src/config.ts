import { z } from "zod";

export const ClawMessengerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  apiKey: z.string().describe("Claw-messenger API key (cm_live_...)"),
  serverUrl: z
    .string()
    .default("wss://claw-messenger.onrender.com")
    .describe("Claw-messenger WebSocket server URL"),
  preferredService: z
    .enum(["iMessage", "RCS", "SMS"])
    .default("iMessage")
    .describe("Preferred delivery service"),
  dmPolicy: z.enum(["open", "pairing", "allowlist"]).default("pairing"),
  allowFrom: z.array(z.string()).optional(),
  groupPolicy: z.enum(["open", "disabled", "allowlist"]).default("open"),
  groupAllowFrom: z.array(z.string()).optional(),
});

export type ClawMessengerConfig = z.infer<typeof ClawMessengerConfigSchema>;
