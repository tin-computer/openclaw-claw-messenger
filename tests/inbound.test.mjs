import assert from "node:assert/strict";
import test from "node:test";

import {
  isInboundMessageEvent,
  normalizeInboundMessage,
  validateInboundRoute,
} from "../dist/inbound.js";
import { handleInboundMessage } from "../dist/channel.js";
import { setRuntime } from "../dist/runtime.js";

test("only message events enter inbound message handling", () => {
  assert.equal(isInboundMessageEvent({ type: "message" }), true);
  assert.equal(isInboundMessageEvent({ type: "reaction" }), false);
  assert.equal(isInboundMessageEvent({ type: "status" }), false);
  assert.equal(isInboundMessageEvent({ type: "typing" }), false);
});

test("drops inbound messages without a sender before routing", () => {
  assert.deepEqual(normalizeInboundMessage({ type: "message", text: "hello" }), {
    ok: false,
    reason: "missing sender",
  });
});

test("drops group messages without a chatId before routing", () => {
  assert.deepEqual(normalizeInboundMessage({
    type: "message",
    from: "+15551234567",
    isGroup: true,
    text: "hello group",
  }), {
    ok: false,
    reason: "missing group chatId",
  });
});

test("normalizes valid direct inbound messages", () => {
  assert.deepEqual(normalizeInboundMessage({
    type: "message",
    from: " +15551234567 ",
    text: "hello",
    messageId: " msg-1 ",
    participants: [" +15550000001 ", "", null],
    attachments: [
      { url: " https://example.com/a.jpg ", mimeType: " image/jpeg " },
      { url: "" },
      null,
    ],
  }), {
    ok: true,
    message: {
      from: "+15551234567",
      text: "hello",
      messageId: "msg-1",
      attachments: [{ url: "https://example.com/a.jpg", mimeType: "image/jpeg" }],
      isGroup: false,
      chatId: "",
      participants: ["+15550000001"],
    },
  });
});

test("drops missing or sessionless routes before session helpers", () => {
  assert.deepEqual(validateInboundRoute(undefined), {
    ok: false,
    reason: "missing route",
  });
  assert.deepEqual(validateInboundRoute({ accountId: "default" }), {
    ok: false,
    reason: "missing route sessionKey",
  });
  assert.deepEqual(validateInboundRoute({ sessionKey: "   " }), {
    ok: false,
    reason: "missing route sessionKey",
  });
});

test("normalizes valid routes", () => {
  assert.deepEqual(validateInboundRoute({
    sessionKey: " session-1 ",
    accountId: " default ",
    agentId: "agent-1",
  }), {
    ok: true,
    route: {
      sessionKey: "session-1",
      accountId: "default",
      agentId: "agent-1",
    },
  });
});

test("passes one session object and continues inbound dispatch", async () => {
  const routeSessionKey = "agent:main:claw-messenger:dm:+15551234567";
  const storePath = "/tmp/openclaw-sessions.json";
  const readCalls = [];
  const dispatchedContexts = [];

  setRuntime({
    config: {
      current: () => ({ session: { store: "sessions" } }),
    },
    channel: {
      routing: {
        resolveAgentRoute: () => ({
          sessionKey: routeSessionKey,
          accountId: "default",
          agentId: "main",
        }),
      },
      media: {},
      session: {
        resolveStorePath: () => storePath,
        readSessionUpdatedAt: (...args) => {
          readCalls.push(args);
          return 123;
        },
        recordSessionMetaFromInbound: async () => {},
      },
      reply: {
        resolveEnvelopeFormatOptions: () => ({}),
        formatAgentEnvelope: ({ body, previousTimestamp }) => `${previousTimestamp}:${body}`,
        finalizeInboundContext: (ctx) => ctx,
        resolveEffectiveMessagesConfig: () => ({ responsePrefix: "" }),
        dispatchReplyWithBufferedBlockDispatcher: async ({ ctx }) => {
          dispatchedContexts.push(ctx);
        },
      },
    },
  });

  await handleInboundMessage(
    {
      type: "message",
      from: "+15551234567",
      text: "hello",
      messageId: "msg-1",
    },
    "default",
    {
      accountId: "default",
      enabled: true,
      apiKey: "cm_live_test",
      serverUrl: "wss://example.invalid",
      preferredService: "iMessage",
      config: {},
    },
    { log: {} },
  );

  assert.deepEqual(readCalls, [[{ storePath, sessionKey: routeSessionKey }]]);
  assert.equal(dispatchedContexts.length, 1);
  assert.equal(dispatchedContexts[0].SessionKey, routeSessionKey);
  assert.equal(dispatchedContexts[0].RawBody, "hello");
});

test("sends read and typing frames before OpenClaw 2 reply dispatch", async () => {
  const events = [];

  setRuntime({
    config: {
      current: () => ({ session: { store: "sessions" } }),
    },
    channel: {
      routing: {
        resolveAgentRoute: () => ({
          sessionKey: "agent:main:claw-messenger:dm:+15551234567",
          accountId: "default",
          agentId: "main",
        }),
      },
      media: {},
      session: {
        resolveStorePath: () => "/tmp/openclaw-sessions.json",
        readSessionUpdatedAt: () => null,
        recordSessionMetaFromInbound: async () => {},
      },
      reply: {
        resolveEnvelopeFormatOptions: () => ({}),
        formatAgentEnvelope: ({ body }) => body,
        finalizeInboundContext: (ctx) => ctx,
        resolveEffectiveMessagesConfig: () => ({ responsePrefix: "" }),
        dispatchReplyWithBufferedBlockDispatcher: async () => {
          events.push("dispatch");
        },
      },
    },
  });

  await handleInboundMessage(
    {
      type: "message",
      from: "+15551234567",
      text: "hello from OpenClaw 2",
      messageId: "msg-openclaw-2",
    },
    "default",
    {
      accountId: "default",
      enabled: true,
      apiKey: "cm_live_test",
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
    "dispatch",
    "typing.stop",
  ]);
});
