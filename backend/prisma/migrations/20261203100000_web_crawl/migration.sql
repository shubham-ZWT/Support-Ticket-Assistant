-- Website (sitemap) knowledge sources: page metadata on documents, and a durable crawl queue.
-- Hand-written: Prisma cannot model the HNSW/GIN indexes, so do not regenerate this with `migrate dev`.

-- Sources can carry configuration (root sitemap, saved selection, exclusions).
ALTER TABLE "kb_sources" ADD COLUMN "config" JSONB;
ALTER TABLE "kb_sources" ADD COLUMN "last_sync_at" TIMESTAMP(3);

-- Where a page came from and how fresh it is. All nullable: uploaded files have none of this.
ALTER TABLE "kb_documents" ADD COLUMN "url" TEXT;
ALTER TABLE "kb_documents" ADD COLUMN "canonical_url" TEXT;
ALTER TABLE "kb_documents" ADD COLUMN "kind" TEXT;
ALTER TABLE "kb_documents" ADD COLUMN "lastmod" TIMESTAMP(3);
ALTER TABLE "kb_documents" ADD COLUMN "published_at" TIMESTAMP(3);
ALTER TABLE "kb_documents" ADD COLUMN "etag" TEXT;
ALTER TABLE "kb_documents" ADD COLUMN "summary" TEXT;
ALTER TABLE "kb_documents" ADD COLUMN "last_crawled_at" TIMESTAMP(3);
CREATE INDEX "kb_documents_tenant_id_url_idx" ON "kb_documents"("tenant_id", "url");

-- 'content' chunks answer questions; 'card' chunks (one per page) are used to suggest pages to read.
ALTER TABLE "kb_chunks" ADD COLUMN "chunk_type" TEXT NOT NULL DEFAULT 'content';

-- One row per crawl. No row-level security on purpose (like users/sessions): the worker has to find runs that need
-- work across all tenants. Every API read filters on tenant_id explicitly, and the items below ARE isolated.
CREATE TABLE "crawl_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "selection" JSONB NOT NULL,
    "exclude" JSONB,
    "total" INTEGER NOT NULL DEFAULT 0,
    "estimate" JSONB,
    "stats" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    CONSTRAINT "crawl_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crawl_runs_status_idx" ON "crawl_runs"("status");
CREATE INDEX "crawl_runs_tenant_id_created_at_idx" ON "crawl_runs"("tenant_id", "created_at");
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "kb_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per URL in a run: this table is the queue, so a restart resumes where it stopped.
CREATE TABLE "crawl_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "sitemap_url" TEXT NOT NULL,
    "kind" TEXT,
    "lastmod" TIMESTAMP(3),
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "not_before" TIMESTAMP(3),
    "locked_at" TIMESTAMP(3),
    "error" TEXT,
    "http_status" INTEGER,
    "title" TEXT,
    "description" TEXT,
    "content" TEXT,
    "word_count" INTEGER,
    "document_id" UUID,
    "chunks" INTEGER,
    "stats" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "crawl_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "crawl_items_run_id_url_key" ON "crawl_items"("run_id", "url");
CREATE INDEX "crawl_items_run_id_state_seq_idx" ON "crawl_items"("run_id", "state", "seq");
CREATE INDEX "crawl_items_tenant_id_idx" ON "crawl_items"("tenant_id");
ALTER TABLE "crawl_items" ADD CONSTRAINT "crawl_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crawl_items" ADD CONSTRAINT "crawl_items_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "crawl_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "crawl_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crawl_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "crawl_items"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
