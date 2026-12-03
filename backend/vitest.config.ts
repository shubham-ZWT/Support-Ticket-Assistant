import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The suite is written for no API key and the offline embedder (its thresholds assume lexical similarity). Pin it so changing the
    // embedding provider in .env for local work cannot break or slow the tests, or make them call a model server.
    env: { EMBEDDING_PROVIDER: 'local', EMBEDDING_MODEL: '', EMBEDDING_BASE_URL: '', ANTHROPIC_API_KEY: '' },
  },
});
