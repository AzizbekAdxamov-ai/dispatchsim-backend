-- 079: which channel a broker message was said on.
--
-- 'chat' is typed text (everything before this migration). 'call' is a line
-- spoken on a phone call: stored so the broker remembers it in the next
-- message, but never returned to the chat screen. A finished call leaves ONE
-- visible row in the thread, kind 'call_log' ("Phone call · 3:12"); it is not
-- talk, costs no provider request (provider_requests = 0) and is filtered out
-- of every fact reader.
ALTER TABLE broker_messages ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'chat';

ALTER TABLE broker_messages DROP CONSTRAINT IF EXISTS messages_channel;
ALTER TABLE broker_messages
  ADD CONSTRAINT messages_channel CHECK (channel IN ('chat', 'call'));

ALTER TABLE broker_messages DROP CONSTRAINT IF EXISTS messages_kind;
ALTER TABLE broker_messages
  ADD CONSTRAINT messages_kind CHECK (kind IN ('text', 'rate_con', 'call_log'));

CREATE INDEX IF NOT EXISTS idx_broker_messages_channel
  ON broker_messages (conversation_id, channel, deliver_at);
