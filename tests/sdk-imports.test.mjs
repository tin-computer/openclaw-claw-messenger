import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sendText } from "../dist/outbound/send.js";

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
  }));
  return files.flat();
}

test("published build uses only focused OpenClaw SDK subpaths", async () => {
  const files = await listFiles(fileURLToPath(new URL("../dist", import.meta.url)));
  const violations = [];

  for (const file of files) {
    const contents = await readFile(file, "utf8");
    if (contents.includes('"openclaw/plugin-sdk"') || contents.includes("openclaw/plugin-sdk/compat")) {
      violations.push(path.relative(process.cwd(), file));
    }
  }

  assert.deepEqual(violations, []);
});

test("focused account-resolution import preserves outbound sends", async () => {
  const requests = [];
  const ws = {
    async request(payload) {
      requests.push(payload);
      return {
        ok: true,
        messageId: "message-1",
        chatId: "chat-1",
        status: "accepted",
      };
    },
  };

  const result = await sendText(ws, "+1 (415) 555-1234", "hello", "iMessage");

  assert.deepEqual(requests, [{
    type: "send",
    to: "+14155551234",
    parts: [{ type: "text", value: "hello" }],
    service: "iMessage",
  }]);
  assert.deepEqual(result, {
    messageId: "message-1",
    chatId: "chat-1",
    status: "accepted",
    requestedService: undefined,
    selectedService: undefined,
    fallbackAllowed: undefined,
    fallbackReason: undefined,
    deliveryStage: undefined,
    errorCode: undefined,
    retryable: undefined,
    setupProof: undefined,
  });
});
