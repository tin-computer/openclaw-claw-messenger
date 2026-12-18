import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { WebSocketServer } from "ws";

import { WsClient, isFatalClose } from "../dist/ws/client.js";
import { sendMessage, sendToGroup, sendToNewGroup } from "../dist/outbound/send.js";

async function startServer(onConnection) {
  const wss = new WebSocketServer({ port: 0 });
  await once(wss, "listening");
  wss.on("connection", onConnection);
  return { wss, url: `ws://127.0.0.1:${wss.address().port}` };
}

function waitFor(predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error("timed out"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

test("isFatalClose scopes 1008 to connection-limit/replaced evictions only", () => {
  assert.equal(isFatalClose(4001, "Invalid key"), true);
  assert.equal(isFatalClose(4003, "Inactive"), true);
  assert.equal(isFatalClose(1008, "Connection limit reached"), true);
  assert.equal(isFatalClose(1008, "Replaced by newer connection"), true);
  assert.equal(isFatalClose(1008, "Too many rejected attempts. Retry in 60s."), false);
  assert.equal(isFatalClose(1013, "Try again later"), false);
  assert.equal(isFatalClose(1006, ""), false);
});

test("WsClient reconnects past 50 failed attempts and recovers on attempt 55", async () => {
  let connections = 0;
  let recovered = false;
  const { wss, url } = await startServer((socket) => {
    connections++;
    if (connections < 55) {
      socket.terminate();
      return;
    }
    recovered = true;
    socket.send(JSON.stringify({ type: "pong" }));
  });

  const client = new WsClient({
    serverUrl: url,
    apiKey: "cm_live_test",
    onMessage: () => {},
    baseReconnectDelayMs: 5,
    maxReconnectDelayMs: 5,
  });

  try {
    client.connect();
    await waitFor(() => recovered, 5000);
    assert.equal(connections, 55);
    assert.equal(client.connected, true);
  } finally {
    client.stop();
    wss.close();
  }
});

test("WsClient retries non-eviction 1008 and calls onFatalError on eviction 1008", async () => {
  let rateLimitConns = 0;
  const rateLimitServer = await startServer((socket) => {
    rateLimitConns++;
    if (rateLimitConns === 1) {
      socket.send(
        JSON.stringify({
          type: "error",
          message: "Too many rejected attempts. Retry in 30s.",
          close_code: 1008,
        }),
      );
      setTimeout(() => socket.terminate(), 10);
    }
  });

  const fatalCalls = [];
  const client1 = new WsClient({
    serverUrl: rateLimitServer.url,
    apiKey: "cm_live_test",
    onMessage: () => {},
    onFatalError: (code, reason) => fatalCalls.push({ code, reason }),
    baseReconnectDelayMs: 10,
    maxReconnectDelayMs: 20,
    rateLimitReconnectDelayMs: 20,
  });

  try {
    client1.connect();
    await waitFor(() => rateLimitConns === 2, 3000);
    assert.equal(fatalCalls.length, 0);
  } finally {
    client1.stop();
    rateLimitServer.wss.close();
  }

  const evictionServer = await startServer((socket) => {
    socket.send(
      JSON.stringify({
        type: "error",
        message: "Connection limit reached",
        close_code: 1008,
      }),
    );
    setTimeout(() => socket.terminate(), 10);
  });

  const evictionFatal = [];
  const client2 = new WsClient({
    serverUrl: evictionServer.url,
    apiKey: "cm_live_test",
    onMessage: () => {},
    onFatalError: (code, reason) => evictionFatal.push({ code, reason }),
    baseReconnectDelayMs: 10,
    maxReconnectDelayMs: 20,
  });

  try {
    client2.connect();
    await waitFor(() => evictionFatal.length === 1, 3000);
    assert.equal(evictionFatal[0].code, 1008);
    assert.match(evictionFatal[0].reason, /Connection limit/);
  } finally {
    client2.stop();
    evictionServer.wss.close();
  }
});

test("outbound send helpers preserve upgradeUrl and append billing?upgrade=next for limit errors", async () => {
  const fakeWs = (resp) => ({
    request: async () => resp,
  });

  await assert.rejects(
    () =>
      sendMessage(
        fakeWs({
          ok: false,
          errorCode: "phone_route_limit_reached",
          error: "Contact limit reached on Base plan.",
        }),
        "+15555550123",
        [{ type: "text", value: "hi" }],
      ),
    /https:\/\/www\.clawmessenger\.com\/billing\?upgrade=next/,
  );

  await assert.rejects(
    () =>
      sendToGroup(
        fakeWs({
          ok: false,
          errorCode: "monthly_message_limit_reached",
          error: "Monthly cap reached.",
          upgradeUrl: "https://www.clawmessenger.com/billing?upgrade=next",
        }),
        "chat-1",
        "hi",
      ),
    /https:\/\/www\.clawmessenger\.com\/billing\?upgrade=next/,
  );

  await assert.rejects(
    () =>
      sendToNewGroup(
        fakeWs({
          ok: false,
          error: "Plan limit hit.",
          upgradeUrl: "https://www.clawmessenger.com/billing?upgrade=next",
        }),
        ["+15555550123", "+15555550124"],
        "hi",
      ),
    /https:\/\/www\.clawmessenger\.com\/billing\?upgrade=next/,
  );
});
