import assert from "node:assert/strict";
import test from "node:test";

import {
  isSingleEmoji,
  reactionFrame,
  sendReaction,
} from "../dist/reactions.js";

const STANDARD_REACTIONS = [
  ["❤️", "love"],
  ["👍", "like"],
  ["👎", "dislike"],
  ["😂", "laugh"],
  ["‼️", "emphasize"],
  ["❓", "question"],
];

test("all six standard reactions keep their tapback types", () => {
  for (const [emoji, reactionType] of STANDARD_REACTIONS) {
    for (const remove of [false, true]) {
      assert.deepEqual(reactionFrame("message-1", emoji, remove), {
        type: "reaction",
        messageId: "message-1",
        reactionType,
        remove,
      });
    }
  }
});

test("existing standard reaction aliases remain standard tapbacks", () => {
  for (const [emoji, reactionType] of [
    ["😍", "love"],
    ["👍🏽", "like"],
    ["👎🏽", "dislike"],
    ["🤣", "laugh"],
    ["⚡", "emphasize"],
    ["🤔", "question"],
  ]) {
    assert.equal(reactionFrame("message-1", emoji).reactionType, reactionType);
  }
});

test("eyes is sent as one custom emoji for add and remove", () => {
  assert.deepEqual(reactionFrame("message-1", "👀"), {
    type: "reaction",
    messageId: "message-1",
    reactionType: "custom",
    emoji: "👀",
    remove: false,
  });
  assert.deepEqual(reactionFrame("message-1", "👀", true), {
    type: "reaction",
    messageId: "message-1",
    reactionType: "custom",
    emoji: "👀",
    remove: true,
  });
});

test("one emoji grapheme accepts variants and rejects text or multiple emoji", () => {
  assert.equal(isSingleEmoji("👀"), true);
  assert.equal(isSingleEmoji("👨‍👩‍👧‍👦"), true);
  assert.equal(isSingleEmoji("🇺🇸"), true);
  assert.equal(isSingleEmoji("8️⃣"), true);
  assert.equal(isSingleEmoji("hello"), false);
  assert.equal(isSingleEmoji("👀👀"), false);
});

test("sendReaction waits for explicit server success", async () => {
  const requests = [];
  const ws = {
    async request(frame) {
      requests.push(frame);
      return {
        type: "reaction.result",
        ok: true,
        messageId: frame.messageId,
        reactionType: frame.reactionType,
        emoji: frame.emoji,
        remove: frame.remove,
      };
    },
  };

  const result = await sendReaction(ws, "message-1", "👀", true);

  assert.equal(result.ok, true);
  assert.equal(result.emoji, "👀");
  assert.equal(result.remove, true);
  assert.equal(requests.length, 1);
});

test("sendReaction exposes server validation errors", async () => {
  const ws = {
    async request() {
      return {
        type: "reaction.result",
        ok: false,
        error: "Custom reactions require exactly one Unicode emoji in 'emoji'",
        errorCode: "invalid_reaction",
      };
    },
  };

  await assert.rejects(
    sendReaction(ws, "message-1", "👀"),
    /exactly one Unicode emoji/,
  );
});
