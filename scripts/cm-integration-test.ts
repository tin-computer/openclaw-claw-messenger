#!/usr/bin/env npx tsx
/**
 * Integration test for Claw Messenger message flow.
 *
 * Tests the full path: WebSocket connect → send DM → receive response.
 * Requires a live server and valid API key.
 *
 * Usage:
 *   CM_API_KEY=cm_live_xxx npx tsx scripts/cm-integration-test.ts [server_url]
 *
 * Exit codes:
 *   0 = all tests passed
 *   1 = one or more tests failed
 */

const API_KEY = process.env.CM_API_KEY;
const SERVER_URL = process.argv[2] ?? process.env.CM_SERVER_URL ?? "wss://claw-messenger.onrender.com";
const TEST_PHONE = process.env.CM_TEST_PHONE ?? "+13144458028";

if (!API_KEY) {
  console.error("CM_API_KEY is required");
  process.exit(1);
}

let passed = 0;
let failed = 0;

function ok(name: string) {
  passed++;
  console.log(`  ✓ ${name}`);
}

function fail(name: string, reason: string) {
  failed++;
  console.error(`  ✗ ${name}: ${reason}`);
}

function buildWsUrl(): string {
  const url = new URL(SERVER_URL);
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "http:") url.protocol = "ws:";
  if (!url.pathname.endsWith("/ws")) {
    url.pathname = url.pathname.replace(/\/$/, "") + "/ws";
  }
  url.searchParams.set("key", API_KEY!);
  return url.toString();
}

async function connect(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(buildWsUrl());
    const timeout = setTimeout(() => { ws.close(); reject(new Error("Connection timeout")); }, 10_000);
    ws.onopen = () => { clearTimeout(timeout); resolve(ws); };
    ws.onerror = () => { clearTimeout(timeout); reject(new Error("Connection failed")); };
  });
}

async function request(ws: WebSocket, msg: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = `test-${Date.now()}`;
  msg.id = id;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Request timeout")), 15_000);
    const handler = (event: MessageEvent) => {
      const data = JSON.parse(String(event.data));
      if (data.id === id) {
        ws.removeEventListener("message", handler);
        clearTimeout(timeout);
        resolve(data);
      }
    };
    ws.addEventListener("message", handler);
    ws.send(JSON.stringify(msg));
  });
}

async function main() {
  console.log("Claw Messenger Integration Tests\n");
  console.log(`Server: ${SERVER_URL}`);
  console.log(`Test phone: ${TEST_PHONE}\n`);

  // Test 1: WebSocket connection
  let ws: WebSocket;
  try {
    ws = await connect();
    ok("WebSocket connects");
  } catch (e: any) {
    fail("WebSocket connects", e.message);
    process.exit(1);
  }

  // Test 2: Ping/pong
  try {
    const pongPromise = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No pong")), 5_000);
      ws.addEventListener("message", function handler(event) {
        const data = JSON.parse(String(event.data));
        if (data.type === "pong") {
          ws.removeEventListener("message", handler);
          clearTimeout(timeout);
          resolve();
        }
      });
    });
    ws.send(JSON.stringify({ type: "ping", id: "ping-test" }));
    await pongPromise;
    ok("Ping returns pong");
  } catch (e: any) {
    fail("Ping returns pong", e.message);
  }

  // Test 3: Send DM
  try {
    const resp = await request(ws, {
      type: "send",
      to: TEST_PHONE,
      parts: [{ type: "text", value: `Integration test ${new Date().toISOString()}` }],
      service: "iMessage",
    });
    if (resp.ok) {
      ok(`Send DM (messageId: ${resp.messageId})`);
    } else {
      fail("Send DM", String(resp.error));
    }
  } catch (e: any) {
    fail("Send DM", e.message);
  }

  // Test 4: Send with missing 'to' should fail gracefully
  try {
    const resp = await request(ws, {
      type: "send",
      parts: [{ type: "text", value: "should fail" }],
    });
    if (!resp.ok) {
      ok("Missing 'to' returns error");
    } else {
      fail("Missing 'to' returns error", "Expected failure but got ok");
    }
  } catch (e: any) {
    fail("Missing 'to' returns error", e.message);
  }

  // Test 5: Send with empty parts should fail
  try {
    const resp = await request(ws, {
      type: "send",
      to: TEST_PHONE,
      parts: [],
    });
    if (!resp.ok) {
      ok("Empty parts returns error");
    } else {
      fail("Empty parts returns error", "Expected failure but got ok");
    }
  } catch (e: any) {
    fail("Empty parts returns error", e.message);
  }

  // Test 6: Group message with array 'to'
  try {
    const resp = await request(ws, {
      type: "send",
      to: [TEST_PHONE, "+17075820771"],
      parts: [{ type: "text", value: `Group integration test ${new Date().toISOString()}` }],
      service: "iMessage",
    });
    if (resp.ok && resp.chatId) {
      ok(`Group message (chatId: ${resp.chatId})`);
    } else {
      fail("Group message", String(resp.error));
    }
  } catch (e: any) {
    fail("Group message", e.message);
  }

  ws.close();

  // Summary
  console.log(`\n${passed + failed} tests, ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
