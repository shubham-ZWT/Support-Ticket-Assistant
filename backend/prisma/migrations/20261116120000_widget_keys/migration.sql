-- AlterTable: key kinds and per-key quotas
ALTER TABLE "api_keys"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'secret',
  ADD COLUMN "publishable_value" TEXT,
  ADD COLUMN "rate_limit_per_min" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "daily_message_cap" INTEGER NOT NULL DEFAULT 1000;

-- CreateTable
CREATE TABLE "api_key_usage" (
    "api_key_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "api_key_usage_pkey" PRIMARY KEY ("api_key_id","day")
);

-- CreateTable
CREATE TABLE "widget_configs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Support',
    "subtitle" TEXT NOT NULL DEFAULT 'We usually reply in a few seconds',
    "greeting" TEXT NOT NULL DEFAULT 'Hi! How can I help you today?',
    "placeholder" TEXT NOT NULL DEFAULT 'Type your question…',
    "primary_color" TEXT NOT NULL DEFAULT '#0b7a68',
    "position" TEXT NOT NULL DEFAULT 'right',
    "theme" TEXT NOT NULL DEFAULT 'auto',
    "suggested_questions" TEXT[],
    "show_branding" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "widget_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "widget_configs_tenant_id_key" ON "widget_configs"("tenant_id");

-- AddForeignKey
ALTER TABLE "api_key_usage" ADD CONSTRAINT "api_key_usage_api_key_id_fkey" FOREIGN KEY ("api_key_id") REFERENCES "api_keys"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "widget_configs" ADD CONSTRAINT "widget_configs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tenant isolation for widget settings, same policy as the other tenant-owned tables.
-- api_key_usage is intentionally not covered, like api_keys: it is looked up before a tenant is known.
ALTER TABLE "widget_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "widget_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "widget_configs"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
