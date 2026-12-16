import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";

import { WebSocketServer } from "ws";

import { WsClient, closeNoticeOf } from "../dist/ws/client.js";

// Render's proxy drops server close frames, so the client only ever sees an
// abnormal close (1006). The server therefore announces the close code in an
// error frame first. These tests reproduce that: announce, then drop the TCP
// connection without a close frame.

async function startServer(onConnection) {
  const wss = new WebSocketServer({ port: 0 });
  await once(wss, "listening");
  wss.on("connection", onConnection);
  return { wss, url: `ws://127.0.0.1:${wss.address().port}` };
}

function waitFor(predicate, timeoutMs = 3000) {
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

test("closeNoticeOf reads only error frames with an integer close_code", () => {
  assert.deepEqual(
    closeNoticeOf({ type: "error", message: "Cancelled", close_code: 4003 }),
    { code: 4003, reason: "Cancelled" },
  );
  assert.equal(closeNoticeOf({ type: "error", message: "Send failed" }), null);
  assert.equal(closeNoticeOf({ type: "message", close_code: 4003 }), null);
  assert.equal(closeNoticeOf({ type: "error", close_code: "4003" }), null);
});

test("announced 4003 stops reconnecting even though the transport closed with 1006", async () => {
  let connections = 0;
  const { wss, url } = await startServer((socket) => {
    connections++;
    socket.send(JSON.stringify({
      type: "error",
      message: "Your Claw Messenger subscription has been cancelled.",
      close_code: 4003,
    }));
    setTimeout(() => socket.terminate(), 20);
  });

  const logs = [];
  const messages = [];
  const client = new WsClient({
    serverUrl: url,
    apiKey: "cm_live_test",
    onMessage: (data) => messages.push(data),
    log: (line) => logs.push(line),
  });

  try {
    client.connect();
    await waitFor(() => logs.some((l) => l.startsWith("Not reconnecting")));
    // Longer than the first backoff (1s) would be, to prove nothing retries.
    await new Promise((r) => setTimeout(r, 1300));

    assert.equal(connections, 1);
    assert.ok(logs.some((l) => l.includes("code=4003, announced by server; transport code=1006")));
    assert.ok(logs.some((l) => l.includes("Not reconnecting (code=4003: Your Claw Messenger subscription has been cancelled.)")));
    // The channel still receives the frame, so it logs the reason.
    assert.equal(messages.length, 1);
    const evicted = client.getDiagnostics().errors.find((e) => e.type === "evicted");
    assert.equal(evicted?.code, 4003);
  } finally {
    client.stop();
    wss.close();
  }
});

test("an unannounced drop still reconnects", async () => {
  let connections = 0;
  const { wss, url } = await startServer((socket) => {
    connections++;
    if (connections === 1) setTimeout(() => socket.terminate(), 20);
  });

  const logs = [];
  const client = new WsClient({
    serverUrl: url,
    apiKey: "cm_live_test",
    onMessage: () => {},
    log: (line) => logs.push(line),
  });

  try {
    client.connect();
    await waitFor(() => connections === 2, 3000);
    assert.ok(logs.some((l) => l === "Disconnected (code=1006)"));
    assert.ok(!logs.some((l) => l.startsWith("Not reconnecting")));
  } finally {
    client.stop();
    wss.close();
  }
});
