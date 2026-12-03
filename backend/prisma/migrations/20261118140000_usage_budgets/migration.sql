-- Usage ledger, per-tenant monthly budgets and running monthly spend. See schema.prisma for the model comments.

CREATE TABLE "llm_usage" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "conversation_id" UUID,
    "message_id" UUID,
    "kind" TEXT NOT NULL DEFAULT 'llm',
    "purpose" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" INTEGER NOT NULL DEFAULT 0,
    "estimated" BOOLEAN NOT NULL DEFAULT false,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "llm_usage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "llm_usage_kind_check" CHECK ("kind" IN ('llm', 'embedding'))
);
CREATE INDEX "llm_usage_tenant_id_created_at_idx" ON "llm_usage"("tenant_id", "created_at");
CREATE INDEX "llm_usage_conversation_id_idx" ON "llm_usage"("conversation_id");
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The ledger outlives a deleted conversation (the spend still happened); deleting the tenant removes it.
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "llm_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "llm_usage" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "llm_usage"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE "tenant_budgets" (
    "tenant_id" UUID NOT NULL,
    "monthly_micros" BIGINT NOT NULL,
    "alert_pct" INTEGER NOT NULL DEFAULT 80,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tenant_budgets_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "tenant_budgets_positive_check" CHECK ("monthly_micros" > 0),
    CONSTRAINT "tenant_budgets_alert_check" CHECK ("alert_pct" BETWEEN 1 AND 100)
);
ALTER TABLE "tenant_budgets" ADD CONSTRAINT "tenant_budgets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "tenant_spend_monthly" (
    "tenant_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "cost_micros" BIGINT NOT NULL DEFAULT 0,
    "test_cost_micros" BIGINT NOT NULL DEFAULT 0,
    "input_tokens" BIGINT NOT NULL DEFAULT 0,
    "output_tokens" BIGINT NOT NULL DEFAULT 0,
    "alerted_warn" BOOLEAN NOT NULL DEFAULT false,
    "alerted_full" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "tenant_spend_monthly_pkey" PRIMARY KEY ("tenant_id", "month")
);
ALTER TABLE "tenant_spend_monthly" ADD CONSTRAINT "tenant_spend_monthly_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
