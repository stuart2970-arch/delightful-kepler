# Google Business Profile categories (en-GB)

`en-GB.json` is the catalogue StyleFlo uses for the business category on a tenant. Each row is:

- `id`: Google's stable category id, for example `gcid:hair_salon` (the same id as `categories/gcid:hair_salon` in the Business Information API)
- `name`: the en-GB display name shown in the UK category picker

Google does not publish this list on an unauthenticated API. `categories.list` needs a Google Business Profile OAuth token.

## How this file was built (4 December 2026)

1. **en-GB display names.** Taken from the English (UK) dataset published by [Localranker](https://localranker.tech/en/google-business-profile-categories/) (the `en-GB` set in their category tool). Those strings are the labels Google shows in the UK, including `Hairdresser` for `gcid:hair_salon` and `Physiotherapist` for `gcid:physiotherapist`.
2. **Available in the UK.** A row is kept only when [Jepto's category file](https://github.com/jepto/google-business-profile-categories) (`data/categories.csv`, refreshed from Google's Business Information API on 31 October 2026) lists `GB` in `regions`. Jepto's English names are not used, because that file is not en-GB.
3. Rows with an en-GB name that Jepto does not offer in GB, and GB categories with no en-GB name in the Localranker set, were left out.

`version` in the JSON is `2026-12-04`. The sign-up dropdown in `src/lib/business-category-featured.ts` is a short subset. Search uses the whole file via `GET /api/business-categories?q=`.

The database table `google_business_profile_categories` is a copy of this file, loaded by `supabase/migrations/20261204160000_gbp_business_category.sql`. `handle_new_user` accepts a category id only when that table has the row, and stores the table's display name.

## Refresh

Do this in a **new** migration. Do not edit `20261204160000_gbp_business_category.sql`.

1. Call Google's Business Information API `categories.list` with `regionCode=GB` and `languageCode=en-GB` (OAuth scope `https://www.googleapis.com/auth/business.manage`), paging until the list is complete. There is no public unauthenticated endpoint.
2. If you cannot call the API, refresh the two sources above and intersect them the same way: en-GB display name, and the id must be offered in GB.
3. Replace `en-GB.json`. Keep `id` prefixed with `gcid:` and bump `version` to the refresh date.
4. Check the featured names in `src/lib/business-category-featured.ts` still match. The unit test fails when they do not.
5. Rebuild the seed and put it in a new migration that also replaces `handle_new_user` only if that function has changed since the previous migration:

```bash
node scripts/build-gbp-category-seed.mjs
```

6. Apply the migration locally with `npx supabase db reset` (local CLI only). Do not push it to the live project from a developer machine.
