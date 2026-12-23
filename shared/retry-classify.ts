export type RetryClass = "retryable" | "deterministic";
const DETERMINISTIC = /(selector|not found|no element|strict mode violation|invalid|validation|unauthorized|forbidden|login did not complete|assertion|assert|otp|verification)/i;
const TRANSIENT = /(timeout|timed out|network|econnreset|econnrefused|socket|503|502|429|rate limit|temporar|browser.*closed|target closed|navigation)/i;
export function classifyRunError(message: string): RetryClass {
  if (TRANSIENT.test(message) && !/selector|not found/i.test(message)) return "retryable";
  if (DETERMINISTIC.test(message)) return "deterministic";
  return "retryable";
}
export function isRetryableError(message: string): boolean { return classifyRunError(message) === "retryable"; }
