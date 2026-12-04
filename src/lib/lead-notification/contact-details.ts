export const PLACEHOLDER_EMAILS = new Set(['user@example.com', 'test@example.com', 'example@example.com'])

const PLACEHOLDER_EMAIL_PATTERN = /^(user|test|example|sample|foo|bar)@example\.(com|org|net)$/i

export function normaliseEmail(value: string): string {
  return value.trim().toLowerCase()
}

export function isRealEmail(value: string | null | undefined): boolean {
  if (!value) return false
  const email = normaliseEmail(value)
  if (!email || email.length < 5) return false
  if (PLACEHOLDER_EMAILS.has(email)) return false
  if (PLACEHOLDER_EMAIL_PATTERN.test(email)) return false
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
}

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

export function isRealPhone(value: string | null | undefined, excludeNormalised?: string[]): boolean {
  if (!value) return false
  const trimmed = value.trim()
  if (!trimmed || /not provided yet/i.test(trimmed)) return false
  const digits = digitsOnly(trimmed)
  if (digits.length < 7) return false
  if (excludeNormalised?.length) {
    const excluded = new Set(excludeNormalised.map(digitsOnly).filter(Boolean))
    if (excluded.has(digits)) return false
  }
  return true
}

export interface ExtractedContacts {
  emails: string[]
  phones: string[]
  realEmail: string | null
  realPhone: string | null
}

export function extractContactsFromText(
  text: string,
  options?: { excludePhones?: string[] },
): ExtractedContacts {
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi
  const phoneRegex = /(?:(?:\+|00)\d{1,3}[\s-]*)?(?:\(0\)|\(0\d+\)|0|\(\d+\))?[\s-]*\d{3,4}[\s-]*\d{3,4,5}/g

  const rawEmails = Array.from(new Set(text.match(emailRegex) || []))
  const emails = rawEmails.filter(isRealEmail)
  const rawPhones = text.match(phoneRegex) || []
  const phones = Array.from(
    new Set(
      rawPhones
        .map((p) => p.trim())
        .filter((p) => isRealPhone(p, options?.excludePhones)),
    ),
  )

  return {
    emails,
    phones,
    realEmail: emails[0] || null,
    realPhone: phones[0] || null,
  }
}