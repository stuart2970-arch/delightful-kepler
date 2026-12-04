import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import {
  businessCategoryPromptLine,
  resolveBusinessCategoryId,
  searchBusinessCategories,
} from '@/lib/business-category'
import { FEATURED_BUSINESS_CATEGORIES } from '@/lib/business-category-featured'
import catalogue from '@/data/google-business-categories/en-GB.json'

const root = process.cwd()
const MIGRATION = 'supabase/migrations/20261204160000_gbp_business_category.sql'
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const GLOBEX = '10000000-0000-0000-0000-000000000002'

test.describe('Google business category validation', () => {
  test('featured categories match the bundled en-GB names', () => {
    for (const featured of FEATURED_BUSINESS_CATEGORIES) {
      const resolved = resolveBusinessCategoryId(featured.id)
      expect(resolved.ok).toBe(true)
      if (resolved.ok) expect(resolved.category.name).toBe(featured.name)
    }
    expect(resolveBusinessCategoryId('gcid:hair_salon')).toEqual({
      ok: true,
      category: { id: 'gcid:hair_salon', name: 'Hairdresser' },
    })
    expect(resolveBusinessCategoryId('gcid:physiotherapist')).toEqual({
      ok: true,
      category: { id: 'gcid:physiotherapist', name: 'Physiotherapist' },
    })
  })

  test('unknown ids and free text are rejected, and the stored name is the bundled one', () => {
    expect(resolveBusinessCategoryId('Hairdresser').ok).toBe(false)
    expect(resolveBusinessCategoryId('gcid:not_a_real_category').ok).toBe(false)
    expect(resolveBusinessCategoryId('').ok).toBe(false)
    expect(resolveBusinessCategoryId(' gcid:dental_clinic ').ok).toBe(true)
    const resolved = resolveBusinessCategoryId('gcid:dental_clinic')
    expect(resolved.ok && resolved.category.name).toBe('Dental clinic')
  })

  test('search needs 3 characters and only returns listed categories', () => {
    expect(searchBusinessCategories('de').ok).toBe(false)
    expect(searchBusinessCategories('  d ').ok).toBe(false)
    const found = searchBusinessCategories('den')
    expect(found.ok).toBe(true)
    if (!found.ok) return
    expect(found.categories[0]).toEqual({ id: 'gcid:dental_clinic', name: 'Dental clinic' })
    expect(found.categories.some((row) => row.name === 'den')).toBe(false)
    expect(found.categories.length).toBeLessThanOrEqual(20)
    const none = searchBusinessCategories('qqqqqq')
    expect(none.ok).toBe(true)
    if (none.ok) expect(none.categories).toEqual([])
  })

  test('the receptionist prompt line is empty until a category name exists', () => {
    expect(businessCategoryPromptLine(null)).toBe('')
    expect(businessCategoryPromptLine('  ')).toBe('')
    expect(businessCategoryPromptLine('Hairdresser')).toBe('Google lists this business as "Hairdresser".')
  })

  test('the migration stores nullable columns, seeds the bundled ids, and does not rewrite tenants', () => {
    const sql = readFileSync(join(root, MIGRATION), 'utf8')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS business_category_id text')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS business_category_name text')
    expect(sql).not.toMatch(/business_category_id text\s+CHECK/i)
    expect(sql).not.toMatch(/UPDATE\s+(public\.)?tenants\s+SET/i)
    expect(sql).toContain('google_business_profile_categories')
    expect(sql).toContain("'pending_checkout'")
    expect(sql).toContain('business_category_id_input')
    const ids = new Set([...sql.matchAll(/'(gcid:[a-z0-9_]+)'/g)].map((match) => match[1]))
    const expected = new Set(catalogue.categories.map((row) => row.id))
    expect(ids).toEqual(expected)
    expect(sql).toContain("('gcid:hair_salon', 'Hairdresser', 'en-GB')")
    expect(sql).toContain("('gcid:dental_clinic', 'Dental clinic', 'en-GB')")
  })

  test('handle_new_user copies a known category and ignores an unknown one', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')
    const admin = createClient(supabaseUrl, serviceKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`

    const known = await admin.auth.admin.createUser({
      email: `category-known-${stamp}@test.styleflo.ai`,
      password: 'Password123!',
      email_confirm: true,
      user_metadata: {
        full_name: 'Pat Tester',
        company_name: `Category Known ${stamp}`,
        slug: `category-known-${stamp}`,
        business_category_id: 'gcid:dental_clinic',
        business_category_name: 'Not the stored name',
      },
    })
    const unknown = await admin.auth.admin.createUser({
      email: `category-unknown-${stamp}@test.styleflo.ai`,
      password: 'Password123!',
      email_confirm: true,
      user_metadata: {
        full_name: 'Pat Tester',
        company_name: `Category Unknown ${stamp}`,
        slug: `category-unknown-${stamp}`,
        business_category_id: 'gcid:not_a_real_category',
        business_category_name: 'Invented category',
      },
    })
    const blank = await admin.auth.admin.createUser({
      email: `category-blank-${stamp}@test.styleflo.ai`,
      password: 'Password123!',
      email_confirm: true,
      user_metadata: {
        full_name: 'Pat Tester',
        company_name: `Category Blank ${stamp}`,
        slug: `category-blank-${stamp}`,
      },
    })

    try {
      expect(known.error).toBeNull()
      expect(unknown.error).toBeNull()
      expect(blank.error).toBeNull()

      const read = async (slug: string) => {
        const { data, error } = await admin
          .from('tenants')
          .select('business_category_id, business_category_name, is_active, subscription_status')
          .eq('slug', slug)
          .maybeSingle()
        expect(error).toBeNull()
        return data
      }

      const knownRow = await read(`category-known-${stamp}`)
      expect(knownRow?.business_category_id).toBe('gcid:dental_clinic')
      expect(knownRow?.business_category_name).toBe('Dental clinic')
      expect(knownRow?.is_active).toBe(false)
      expect(knownRow?.subscription_status).toBe('pending_checkout')

      const unknownRow = await read(`category-unknown-${stamp}`)
      expect(unknownRow?.business_category_id).toBeNull()
      expect(unknownRow?.business_category_name).toBeNull()

      const blankRow = await read(`category-blank-${stamp}`)
      expect(blankRow?.business_category_id).toBeNull()
      expect(blankRow?.business_category_name).toBeNull()

      const { data: existing } = await admin
        .from('tenants')
        .select('business_category_id, business_category_name')
        .eq('id', GLOBEX)
        .maybeSingle()
      expect(existing?.business_category_id).toBeNull()
      expect(existing?.business_category_name).toBeNull()
    } finally {
      for (const created of [known, unknown, blank]) {
        if (created.data.user) await admin.auth.admin.deleteUser(created.data.user.id)
      }
      await admin.from('tenants').delete().in('slug', [
        `category-known-${stamp}`,
        `category-unknown-${stamp}`,
        `category-blank-${stamp}`,
      ])
    }
  })
})
