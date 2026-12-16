import assert from "node:assert/strict";

import {
  formatAgentEnvelope,
  resolveEnvelopeFormatOptions,
} from "openclaw/plugin-sdk/channel-inbound";
import { handleInboundMessage } from "@emotion-machine/claw-messenger/dist/channel.js";
import { setRuntime } from "@emotion-machine/claw-messenger/dist/runtime.js";

const events = [];
const sessionKey = "agent:main:claw-messenger:dm:+15551234567";

setRuntime({
  version: "2026.8.1",
  config: {
    current: () => ({ session: { store: "sessions" } }),
  },
  channel: {
    routing: {
      resolveAgentRoute: () => ({
        sessionKey,
        accountId: "default",
        agentId: "main",
      }),
    },
    media: {},
    session: {
      resolveStorePath: () => "/tmp/openclaw-2-inbound-proof.json",
      readSessionUpdatedAt: () => null,
      recordSessionMetaFromInbound: async () => {},
    },
    reply: {
      resolveEnvelopeFormatOptions,
      formatAgentEnvelope,
      finalizeInboundContext: (ctx) => ctx,
      resolveEffectiveMessagesConfig: () => ({ responsePrefix: "" }),
      dispatchReplyWithBufferedBlockDispatcher: async ({ ctx }) => {
        assert.equal(ctx.SessionKey, sessionKey);
        assert.equal(ctx.RawBody, "OpenClaw 2 inbound proof");
        events.push("reply.dispatch");
      },
    },
  },
});

await handleInboundMessage(
  {
    type: "message",
    from: "+15551234567",
    text: "OpenClaw 2 inbound proof",
    messageId: "msg-openclaw-2-proof",
  },
  "default",
  {
    accountId: "default",
    enabled: true,
    apiKey: "cm_live_proof",
    serverUrl: "wss://example.invalid",
    preferredService: "iMessage",
    config: {},
  },
  { log: {} },
  {
    send(frame) {
      events.push(frame.type);
    },
  },
);

assert.deepEqual(events, [
  "read",
  "typing.start",
  "reply.dispatch",
  "typing.stop",
]);

console.log(JSON.stringify({
  host: "openclaw@2026.8.1",
  inboundHandled: true,
  events,
}));
