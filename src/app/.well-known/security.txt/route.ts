import { NextResponse } from 'next/server';
import { buildSecurityTxtBody } from '@/lib/security/security-headers';

/** STYL-352: RFC 9116 security contact file. */
export const dynamic = 'force-static';

export async function GET() {
  const body = buildSecurityTxtBody();
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}