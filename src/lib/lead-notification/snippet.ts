const MAX_SNIPPET_CHARS = 240

function firstCustomerVoiceLine(voiceTranscript: string): string | null {
  const lines = voiceTranscript.split('\n').map((line) => line.trim()).filter(Boolean)
  for (const line of lines) {
    if (/^(user|customer):/i.test(line)) {
      const spoken = line.replace(/^(user|customer):\s*/i, '').trim()
      if (spoken) return spoken.slice(0, MAX_SNIPPET_CHARS)
    }
  }
  return null
}

export function buildPrimaryEnquirySnippet(options: {
  firstUserMessage: string | null | undefined
  voiceTranscript?: string
  newContactInfo?: string
  channelType: 'chat' | 'voice' | 'openclaw'
  isVoiceCall?: boolean
}): string {
  const fromUser = (options.firstUserMessage || '').trim()
  if (fromUser) return fromUser.slice(0, MAX_SNIPPET_CHARS)

  if (options.voiceTranscript) {
    const fromVoice = firstCustomerVoiceLine(options.voiceTranscript)
    if (fromVoice) return fromVoice
    if (options.channelType === 'voice' || options.isVoiceCall) {
      return 'Customer initiated a voice call'
    }
  }

  const contact = (options.newContactInfo || '').trim()
  if (contact && contact.length <= MAX_SNIPPET_CHARS) return contact

  return 'Customer initiated contact with the chatbot'
}