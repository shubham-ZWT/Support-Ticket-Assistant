-- Tenants can bring their own Anthropic key. Stored encrypted; usage is split by whose key paid.
CREATE TABLE "tenant_llm_keys" (
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'anthropic',
    "secret" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'valid',
    "status_message" TEXT,
    "verified_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "use_backup_key" BOOLEAN NOT NULL DEFAULT false,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tenant_llm_keys_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "tenant_llm_keys" ADD CONSTRAINT "tenant_llm_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "tenant_llm_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_llm_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenant_llm_keys"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "llm_usage" ADD COLUMN "key_source" TEXT NOT NULL DEFAULT 'platform';

ALTER TABLE "tenant_spend_monthly"
  ADD COLUMN "own_cost_micros" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "own_input_tokens" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "own_output_tokens" BIGINT NOT NULL DEFAULT 0;
