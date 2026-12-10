import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Express, Router } from 'express';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MODULES_DIR = path.resolve(here, '..', 'modules');

export interface LoadedModule {
  name: string;
  basePath: string;
}

function toKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/**
 * Auto-registers `<modulesDir>/<name>/routes.(ts|js)`. The file must default-export an
 * Express Router and may export `basePath` (default `/api/<kebab-case-dir-name>`).
 */
export async function registerModules(
  app: Express,
  modulesDir: string = DEFAULT_MODULES_DIR,
): Promise<LoadedModule[]> {
  if (!existsSync(modulesDir)) return [];
  const loaded: LoadedModule[] = [];
  const dirs = readdirSync(modulesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const name of dirs) {
    const file = ['routes.ts', 'routes.js']
      .map((f) => path.join(modulesDir, name, f))
      .find((f) => existsSync(f));
    if (!file) continue;
    const mod = (await import(pathToFileURL(file).href)) as {
      default?: Router;
      basePath?: string;
    };
    if (typeof mod.default !== 'function') {
      throw new Error(`Module "${name}" routes file must default-export an Express Router`);
    }
    const basePath = mod.basePath ?? `/api/${toKebab(name)}`;
    app.use(basePath, mod.default);
    loaded.push({ name, basePath });
  }
  return loaded;
}
