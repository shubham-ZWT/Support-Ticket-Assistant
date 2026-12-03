"use client";

import { ImagePlus, Save, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LAUNCHER_ICONS } from "@/components/embed/launcherIcons";
import { WidgetPreview } from "@/components/embed/WidgetPreview";
import {
  Button,
  ErrorNote,
  Field,
  Input,
  Notice,
  Section,
  Skeleton,
  Textarea,
  cn,
} from "@/components/ui";
import { useRemoveLogo, useSaveWidget, useUploadLogo, useWidgetConfig } from "@/queries/embed";
import type { WidgetConfig } from "@/lib/types";

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-lg border border-border-strong bg-surface p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-md px-3 py-1 text-[14px] font-medium transition-colors",
            value === o.value
              ? "bg-ink text-ink-fg"
              : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function AppearanceCard({ tenantId }: { tenantId: string }) {
  const { data, error } = useWidgetConfig(tenantId);
  const saveWidget = useSaveWidget(tenantId);
  const uploadLogo = useUploadLogo(tenantId);
  const removeLogo = useRemoveLogo(tenantId);
  const fileInput = useRef<HTMLInputElement>(null);
  const [logoError, setLogoError] = useState<unknown>(null);
  const [form, setForm] = useState<WidgetConfig | null>(null);
  const [questions, setQuestions] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);

  useEffect(() => {
    if (data && !form) {
      setForm(data);
      setQuestions(data.suggestedQuestions.join("\n"));
    }
  }, [data, form]);

  if (error) return <ErrorNote error={error} />;
  if (!form) return <Skeleton className="h-[34rem]" />;

  const set = <K extends keyof WidgetConfig>(k: K, v: WidgetConfig[K]) => {
    setSaved(false);
    setForm({ ...form, [k]: v });
  };
  const suggested = questions
    .split("\n")
    .map((q) => q.trim())
    .filter(Boolean)
    .slice(0, 4);
  const preview = { ...form, suggestedQuestions: suggested };
  const badColor = !/^#[0-9a-f]{6}$/i.test(form.primaryColor);

  /** The logo is stored the moment it is chosen (it is a file, not a form field), separately from "Save appearance". */
  async function pickLogo(file: File | undefined) {
    if (!file) return;
    setLogoError(null);
    if (file.size > 200 * 1024) {
      setLogoError(new Error("The logo is too large. Use an image under 200 KB."));
      return;
    }
    try {
      const { logoUrl } = await uploadLogo.mutateAsync(file);
      set("logoUrl", logoUrl);
    } catch (err) {
      setLogoError(err);
    }
  }

  async function dropLogo() {
    setLogoError(null);
    try {
      await removeLogo.mutateAsync();
      set("logoUrl", null);
    } catch (err) {
      setLogoError(err);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setSaveError(null);
    try {
      const { ...body } = form;
      await saveWidget.mutateAsync({ ...body, suggestedQuestions: suggested });
      setSaved(true);
    } catch (err) {
      setSaveError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Appearance"
      description="How the chat widget looks on your customer's website."
    >
      <div className="grid gap-10 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <form onSubmit={save} className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Title">
                <Input
                  value={form.title}
                  maxLength={60}
                  onChange={(e) => set("title", e.target.value)}
                />
              </Field>
              <Field label="Subtitle" hint="Optional.">
                <Input
                  value={form.subtitle}
                  maxLength={100}
                  onChange={(e) => set("subtitle", e.target.value)}
                />
              </Field>
            </div>
            <Field
              label="Logo"
              hint="Shown in the chat header next to the title. PNG, JPG or WebP, up to 200 KB. Saved as soon as you choose it."
            >
              <div className="flex items-center gap-3">
                <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border-strong bg-surface-2">
                  {form.logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={form.logoUrl} alt="Current logo" className="size-full object-contain p-1" />
                  ) : (
                    <ImagePlus className="size-5 text-muted" aria-hidden />
                  )}
                </div>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    void pickLogo(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  icon={<ImagePlus className="size-4" />}
                  loading={uploadLogo.isPending}
                  onClick={() => fileInput.current?.click()}
                >
                  {form.logoUrl ? "Replace" : "Upload logo"}
                </Button>
                {form.logoUrl ? (
                  <Button
                    type="button"
                    icon={<Trash2 className="size-4" />}
                    loading={removeLogo.isPending}
                    onClick={() => void dropLogo()}
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
              <ErrorNote error={logoError} />
            </Field>
            <Field
              label="Launcher label"
              hint="Text on the closed chat button, e.g. “Ask us anything”. Leave empty for an icon only."
            >
              <Input
                value={form.launcherLabel}
                maxLength={40}
                placeholder="Ask us anything"
                onChange={(e) => set("launcherLabel", e.target.value)}
              />
            </Field>
            <div>
              <span className="mb-1.5 block text-[14px] font-medium">Launcher icon</span>
              <div role="radiogroup" aria-label="Launcher icon" className="flex flex-wrap gap-2">
                {LAUNCHER_ICONS.map(({ value, label, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={form.launcherIcon === value}
                    aria-label={label}
                    title={label}
                    onClick={() => set("launcherIcon", value)}
                    className={cn(
                      "flex size-11 items-center justify-center rounded-xl border transition-colors",
                      form.launcherIcon === value
                        ? "border-ink bg-ink text-ink-fg"
                        : "border-border-strong bg-surface text-muted hover:text-fg",
                    )}
                  >
                    <Icon className="size-5" aria-hidden />
                  </button>
                ))}
              </div>
            </div>
            <Field label="Welcome message">
              <Textarea
                value={form.greeting}
                maxLength={500}
                onChange={(e) => set("greeting", e.target.value)}
                className="min-h-16"
              />
            </Field>
            <Field
              label="Suggested questions"
              hint="One per line, up to four. Shown as buttons before the visitor types."
            >
              <Textarea
                value={questions}
                onChange={(e) => {
                  setSaved(false);
                  setQuestions(e.target.value);
                }}
                placeholder={"Where is my order?\nHow do I reset my password?"}
                className="min-h-20"
              />
            </Field>
            <Field label="Input placeholder">
              <Input
                value={form.placeholder}
                maxLength={80}
                onChange={(e) => set("placeholder", e.target.value)}
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Brand colour"
                error={
                  badColor ? "Use a 6-digit hex colour like #0b7a68" : null
                }
              >
                <div className="flex gap-2">
                  <input
                    type="color"
                    aria-label="Pick a colour"
                    value={badColor ? "#0b7a68" : form.primaryColor}
                    onChange={(e) => set("primaryColor", e.target.value)}
                    className="h-9 w-11 shrink-0 cursor-pointer rounded-lg border border-border-strong bg-surface p-1"
                  />
                  <Input
                    value={form.primaryColor}
                    onChange={(e) => set("primaryColor", e.target.value)}
                    className="font-mono uppercase"
                    maxLength={7}
                  />
                </div>
              </Field>
              <div>
                <span className="mb-1.5 block text-[14px] font-medium">
                  Position
                </span>
                <Segmented
                  label="Position"
                  value={form.position}
                  onChange={(v) => set("position", v)}
                  options={[
                    { value: "left", label: "Bottom Left" },
                    { value: "right", label: "Bottom Right" },
                  ]}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <span className="mb-1.5 block text-[14px] font-medium">
                  Theme
                </span>
                <Segmented
                  label="Theme"
                  value={form.theme}
                  onChange={(v) => set("theme", v)}
                  options={[
                    { value: "auto", label: "Match visitor" },
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                  ]}
                />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[14px]">
                <input
                  type="checkbox"
                  checked={form.showBranding}
                  onChange={(e) => set("showBranding", e.target.checked)}
                  className="size-4 accent-[var(--ink)]"
                />
                Show “Powered by Support Assistant”
              </label>
            </div>

            <ErrorNote error={saveError} />
            <div className="flex items-center gap-3 pt-1">
              <Button
                type="submit"
                variant="primary"
                icon={<Save className="size-4" />}
                loading={busy}
                disabled={badColor}
              >
                Save appearance
              </Button>
              {saved ? (
                <span className="text-[14px] text-ok">
                  Saved. Live on websites within about a minute.
                </span>
              ) : null}
            </div>
          </form>
        </div>

        <div className="lg:col-span-2">
          <div className="sticky top-6 space-y-3">
            <p className="text-[14px] font-medium">Preview</p>
            <WidgetPreview config={preview} />
            <Notice tone="accent">
              Changes appear on customer sites after a short cache (up to a
              minute), with no change to their embed code.
            </Notice>
          </div>
        </div>
      </div>
    </Section>
  );
}
