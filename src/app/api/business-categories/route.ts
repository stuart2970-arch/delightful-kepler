import { NextRequest, NextResponse } from 'next/server'
import { searchBusinessCategories } from '@/lib/business-category'

export const dynamic = 'force-dynamic'

/**
 * Search the bundled Google Business Profile categories.
 * The full list is not returned. A query shorter than 3 characters is rejected.
 */
export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get('q') || ''
  const result = searchBusinessCategories(query)
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: 400 })
  }
  return NextResponse.json(
    { categories: result.categories },
    { headers: { 'Cache-Control': 'public, max-age=300' } },
  )
}
