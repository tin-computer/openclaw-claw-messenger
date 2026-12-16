#!/usr/bin/env npx tsx
/**
 * Claw Messenger WebSocket test CLI.
 *
 * Usage:
 *   CM_API_KEY=cm_live_xxx npx tsx scripts/cm-test.ts <command> [args...]
 *
 * Commands:
 *   ping                              Test connection
 *   send <phone> <message>            Send a DM
 *   group <phone1,phone2,...> <msg>   Create a group and send initial message
 *   send-group <chatId> <message>     Send to an existing group
 *   listen [seconds]                  Listen for inbound messages (default: 30s)
 *
 * Environment:
 *   CM_API_KEY      Required. Your claw-messenger API key.
 *   CM_SERVER_URL   Optional. Default: wss://claw-messenger.onrender.com
 */

const API_KEY = process.env.CM_API_KEY;
const SERVER_URL = process.env.CM_SERVER_URL ?? "wss://claw-messenger.onrender.com";

if (!API_KEY) {
  console.error("Error: CM_API_KEY is required");
  console.error("Usage: CM_API_KEY=cm_live_xxx npx tsx scripts/cm-test.ts <command> [args...]");
  process.exit(1);
}

const [command, ...args] = process.argv.slice(2);

if (!command) {
  console.error("Commands: ping, send, group, send-group, listen");
  process.exit(1);
}

// -- WebSocket helpers --

let correlationCounter = 0;
function nextId(): string {
  return `test-${++correlationCounter}-${Date.now()}`;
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

function connect(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const wsUrl = buildWsUrl();
    console.log(`Connecting to ${new URL(wsUrl).origin}...`);
    const ws = new WebSocket(wsUrl);

    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error("Connection timeout (10s)"));
    }, 10_000);

    ws.onopen = () => {
      clearTimeout(timeout);
      console.log("Connected\n");
      resolve(ws);
    };

    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("WebSocket connection failed"));
    };
  });
}

function request(ws: WebSocket, message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = message.id as string ?? nextId();
  message.id = id;

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Request ${id} timed out (30s)`));
    }, 30_000);

    const handler = (event: MessageEvent) => {
      try {
        const data = JSON.parse(String(event.data));
        if (data.id === id) {
          ws.removeEventListener("message", handler);
          clearTimeout(timeout);
          resolve(data);
        }
      } catch {}
    };

    ws.addEventListener("message", handler);
    ws.send(JSON.stringify(message));
    console.log(">>> Sent:", JSON.stringify(message, null, 2));
  });
}

// -- Commands --

async function cmdPing() {
  const ws = await connect();
  const id = nextId();
  ws.send(JSON.stringify({ type: "ping", id }));
  console.log(">>> Sent ping");

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      console.log("No pong received (5s)");
      resolve();
    }, 5_000);

    ws.addEventListener("message", (event) => {
      const data = JSON.parse(String(event.data));
      if (data.type === "pong") {
        clearTimeout(timeout);
        console.log("<<< Pong received - connection is healthy");
        resolve();
      }
    });
  });

  ws.close();
}

async function cmdSend() {
  const [phone, ...messageParts] = args;
  const text = messageParts.join(" ");
  if (!phone || !text) {
    console.error("Usage: send <phone> <message>");
    process.exit(1);
  }

  const ws = await connect();
  const resp = await request(ws, {
    type: "send",
    to: phone,
    parts: [{ type: "text", value: text }],
    service: "iMessage",
  });

  console.log("\n<<< Response:", JSON.stringify(resp, null, 2));
  if (resp.ok) {
    console.log(`\nSent! messageId: ${resp.messageId}`);
  } else {
    console.error(`\nFailed: ${resp.error}`);
  }
  ws.close();
}

async function cmdGroup() {
  const [phonesCsv, ...messageParts] = args;
  const text = messageParts.join(" ");
  if (!phonesCsv || !text) {
    console.error("Usage: group <+1xxx,+1yyy,...> <message>");
    process.exit(1);
  }

  const phones = phonesCsv.split(",").map((p) => p.trim()).filter(Boolean);
  if (phones.length < 2) {
    console.error("Error: Need at least 2 phone numbers for a group");
    process.exit(1);
  }

  console.log(`Creating group with ${phones.length} recipients: ${phones.join(", ")}`);
  console.log(`Message: "${text}"\n`);

  const ws = await connect();
  const resp = await request(ws, {
    type: "send",
    to: phones,
    parts: [{ type: "text", value: text }],
    service: "iMessage",
  });

  console.log("\n<<< Response:", JSON.stringify(resp, null, 2));
  if (resp.ok) {
    console.log(`\nGroup created!`);
    console.log(`  chatId:    ${resp.chatId}`);
    console.log(`  messageId: ${resp.messageId}`);
    console.log(`\nUse this chatId for future messages:`);
    console.log(`  npx tsx scripts/cm-test.ts send-group ${resp.chatId} "follow-up message"`);
  } else {
    console.error(`\nFailed: ${resp.error}`);
  }
  ws.close();
}

async function cmdSendGroup() {
  const [chatId, ...messageParts] = args;
  const text = messageParts.join(" ");
  if (!chatId || !text) {
    console.error("Usage: send-group <chatId> <message>");
    process.exit(1);
  }

  const ws = await connect();
  const resp = await request(ws, {
    type: "send",
    chatId,
    parts: [{ type: "text", value: text }],
    service: "iMessage",
  });

  console.log("\n<<< Response:", JSON.stringify(resp, null, 2));
  if (resp.ok) {
    console.log(`\nSent to group ${chatId}! messageId: ${resp.messageId}`);
  } else {
    console.error(`\nFailed: ${resp.error}`);
  }
  ws.close();
}

async function cmdListen() {
  const seconds = parseInt(args[0] ?? "30", 10);
  console.log(`Listening for ${seconds}s...\n`);

  const ws = await connect();

  ws.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(String(event.data));
      if (data.type === "pong" || data.type === "ping") return;
      const ts = new Date().toLocaleTimeString();
      console.log(`[${ts}] <<< ${data.type}:`, JSON.stringify(data, null, 2));
    } catch {}
  });

  await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  console.log("\nDone listening.");
  ws.close();
}

// -- Dispatch --

async function main() {
  try {
    switch (command) {
      case "ping": await cmdPing(); break;
      case "send": await cmdSend(); break;
      case "group": await cmdGroup(); break;
      case "send-group": await cmdSendGroup(); break;
      case "listen": await cmdListen(); break;
      default:
        console.error(`Unknown command: ${command}`);
        console.error("Commands: ping, send, group, send-group, listen");
        process.exit(1);
    }
  } catch (err: any) {
    console.error(`\nError: ${err.message}`);
    process.exit(1);
  }
  process.exit(0);
}

main();
