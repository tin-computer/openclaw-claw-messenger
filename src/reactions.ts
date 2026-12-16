export type StandardReactionType =
  | "love"
  | "like"
  | "dislike"
  | "laugh"
  | "emphasize"
  | "question";

export type ReactionType = StandardReactionType | "custom";

export interface ReactionResult {
  type: "reaction.result";
  id?: string;
  ok: boolean;
  messageId?: string;
  reactionType?: ReactionType;
  emoji?: string;
  remove?: boolean;
  error?: string;
  errorCode?: string;
  retryable?: boolean;
}

interface ReactionWsClient {
  request(message: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const STANDARD_EMOJI_TO_REACTION: Record<string, StandardReactionType> = {
  "❤": "love",
  "❤️": "love",
  "♥️": "love",
  "🩷": "love",
  "💕": "love",
  "😍": "love",
  "👍": "like",
  "👍🏻": "like",
  "👍🏼": "like",
  "👍🏽": "like",
  "👍🏾": "like",
  "👍🏿": "like",
  "👎": "dislike",
  "👎🏻": "dislike",
  "👎🏼": "dislike",
  "👎🏽": "dislike",
  "👎🏾": "dislike",
  "👎🏿": "dislike",
  "😂": "laugh",
  "🤣": "laugh",
  "😆": "laugh",
  "‼": "emphasize",
  "‼️": "emphasize",
  "❗": "emphasize",
  "❕": "emphasize",
  "⚡": "emphasize",
  "❓": "question",
  "❔": "question",
  "🤔": "question",
};

export function isSingleEmoji(value: string): boolean {
  if (!value || value !== value.trim() || value.length > 64) return false;

  const segments = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value),
  );
  if (segments.length !== 1) return false;

  return (
    /\p{Extended_Pictographic}/u.test(value)
    || /^\p{Regional_Indicator}{2}$/u.test(value)
    || /^[#*0-9]\uFE0F?\u20E3$/u.test(value)
  );
}

export function reactionFrame(
  messageId: string,
  rawEmoji: string,
  remove = false,
): Record<string, unknown> {
  const normalizedMessageId = messageId?.trim();
  if (!normalizedMessageId) throw new Error("messageId is required for react action");

  const emoji = rawEmoji?.trim();
  if (!isSingleEmoji(emoji)) {
    throw new Error("emoji must contain exactly one Unicode emoji");
  }

  const standardReaction = STANDARD_EMOJI_TO_REACTION[emoji];
  return {
    type: "reaction",
    messageId: normalizedMessageId,
    reactionType: standardReaction ?? "custom",
    ...(standardReaction ? {} : { emoji }),
    remove,
  };
}

export async function sendReaction(
  ws: ReactionWsClient,
  messageId: string,
  emoji: string,
  remove = false,
): Promise<ReactionResult> {
  const response = await ws.request(reactionFrame(messageId, emoji, remove));

  if (response.type !== "reaction.result") {
    throw new Error("Claw Messenger returned an invalid reaction response");
  }
  if (response.ok !== true) {
    throw new Error(
      typeof response.error === "string" ? response.error : "Reaction request failed",
    );
  }

  return response as unknown as ReactionResult;
}
