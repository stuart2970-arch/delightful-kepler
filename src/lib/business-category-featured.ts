/**
 * Short list of Google Business Profile categories offered in the sign-up
 * dropdown. Ids and en-GB names must match src/data/google-business-categories/en-GB.json.
 * The full catalogue stays on the server.
 */
export type FeaturedBusinessCategory = {
  id: string
  name: string
}

export const FEATURED_BUSINESS_CATEGORIES: readonly FeaturedBusinessCategory[] = [
  { id: 'gcid:hair_salon', name: 'Hairdresser' },
  { id: 'gcid:barber_shop', name: 'Barber shop' },
  { id: 'gcid:beauty_salon', name: 'Beauty Salon' },
  { id: 'gcid:nail_salon', name: 'Nail salon' },
  { id: 'gcid:day_spa', name: 'Day spa' },
  { id: 'gcid:medical_spa', name: 'Medical spa' },
  { id: 'gcid:skin_care_clinic', name: 'Skin care clinic' },
  { id: 'gcid:physiotherapist', name: 'Physiotherapist' },
  { id: 'gcid:dental_clinic', name: 'Dental clinic' },
]

export const BUSINESS_CATEGORY_REQUIRED_MESSAGE =
  'Choose a business category from the list before you continue.'

export const BUSINESS_CATEGORY_SEARCH_MIN = 3
