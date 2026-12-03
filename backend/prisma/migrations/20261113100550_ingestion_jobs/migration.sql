-- NOTE: Prisma-generated DropIndex/AlterTable statements for the hand-managed
-- HNSW/GIN indexes and the generated `tsv` column were removed on purpose.
-- Prisma cannot model them and would otherwise drop them. Review every future
-- `migrate dev --create-only` output for the same drift before applying.

-- CreateTable
CREATE TABLE "ingestion_jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source_id" UUID,
    "document_id" UUID,
    "filename" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "error" TEXT,
    "stats" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "ingestion_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ingestion_jobs_tenant_id_created_at_idx" ON "ingestion_jobs"("tenant_id", "created_at");

-- AddForeignKey
ALTER TABLE "ingestion_jobs" ADD CONSTRAINT "ingestion_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tenant isolation, same policy as the other tenant-owned tables.
ALTER TABLE "ingestion_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ingestion_jobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ingestion_jobs"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
