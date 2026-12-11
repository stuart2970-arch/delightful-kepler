-- STYL-461: SMS inbound conversations use channel = 'sms'

ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_channel_check;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_channel_check
  CHECK (channel IN ('web_chat', 'web_voice', 'phone', 'sms'));