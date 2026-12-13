import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, '..');
const sourceDir = resolve(rootDir, 'src', 'database', 'migrations');
const targetDir = resolve(rootDir, 'dist', 'database', 'migrations');

if (!existsSync(sourceDir)) {
  console.error(`Migrations source directory not found: ${sourceDir}`);
  process.exit(1);
}

mkdirSync(targetDir, { recursive: true });
cpSync(sourceDir, targetDir, { recursive: true });

const dashboardSourceDir = resolve(rootDir, 'src', 'modules', 'dashboard', 'public');
const dashboardTargetDir = resolve(rootDir, 'dist', 'modules', 'dashboard', 'public');
if (existsSync(dashboardSourceDir)) {
  mkdirSync(dashboardTargetDir, { recursive: true });
  cpSync(dashboardSourceDir, dashboardTargetDir, { recursive: true });
}
