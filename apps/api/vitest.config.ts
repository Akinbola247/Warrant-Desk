import { defineConfig } from 'vitest/config';

// The API's tests share one Postgres test database.
export default defineConfig({ test: { fileParallelism: false } });
