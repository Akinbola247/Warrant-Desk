/**
 * Loads apps/api/.env when present, for running on a workstation. Variables
 * already in the environment win, so a host's secrets are never overridden.
 * Production (NODE_ENV=production) sets everything in the environment and
 * never reads the file; images exclude it (.dockerignore).
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../.env', import.meta.url));
if (process.env.NODE_ENV !== 'production' && existsSync(file)) process.loadEnvFile(file);
