import { handleInboundPost, type InboundMinuteSources } from '@/lib/telephony/inbound-flow';

export { handleInboundPost, type InboundMinuteSources };

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleInboundPost(request);
}