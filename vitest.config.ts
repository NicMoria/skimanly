import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  // tsconfig keeps jsx: 'preserve' for Next; tests need a real JSX transform to import .tsx modules.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, '.next/**', 'scripts/.cache/**'],
  },
});
