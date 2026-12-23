const SENSITIVE = /\b(otp|one[-_ ]?time|verification code|auth code|2fa|mfa|password|passwd|passcode|pin code|secret|token|api[-_ ]?key)\b/i;
export function isSensitiveLabel(...parts: (string|undefined)[]): boolean {
  return parts.some((p) => p !== undefined && SENSITIVE.test(p.replace(/_/g, " ")));
}
export function isSensitiveField(f: {key?: string; label?: string; type?: string; secret?: boolean}): boolean {
  return Boolean(f.secret) || f.type === "password" || isSensitiveLabel(f.key, f.label);
}
