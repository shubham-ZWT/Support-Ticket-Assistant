-- A short plain-words description of what the business does. The classifier uses it to judge what is in scope,
-- so a vague question such as "which was the latest event?" is not declined as unrelated.
ALTER TABLE "tenant_configs" ADD COLUMN "business_description" TEXT NOT NULL DEFAULT '';
