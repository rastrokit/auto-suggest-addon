import { cpSync, existsSync } from 'fs'
import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node18',
  banner: {
    js: `import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);`,
  },
  dts: { resolve: true },
  clean: true,
  sourcemap: true,
  splitting: false,
  noExternal: [/.*/],
  external: ['electron', '@huggingface/transformers', 'onnxruntime-node', 'sharp'],
  tsconfig: './tsconfig.build.json',
  onSuccess: async () => {
    if (existsSync('src/icon.png')) {
      cpSync('src/icon.png', 'dist/icon.png')
    }
  },
})
