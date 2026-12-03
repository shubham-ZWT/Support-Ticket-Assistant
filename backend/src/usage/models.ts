import { env } from '../config/env';
import { baseModelId } from './pricing';

/** `claude-sonnet-5-5` becomes "Claude Sonnet 5.5". Anything unrecognised is shown as it is. */
export function friendlyModelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(baseModelId(id));
  if (!m) return id;
  const [, family, major, minor] = m;
  return `Claude ${family![0]!.toUpperCase()}${family!.slice(1)} ${major}${minor ? `.${minor}` : ''}`;
}

export interface ModelInUse {
  /** What this model is used for, in plain words. */
  role: 'answers' | 'checks' | 'search';
  label: string;
  description: string;
  /** The exact id, for support conversations. */
  id: string;
  name: string;
}

/** The embedding model that new documents and questions are indexed with. The provider's own default applies when none is set. */
export function embeddingModelId(): string {
  if (env.EMBEDDING_MODEL) return env.EMBEDDING_MODEL;
  switch (env.EMBEDDING_PROVIDER) {
    case 'gemini': return 'gemini-embedding-001';
    case 'voyage': return 'voyage-3.5';
    case 'openai': return 'text-embedding-3-large';
    case 'openai-compatible': return 'openai-compatible'; // unreachable in practice: the provider requires EMBEDDING_MODEL
    default: return 'local-hash';
  }
}

/**
 * The models every tenant runs on today. They are chosen by the platform (backend environment), not by the tenant,
 * so this is a read-only list. Usage rows record the model per call, so a future per-tenant choice needs no rework.
 */
export function modelsInUse(): ModelInUse[] {
  const search = embeddingModelId();
  return [
    { role: 'answers', label: 'Answers', description: 'Writes the replies your customers see.', id: env.GENERATION_MODEL, name: friendlyModelName(env.GENERATION_MODEL) },
    { role: 'checks', label: 'Safety checks', description: 'Understands each message, rewrites follow-ups, and verifies every answer against your documents.', id: env.CLASSIFIER_MODEL, name: friendlyModelName(env.CLASSIFIER_MODEL) },
    { role: 'search', label: 'Document search', description: 'Finds the right passages in your knowledge base.', id: search, name: search === 'local-hash' ? 'Offline test search' : search },
  ];
}
