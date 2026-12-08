import { checkRateLimit } from '@/lib/chat-session';
import { clientIp } from '@/lib/security/auth-rate-limit';

const DEFAULT_IP_PER_MIN = 30;
const DEFAULT_BOT_PER_MIN = 120;

function limitFrom(raw: string | null | undefined, fallback: number): number {
  if (raw == null || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
}

export function voiceCompletionRateLimits(request: Request): { ipPerMin: number; botPerMin: number } {
  const playwright = process.env.PLAYWRIGHT_TEST === 'true';
  let ipPerMin = limitFrom(process.env.VOICE_COMPLETION_RATE_LIMIT_IP_PER_MIN, playwright ? 10_000 : DEFAULT_IP_PER_MIN);
  let botPerMin = limitFrom(process.env.VOICE_COMPLETION_RATE_LIMIT_BOT_PER_MIN, playwright ? 10_000 : DEFAULT_BOT_PER_MIN);
  if (playwright) {
    const ipHeader = request.headers.get('x-test-voice-completion-rate-limit-ip');
    const botHeader = request.headers.get('x-test-voice-completion-rate-limit-bot');
    if (ipHeader?.trim()) ipPerMin = limitFrom(ipHeader, ipPerMin);
    if (botHeader?.trim()) botPerMin = limitFrom(botHeader, botPerMin);
  }
  return { ipPerMin, botPerMin };
}

export type VoiceCompletionRateLimitResult =
  | { ok: true }
  | { ok: false; status: 429; message: string };

export async function enforceVoiceCompletionRateLimits(
  request: Request,
  chatbotId: string,
): Promise<VoiceCompletionRateLimitResult> {
  const limits = voiceCompletionRateLimits(request);
  const ip = clientIp(request);
  const ipLimit = await checkRateLimit(`rate:voice-llm:ip:${ip}`, limits.ipPerMin, 60);
  if (!ipLimit.allowed) {
    return {
      ok: false,
      status: 429,
      message: 'Too many voice completion requests from this network. Please try again shortly.',
    };
  }
  const botKey = chatbotId?.trim() || 'unknown';
  const botLimit = await checkRateLimit(`rate:voice-llm:bot:${botKey}`, limits.botPerMin, 60);
  if (!botLimit.allowed) {
    return {
      ok: false,
      status: 429,
      message: 'This voice assistant is receiving too many completion requests. Please try again shortly.',
    };
  }
  return { ok: true };
}