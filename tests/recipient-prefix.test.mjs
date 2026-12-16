import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDirectTarget } from "../dist/outbound/send.js";

test("channel prefixes come off phone numbers and email addresses", () => {
  assert.equal(normalizeDirectTarget("+15555550123"), "+15555550123");
  assert.equal(normalizeDirectTarget("claw-messenger:+15555550123"), "+15555550123");
  assert.equal(normalizeDirectTarget("claw-messenger:old-name: +15555550123"), "+15555550123");
  assert.equal(normalizeDirectTarget("old-name:person@example.com"), "person@example.com");
});

test("chat ids keep their own colons", () => {
  assert.equal(normalizeDirectTarget("claw-messenger:chat:abc"), "chat:abc");
  assert.equal(normalizeDirectTarget("7f0c2a1e-chat"), "7f0c2a1e-chat");
});
