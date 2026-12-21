import { defineConfig } from 'vite';

/**
 * The package as others install it: Warrant Desk's own libraries and the
 * circuits are bundled in; the proving backend and the Stellar SDK stay
 * dependencies, so the product's bundler handles their workers and wasm.
 */
export default defineConfig({
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'index' },
    rolldownOptions: { external: [/^@aztec\/bb\.js/, /^@noir-lang\//, /^@stellar\//] },
  },
});
