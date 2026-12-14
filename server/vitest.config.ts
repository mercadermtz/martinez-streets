import { defineConfig } from 'vitest/config';

// Colyseus calls process.send('ready') when an IPC channel exists, which breaks the forks pool.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], setupFiles: ['test/setup.ts'], pool: 'threads', testTimeout: 15_000 } });
