-- Deleting a tenant must remove every row it owns. The outbox was only reachable through its conversation;
-- give it a direct foreign key to the tenant as well, so nothing depends on that indirect path.
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
