const MOCK_TOKEN_PREFIXES = ['mock_', 'mock']

function isMockOAuthToken(token: string | null | undefined): boolean {
  const value = (token || '').trim()
  if (!value) return true
  const lower = value.toLowerCase()
  return MOCK_TOKEN_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

export async function revokeGoogleOAuthToken(token: string): Promise<void> {
  if (isMockOAuthToken(token)) return
  const body = new URLSearchParams({ token })
  const res = await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Google token revoke failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ''}`)
  }
}

/**
 * Revoke Microsoft calendar tokens via Graph revokeSignInSessions when possible.
 */
export async function revokeMicrosoftOAuthTokens(input: {
  refreshToken?: string | null
  accessToken?: string | null
  tenantId: string
}): Promise<void> {
  const refresh = (input.refreshToken || '').trim()
  const access = (input.accessToken || '').trim()
  if (isMockOAuthToken(refresh) && isMockOAuthToken(access)) return

  let bearer = access
  if (!bearer || isMockOAuthToken(bearer)) {
    const clientId = (process.env.MICROSOFT_CLIENT_ID || process.env.AZURE_CLIENT_ID || '').trim()
    const clientSecret = (process.env.MICROSOFT_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET || '').trim()
    if (!refresh || !clientId || !clientSecret || isMockOAuthToken(refresh)) {
      return
    }
    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refresh,
      grant_type: 'refresh_token',
      scope: 'https://graph.microsoft.com/Calendars.ReadWrite offline_access',
    })
    const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    })
    if (!tokenRes.ok) {
      const text = await tokenRes.text().catch(() => '')
      throw new Error(`Microsoft token refresh before revoke failed (${tokenRes.status})${text ? `: ${text.slice(0, 200)}` : ''}`)
    }
    const data = (await tokenRes.json()) as { access_token?: string }
    bearer = (data.access_token || '').trim()
  }

  if (!bearer || isMockOAuthToken(bearer)) return

  const graphRes = await fetch('https://graph.microsoft.com/v1.0/me/revokeSignInSessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}` },
  })
  if (!graphRes.ok) {
    const text = await graphRes.text().catch(() => '')
    throw new Error(`Microsoft revokeSignInSessions failed (${graphRes.status})${text ? `: ${text.slice(0, 200)}` : ''}`)
  }
}