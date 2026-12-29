import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

rmSync(new URL('./dist', import.meta.url), { recursive: true, force: true });

function writeNodeMjsWrapper(esmFile: URL, cjsRelPath: string, outMjsFile: URL): void {
  const esmCode = readFileSync(esmFile, 'utf8');
  const match = /export\s*\{([^}]+)\}\s*;?\s*$/.exec(esmCode);
  if (!match) {
    throw new Error(`Unable to extract ESM export list from ${esmFile.pathname}`);
  }
  const names = match[1]
    .split(',')
    .map((part) => {
      const tokens = part.trim().split(/\s+as\s+/);
      return tokens[tokens.length - 1].trim();
    })
    .filter((name) => Boolean(name) && name !== 'default')
    .sort();
  const content = `import cjs from '${cjsRelPath}';\nexport const { ${names.join(', ')} } = cjs;\n`;
  writeFileSync(outMjsFile, content);
}

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['cjs', 'esm'],
    dts: true,
    minify: true,
    clean: false,
    async onSuccess() {
      writeNodeMjsWrapper(
        new URL('./dist/index.js', import.meta.url),
        './index.cjs',
        new URL('./dist/index.node.mjs', import.meta.url),
      );
    },
  },
  {
    entry: ['src/store.ts'],
    format: ['cjs', 'esm'],
    dts: true,
    minify: true,
    clean: false,
    esbuildPlugins: [
      {
        name: 'externalize-core-entry',
        setup(build) {
          const ext = build.initialOptions.format === 'cjs' ? './index.cjs' : './index.js';
          build.onResolve({ filter: /^\.\/index$/ }, () => ({
            path: ext,
            external: true,
          }));
        },
      },
    ],
    async onSuccess() {
      writeNodeMjsWrapper(
        new URL('./dist/store.js', import.meta.url),
        './store.cjs',
        new URL('./dist/store.node.mjs', import.meta.url),
      );
    },
  },
]);
