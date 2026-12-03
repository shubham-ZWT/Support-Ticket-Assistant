-- Hand-off by email: where to notify the client, who the visitor is, and a retrying outbox.
ALTER TABLE "tenant_configs" ADD COLUMN "escalation_emails" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "conversations"
  ADD COLUMN "contact_email" TEXT,
  ADD COLUMN "contact_name" TEXT;

CREATE TABLE "notification_outbox" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMP(3),
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "notification_outbox_status_next_attempt_at_idx" ON "notification_outbox"("status", "next_attempt_at");
CREATE INDEX "notification_outbox_conversation_id_kind_created_at_idx" ON "notification_outbox"("conversation_id", "kind", "created_at");

ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_conversation_id_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
