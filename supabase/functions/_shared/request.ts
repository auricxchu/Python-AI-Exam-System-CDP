// Cloudflare writes cf-connecting-ip itself, and x-real-ip is overwritten on the way in,
// so a student's computer cannot forge them. x-forwarded-for can be forged: never use it here.
export const clientIp = (request: Request): string | null =>
  request.headers.get("cf-connecting-ip")?.trim() ||
  request.headers.get("x-real-ip")?.trim() ||
  null;

export const cleanText = (value: unknown, maxLength: number): string =>
  typeof value === "string"
    // deno-lint-ignore no-control-regex
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength)
    : "";

export const cleanCount = (value: unknown, max: number): number => {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(0, number)) : 0;
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const fullScoreOf = (report: Record<string, unknown>): number =>
  (Array.isArray(report.questions) ? report.questions : [])
    .reduce((sum: number, question) => sum + (Number(isRecord(question) ? question.points : 0) || 0), 0);
