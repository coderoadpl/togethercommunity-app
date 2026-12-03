CREATE TABLE buyer_conversations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope text NOT NULL,
  order_id text,
  owner_member_id text,
  owner_contact_id text,
  owner_epoch integer NOT NULL,
  reply_token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  last_entry_at timestamptz NOT NULL,
  redacted_at timestamptz,
  redaction_reason text,
  CONSTRAINT buyer_conversations_tenant_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT buyer_conversations_order_fk FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT buyer_conversations_member_fk FOREIGN KEY (tenant_id, owner_member_id) REFERENCES members(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT buyer_conversations_contact_fk FOREIGN KEY (tenant_id, owner_contact_id) REFERENCES marketing_contacts(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT buyer_conversations_epoch_check CHECK (owner_epoch >= 0),
  CONSTRAINT buyer_conversations_scope_check CHECK (scope IN ('order', 'contact')),
  CONSTRAINT buyer_conversations_shape_check CHECK ((scope = 'order' AND order_id IS NOT NULL AND owner_member_id IS NOT NULL AND owner_contact_id IS NULL AND owner_epoch = 0) OR (scope = 'contact' AND order_id IS NULL AND owner_contact_id IS NOT NULL)),
  CONSTRAINT buyer_conversations_redaction_check CHECK ((redacted_at IS NULL) = (redaction_reason IS NULL) AND redaction_reason IN ('erasure', 'retention'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX buyer_conversations_order_open_uidx ON buyer_conversations (tenant_id, order_id) WHERE scope = 'order' AND redacted_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX buyer_conversations_contact_open_uidx ON buyer_conversations (tenant_id, owner_contact_id, owner_epoch) WHERE scope = 'contact' AND redacted_at IS NULL;
--> statement-breakpoint
CREATE INDEX buyer_conversations_order_idx ON buyer_conversations (tenant_id, order_id) WHERE order_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX buyer_conversations_member_idx ON buyer_conversations (tenant_id, owner_member_id) WHERE owner_member_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX buyer_conversations_contact_idx ON buyer_conversations (tenant_id, owner_contact_id) WHERE owner_contact_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX buyer_conversations_retention_idx ON buyer_conversations (last_entry_at) WHERE redacted_at IS NULL;
--> statement-breakpoint
CREATE TABLE buyer_conversation_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  conversation_id text NOT NULL,
  kind text NOT NULL,
  direction text NOT NULL,
  author_user_id text,
  author_email text,
  address text,
  subject text,
  body_text text,
  provider_message_id text,
  message_id_header text,
  delivery_status text,
  failure_reason text,
  created_at timestamptz NOT NULL,
  CONSTRAINT buyer_conversation_entries_tenant_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT buyer_conversation_entries_conversation_fk FOREIGN KEY (tenant_id, conversation_id) REFERENCES buyer_conversations(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT buyer_conversation_entries_kind_check CHECK (kind IN ('email_out', 'email_in', 'sms_out', 'sms_in', 'note')),
  CONSTRAINT buyer_conversation_entries_direction_check CHECK ((kind IN ('email_out', 'sms_out') AND direction = 'outbound') OR (kind IN ('email_in', 'sms_in') AND direction = 'inbound') OR (kind = 'note' AND direction = 'internal')),
  CONSTRAINT buyer_conversation_entries_delivery_check CHECK (delivery_status IN ('queued', 'sending', 'sent', 'failed', 'delivered', 'bounced', 'complained'))
);
--> statement-breakpoint
CREATE INDEX buyer_conversation_entries_timeline_idx ON buyer_conversation_entries (tenant_id, conversation_id, created_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX buyer_conversation_entries_provider_uidx ON buyer_conversation_entries (tenant_id, provider_message_id) WHERE provider_message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX buyer_conversation_entries_header_idx ON buyer_conversation_entries (tenant_id, message_id_header) WHERE message_id_header IS NOT NULL;
--> statement-breakpoint
CREATE TABLE buyer_conversation_attachments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  entry_id text NOT NULL,
  storage_key text NOT NULL,
  content_type text NOT NULL,
  size_bytes integer NOT NULL,
  file_name text NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT buyer_conversation_attachments_entry_fk FOREIGN KEY (tenant_id, entry_id) REFERENCES buyer_conversation_entries(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT buyer_conversation_attachments_size_check CHECK (size_bytes BETWEEN 0 AND 10485760)
);
--> statement-breakpoint
CREATE INDEX buyer_conversation_attachments_entry_idx ON buyer_conversation_attachments (tenant_id, entry_id);
