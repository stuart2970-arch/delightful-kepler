/**
 * Predicted LTV for Foundation trial / registration events (STYL-450).
 */
export function getFoundationPredictedLtv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.NEXT_PUBLIC_FOUNDATION_MONTHLY_PRICE || '').trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 9.99;
}