export const DEFAULT_ACCOUNT_ID = "default";
export const PAIRING_APPROVED_MESSAGE = "Pairing approved";

export function emptyPluginConfigSchema() {
  return {};
}

export function buildChannelConfigSchema(schema) {
  return schema;
}

export function formatPairingApproveHint(channel) {
  return `Approve ${channel} pairing`;
}

export function normalizeAccountId(accountId) {
  return accountId?.trim() || DEFAULT_ACCOUNT_ID;
}

export function normalizeE164(input) {
  const stripped = input.trim().replace(/[\s\-().]/g, "");
  if (/^\+\d{10,15}$/.test(stripped)) return stripped;
  if (/^\d{10,15}$/.test(stripped)) return `+${stripped}`;
  return null;
}
