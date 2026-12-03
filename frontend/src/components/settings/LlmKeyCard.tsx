"use client";

import { KeyRound, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  ErrorNote,
  Field,
  Input,
  Notice,
  Section,
  Skeleton,
} from "@/components/ui";
import { timeAgo } from "@/lib/format";
import {
  useLlmKey,
  useRemoveLlmKey,
  useSaveLlmKey,
  useSetLlmKeyBackup,
  useTestLlmKey,
} from "@/queries/llmKey";

/**
 * The tenant's own Anthropic key. Write-only: the key is sent once and never shown again, only its last four
 * characters and whether it works.
 */
export function LlmKeyCard({ tenantId }: { tenantId: string }) {
  const { data, error } = useLlmKey(tenantId);
  const save = useSaveLlmKey(tenantId);
  const remove = useRemoveLlmKey(tenantId);
  const test = useTestLlmKey(tenantId);
  const backup = useSetLlmKeyBackup(tenantId);
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Skeleton className="h-48" />;

  const showForm = !data.configured || editing;
  const failure = save.error ?? test.error ?? remove.error ?? backup.error;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await save.mutateAsync(value);
      setValue("");
      setEditing(false);
    } catch {
      /* shown below */
    }
  }

  return (
    <Section
      title="Anthropic API key"
      description="Use your own Anthropic account for this workspace's answers. Without a key, the platform's key is used."
    >
      <div className="space-y-5">
        {data.configured ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="font-mono text-[14px]">{data.masked}</span>
            <Badge tone={data.status === "valid" ? "ok" : "danger"}>
              {data.status === "valid" ? "Working" : "Needs attention"}
            </Badge>
            <span className="text-[13.5px] text-muted">
              Checked {timeAgo(data.verifiedAt)} · last used{" "}
              {data.lastUsedAt ? timeAgo(data.lastUsedAt) : "never"}
            </span>
          </div>
        ) : (
          <p className="text-[14px] text-muted">
            Using the platform key. Usage is counted against this workspace&apos;s monthly budget.
          </p>
        )}

        {data.status === "invalid" ? (
          <Notice tone="warn">
            {data.statusMessage ?? "The key could not be used."}{" "}
            {data.useBackupKey
              ? "The platform key is answering in the meantime."
              : "Until it is fixed, new chats are handed to your team."}{" "}
            Replace the key, or fix the account and press “Test key”.
          </Notice>
        ) : null}

        {showForm ? (
          <form onSubmit={submit} className="space-y-3">
            <Field
              label={data.configured ? "New API key" : "API key"}
              hint="Starts with sk-ant-. We check it with Anthropic, then store it encrypted. It is never shown again."
            >
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="sk-ant-…"
                className="font-mono"
              />
            </Field>
            <div className="flex items-center gap-2">
              <Button
                type="submit"
                variant="primary"
                icon={<KeyRound className="size-4" />}
                loading={save.isPending}
                disabled={!value.trim()}
              >
                {data.configured ? "Replace key" : "Save key"}
              </Button>
              {data.configured ? (
                <Button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setValue("");
                    save.reset();
                  }}
                >
                  Cancel
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              icon={<RefreshCw className="size-4" />}
              loading={test.isPending}
              onClick={() => test.mutate()}
            >
              Test key
            </Button>
            <Button icon={<KeyRound className="size-4" />} onClick={() => setEditing(true)}>
              Replace
            </Button>
            {confirmRemove ? (
              <>
                <Button
                  variant="danger"
                  loading={remove.isPending}
                  onClick={() =>
                    remove.mutate(undefined, { onSuccess: () => setConfirmRemove(false) })
                  }
                >
                  Yes, remove it
                </Button>
                <Button onClick={() => setConfirmRemove(false)}>Keep it</Button>
              </>
            ) : (
              <Button icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                Remove
              </Button>
            )}
          </div>
        )}

        {data.configured ? (
          <label className="flex cursor-pointer items-start gap-2.5 text-[14px]">
            <input
              type="checkbox"
              checked={data.useBackupKey}
              disabled={backup.isPending}
              onChange={(e) => backup.mutate(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--ink)]"
            />
            <span>
              Use the platform key as a backup
              <span className="block text-[13.5px] text-muted">
                Off by default. If your key stops working, the assistant keeps answering with the
                platform&apos;s key, and that usage counts against this workspace&apos;s monthly
                budget. When it is off, chats go to your team instead.
              </span>
            </span>
          </label>
        ) : null}

        <ErrorNote error={failure} />
        <p className="text-[13px] text-muted">
          Your key covers the Claude models (answers and safety checks). Document search uses the
          platform&apos;s embedding service either way.
        </p>
      </div>
    </Section>
  );
}
