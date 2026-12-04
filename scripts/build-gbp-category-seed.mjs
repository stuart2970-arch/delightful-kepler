#!/usr/bin/env node
/**
 * Print an idempotent SQL seed for google_business_profile_categories
 * from src/data/google-business-categories/en-GB.json.
 * Paste the output into a NEW migration. Do not edit an applied migration.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'src/data/google-business-categories/en-GB.json')
const data = JSON.parse(readFileSync(file, 'utf8'))

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

const rows = data.categories
if (!Array.isArray(rows) || rows.length === 0) {
  throw new Error('Category file has no categories')
}

const batchSize = 400
for (let index = 0; index < rows.length; index += batchSize) {
  const values = rows.slice(index, index + batchSize).map((row) => {
    if (!/^gcid:[a-z0-9_]+$/.test(row.id) || typeof row.name !== 'string' || !row.name.trim()) {
      throw new Error(`Invalid category row ${JSON.stringify(row)}`)
    }
    return `  (${sqlString(row.id)}, ${sqlString(row.name)}, 'en-GB')`
  })
  process.stdout.write(
    'INSERT INTO public.google_business_profile_categories (id, display_name, locale)\n' +
      'VALUES\n' +
      values.join(',\n') +
      '\nON CONFLICT (id) DO UPDATE\n' +
      'SET display_name = EXCLUDED.display_name,\n' +
      '    locale = EXCLUDED.locale;\n\n',
  )
}
