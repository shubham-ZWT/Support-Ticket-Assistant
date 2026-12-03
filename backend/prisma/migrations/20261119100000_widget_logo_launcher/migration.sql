-- Widget: launcher label + icon, and an uploaded logo (kept in object storage; only its key is stored here).
ALTER TABLE "widget_configs"
  ADD COLUMN "launcher_label" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "launcher_icon" TEXT NOT NULL DEFAULT 'chat',
  ADD COLUMN "logo_key" TEXT;
