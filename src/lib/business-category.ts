import catalogueFile from '@/data/google-business-categories/en-GB.json'
import {
  BUSINESS_CATEGORY_SEARCH_MIN,
  FEATURED_BUSINESS_CATEGORIES,
} from '@/lib/business-category-featured'

export type BusinessCategory = {
  id: string
  name: string
}

export const BUSINESS_CATEGORY_VERSION = catalogueFile.version
export const BUSINESS_CATEGORY_LOCALE = catalogueFile.locale

const UNKNOWN_CATEGORY_MESSAGE = 'Choose a category from the Google Business Profile list.'
const SEARCH_TOO_SHORT_MESSAGE = `Type at least ${BUSINESS_CATEGORY_SEARCH_MIN} characters to search categories.`

const categories: BusinessCategory[] = catalogueFile.categories.map((row) => ({
  id: row.id,
  name: row.name,
}))

const byId = new Map(categories.map((row) => [row.id, row]))

export function listBusinessCategories(): readonly BusinessCategory[] {
  return categories
}

/** Canonical category for an id. The display name always comes from the bundled list. */
export function resolveBusinessCategoryId(
  id: unknown,
): { ok: true; category: BusinessCategory } | { ok: false; message: string } {
  if (typeof id !== 'string') {
    return { ok: false, message: UNKNOWN_CATEGORY_MESSAGE }
  }
  const found = byId.get(id.trim())
  if (!found) {
    return { ok: false, message: UNKNOWN_CATEGORY_MESSAGE }
  }
  return { ok: true, category: { id: found.id, name: found.name } }
}

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/**
 * Filter the bundled list. Fewer than 3 characters returns no rows, so a
 * caller cannot dump or invent a category by typing.
 */
export function searchBusinessCategories(
  query: string,
  limit = 20,
): { ok: true; categories: BusinessCategory[] } | { ok: false; message: string } {
  const foldedQuery = fold(query).trim().replace(/\s+/g, ' ').slice(0, 80)
  if (foldedQuery.length < BUSINESS_CATEGORY_SEARCH_MIN) {
    return { ok: false, message: SEARCH_TOO_SHORT_MESSAGE }
  }
  const capped = Math.min(Math.max(limit, 1), 20)
  const ranked: { score: number; category: BusinessCategory }[] = []
  for (const category of categories) {
    const name = fold(category.name)
    const id = fold(category.id)
    let score = 4
    if (name.startsWith(foldedQuery)) score = 0
    else if (name.split(' ').some((part) => part.startsWith(foldedQuery))) score = 1
    else if (name.includes(foldedQuery)) score = 2
    else if (id.includes(foldedQuery)) score = 3
    if (score < 4) ranked.push({ score, category })
  }
  ranked.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score
    const byName = a.category.name.localeCompare(b.category.name, 'en-GB')
    if (byName !== 0) return byName
    return a.category.id.localeCompare(b.category.id)
  })
  return {
    ok: true,
    categories: ranked.slice(0, capped).map((row) => ({ id: row.category.id, name: row.category.name })),
  }
}

export function featuredBusinessCategories(): BusinessCategory[] {
  return FEATURED_BUSINESS_CATEGORIES.map((row) => {
    const resolved = resolveBusinessCategoryId(row.id)
    if (!resolved.ok || resolved.category.name !== row.name) {
      throw new Error(`Featured category ${row.id} does not match the bundled en-GB list.`)
    }
    return resolved.category
  })
}

/** One sentence for the receptionist prompt. Empty when the tenant has no category. */
export function businessCategoryPromptLine(name: string | null | undefined): string {
  const cleaned = (name || '').replace(/[\r\n\t]+/g, ' ').trim()
  if (!cleaned) return ''
  return `Google lists this business as "${cleaned}".`
}
