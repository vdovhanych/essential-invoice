import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// Rendering the configuration needs the Compose CLI but no running Docker daemon.
const hasCompose = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0;

it.skipIf(!hasCompose)('keeps the Compose backend on the database service when Bun uses a published port', () => {
  const config = execFileSync('docker', [
    'compose', '--env-file', '.env.example', '-f', 'docker-compose.yml', 'config', '--format', 'json',
  ], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    env: { ...process.env, DB_HOST: 'localhost', DB_PORT: '15432' },
    encoding: 'utf8',
  });
  const { db, backend } = JSON.parse(config).services;
  expect(db.ports[0]).toMatchObject({ published: '15432', target: 5432 });
  expect(backend.environment.DB_HOST).toBe('db');
  expect(backend.environment.DB_PORT).toBe('5432');
});
