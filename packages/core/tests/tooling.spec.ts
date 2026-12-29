import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

const req = createRequire(import.meta.url);
const templatePkg = req(resolve(__dirname, '../../template/index.js'));
const Command = req(resolve(__dirname, '../../cli/scripts/command.js'));
const createProject = req(resolve(__dirname, '../../cli/scripts/create.js'));

describe('CLI & template security and reliability hardening', () => {
  it('strictly validates SRI sha512/sha384/sha256 hashes and rejects unsupported/weak algorithms', () => {
    const payload = Buffer.from('micro-reactive-template-tarball-payload');
    const sha512 = crypto.createHash('sha512').update(payload).digest('base64');
    const sha256 = crypto.createHash('sha256').update(payload).digest('base64');
    const sha1Hex = crypto.createHash('sha1').update(payload).digest('hex');

    // Valid SRI sha512 and sha256 pass
    expect(() => templatePkg.verifyTarballIntegrity(payload, { integrity: `sha512-${sha512}` })).not.toThrow();
    expect(() => templatePkg.verifyTarballIntegrity(payload, { integrity: `sha256-${sha256}` })).not.toThrow();

    // Legacy shasum passes when integrity is absent
    expect(() => templatePkg.verifyTarballIntegrity(payload, { shasum: sha1Hex })).not.toThrow();

    // Mismatched hash throws
    expect(() => templatePkg.verifyTarballIntegrity(payload, { integrity: 'sha512-AAAA' })).toThrow(/mismatch/);
    expect(() => templatePkg.verifyTarballIntegrity(payload, { shasum: 'deadbeef' })).toThrow(/mismatch/);

    // Unsupported or weak SRI algorithm MUST throw instead of returning silently!
    expect(() => templatePkg.verifyTarballIntegrity(payload, { integrity: 'unknown-xyz' })).toThrow(
      /no supported algorithm/i,
    );
    const md5 = crypto.createHash('md5').update(payload).digest('base64');
    expect(() => templatePkg.verifyTarballIntegrity(payload, { integrity: `md5-${md5}` })).toThrow(
      /no supported algorithm/i,
    );

    // Missing or whitespace-only metadata throws; SRI options suffix (`?opt=val`) is tolerated
    expect(() => templatePkg.verifyTarballIntegrity(payload, {})).toThrow(/missing/i);
    expect(() => templatePkg.verifyTarballIntegrity(payload, { integrity: '   ' })).toThrow(/missing/i);
    expect(() =>
      templatePkg.verifyTarballIntegrity(payload, { integrity: `sha512-${sha512}?foo=bar` }),
    ).not.toThrow();
  });

  it('compares SemVer 2.0.0 prereleases accurately and ignores non-.tgz files in getNames()', () => {
    const { isNewer, getNames } = templatePkg;

    expect(isNewer('1.2.0', '1.2.0-beta.1')).toBe(true);
    expect(isNewer('1.2.0-beta.1', '1.2.0')).toBe(false);
    expect(isNewer('1.2.0-beta.2', '1.2.0-beta.1')).toBe(true);
    expect(isNewer('1.2.0-beta.10', '1.2.0-beta.2')).toBe(true);
    expect(isNewer('1.2.0-rc.1', '1.2.0-beta.9')).toBe(true);
    expect(isNewer('2.0.0', '1.9.9')).toBe(true);
    expect(isNewer('1.2.0', '1.2.0')).toBe(false);

    if (existsSync(resolve(__dirname, '../../template/dist/frame'))) {
      const frames = getNames('frame');
      expect(frames).toEqual(expect.arrayContaining(['native', 'react', 'vue3', 'solidjs', 'pack']));
      expect(frames.every((f: string) => !f.endsWith('.tgz') && !f.startsWith('.'))).toBe(true);
    }
  });

  it('rejects empty or unknown CLI commands under strict yargs mode', async () => {
    await expect(Command.create([], { exitProcess: false })).rejects.toThrow(/specify a command/i);
    await expect(Command.create(['unknown-cmd'], { exitProcess: false })).rejects.toThrow(/Unknown argument/i);
  });

  it('stages atomically on the same filesystem, rewrites pack bin key, and respects overwrite confirmation', async () => {
    const frameArchive = resolve(__dirname, '../../template/dist/frame/pack.tgz');
    if (!existsSync(frameArchive)) return;

    const workDir = mkdtempSync(join(tmpdir(), 'micro-cli-create-test-'));
    try {
      await createProject({
        name: 'my-awesome-lib',
        frame: 'pack',
        store: 'none',
        cwd: workDir,
        skipRemoteCheck: true,
      });

      const createdDir = join(workDir, 'my-awesome-lib');
      const pkg = JSON.parse(readFileSync(join(createdDir, 'package.json'), 'utf-8'));
      expect(pkg.name).toBe('my-awesome-lib');
      expect(pkg.bin).toEqual({ 'my-awesome-lib': 'bin/index.js' });

      // Declining overwrite leaves existing files untouched
      const markerPath = join(createdDir, 'KEEP_ME.txt');
      writeFileSync(markerPath, 'original');
      const existsSpy = vi.spyOn(Command, 'exists').mockResolvedValueOnce(false);
      await createProject({
        name: 'my-awesome-lib',
        frame: 'pack',
        store: 'none',
        cwd: workDir,
        skipRemoteCheck: true,
      });
      expect(existsSpy).toHaveBeenCalledTimes(1);
      expect(existsSync(markerPath)).toBe(true);

      // Confirming overwrite atomically swaps the directory and cleans up backup
      existsSpy.mockResolvedValueOnce(true);
      await createProject({
        name: 'my-awesome-lib',
        frame: 'pack',
        store: 'none',
        cwd: workDir,
        skipRemoteCheck: true,
      });
      expect(existsSync(markerPath)).toBe(false);
      expect(existsSync(join(createdDir, 'package.json'))).toBe(true);
      existsSpy.mockRestore();
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('blocks TarSlip path traversal and symlink entries in safeExtractTgz() and validates CLI target paths/broken symlinks', async () => {
    function buildSingleEntryTgz(entryName: string, typeFlag: '0' | '2' | '5', content = '', linkName = ''): Buffer {
      const body = Buffer.from(content, 'utf-8');
      const header = Buffer.alloc(512, 0);
      header.write(entryName, 0, 100, 'utf-8');
      header.write('0000644\0', 100, 8, 'utf-8');
      header.write('0000000\0', 108, 8, 'utf-8');
      header.write('0000000\0', 116, 8, 'utf-8');
      const sizeVal = typeFlag === '0' ? body.length : 0;
      header.write(`${sizeVal.toString(8).padStart(11, '0')}\0`, 124, 12, 'utf-8');
      header.write('00000000000\0', 136, 12, 'utf-8');
      header.write('        ', 148, 8, 'utf-8');
      header.write(typeFlag, 156, 1, 'utf-8');
      if (linkName) {
        header.write(linkName, 157, 100, 'utf-8');
      }
      header.write('ustar\0', 257, 6, 'utf-8');
      header.write('00', 263, 2, 'utf-8');

      let sum = 0;
      for (let i = 0; i < 512; i++) sum += header[i];
      header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf-8');

      const paddedBodyLen = Math.ceil(sizeVal / 512) * 512;
      const paddedBody = Buffer.alloc(paddedBodyLen, 0);
      if (sizeVal > 0) body.copy(paddedBody);

      return zlib.gzipSync(Buffer.concat([header, paddedBody, Buffer.alloc(1024, 0)]));
    }

    const sandbox = mkdtempSync(join(tmpdir(), 'micro-tarslip-test-'));
    try {
      const extractDest = join(sandbox, 'nested', 'dest');

      // 1. Relative `../` TarSlip attack must throw and NEVER write outside `extractDest`
      const traversalTgz = buildSingleEntryTgz('../../pwned.txt', '0', 'escaped');
      await expect(templatePkg.safeExtractTgz(traversalTgz, extractDest)).rejects.toThrow(/traversal|escapes/i);
      expect(existsSync(join(sandbox, 'pwned.txt'))).toBe(false);

      // 2. Absolute path tar entry must throw
      const absTgz = buildSingleEntryTgz('/tmp/micro-evil-abs.txt', '0', 'escaped');
      await expect(templatePkg.safeExtractTgz(absTgz, extractDest)).rejects.toThrow(/absolute/i);

      // 3. Symlink tar entry (`typeflag = '2'`) must throw
      const symlinkTgz = buildSingleEntryTgz('package/evil-link', '2', '', '/etc/passwd');
      await expect(templatePkg.safeExtractTgz(symlinkTgz, extractDest)).rejects.toThrow(/unsafe tar entry type/i);

      // 4. Legitimate tar entry extracts cleanly
      const validTgz = buildSingleEntryTgz('package/hello.txt', '0', 'safe-content');
      await templatePkg.safeExtractTgz(validTgz, extractDest);
      expect(readFileSync(join(extractDest, 'package', 'hello.txt'), 'utf-8')).toBe('safe-content');

      // 4b. Truncated `.tgz` archive and falsy `source` reject promptly without hanging or leaking writers
      await expect(templatePkg.safeExtractTgz('' as any, extractDest)).rejects.toThrow(TypeError);
      const bigPayloadTgz = buildSingleEntryTgz('package/nested/large.txt', '0', 'A'.repeat(8192));
      const truncatedTgz = bigPayloadTgz.subarray(0, Math.floor(bigPayloadTgz.length * 0.6));
      const truncDest = join(sandbox, 'truncated-dest');
      await expect(templatePkg.safeExtractTgz(truncatedTgz, truncDest)).rejects.toThrow();

      // 4c. `Command.create(['--help'], { exitProcess: false })` settles `null` cleanly without hanging
      await expect(Command.create(['--help'], { exitProcess: false })).resolves.toBeNull();

      // 5. CLI createProject rejects `.`, `../escape`, `native` without store, and `pack` with store
      await expect(
        createProject({ name: '.', frame: 'pack', store: 'none', cwd: sandbox, skipRemoteCheck: true }),
      ).rejects.toThrow(/valid lowercase npm package name/i);
      await expect(
        createProject({ name: '../escape', frame: 'pack', store: 'none', cwd: sandbox, skipRemoteCheck: true }),
      ).rejects.toThrow(/valid lowercase npm package name/i);
      await expect(
        createProject({ name: 'bad-native', frame: 'native', store: 'none', cwd: sandbox, skipRemoteCheck: true }),
      ).rejects.toThrow(/requires a store template/i);
      await expect(
        createProject({ name: 'bad-pack', frame: 'pack', store: 'options', cwd: sandbox, skipRemoteCheck: true }),
      ).rejects.toThrow(/does not support a store template/i);

      const frameArchive = resolve(__dirname, '../../template/dist/frame/pack.tgz');
      if (existsSync(frameArchive)) {
        // Scoped package name `@acme/scoped-pack` sets bin command to `scoped-pack`
        await createProject({
          name: '@acme/scoped-pack',
          frame: 'pack',
          store: 'none',
          cwd: sandbox,
          skipRemoteCheck: true,
        });
        const scopedPkg = JSON.parse(readFileSync(join(sandbox, '@acme', 'scoped-pack', 'package.json'), 'utf-8'));
        expect(scopedPkg.name).toBe('@acme/scoped-pack');
        expect(scopedPkg.bin).toEqual({ 'scoped-pack': 'bin/index.js' });

        // Broken/dangling symlink at targetPath is detected by lstat and prompts Command.exists()
        const brokenLinkPath = join(sandbox, 'dangling-app');
        symlinkSync(join(sandbox, 'non-existent-target'), brokenLinkPath);
        expect(lstatSync(brokenLinkPath).isSymbolicLink()).toBe(true);

        const existsSpy = vi.spyOn(Command, 'exists').mockResolvedValueOnce(false);
        await createProject({
          name: 'dangling-app',
          frame: 'pack',
          store: 'none',
          cwd: sandbox,
          skipRemoteCheck: true,
        });
        expect(existsSpy).toHaveBeenCalledTimes(1);
        expect(lstatSync(brokenLinkPath).isSymbolicLink()).toBe(true);
        existsSpy.mockRestore();

        // 6. Full 16-combination `frame × store` matrix scaffolds cleanly with zero unrendered `<%` / `%>` Mustache tags
        const matrixDir = join(sandbox, 'matrix');
        const storeVariants = ['module', 'options', 'setup'];
        const combinations: Array<[string, string]> = [
          ['pack', 'none'],
          ...storeVariants.map((st): [string, string] => ['native', st]),
          ...['react', 'vue3', 'solidjs'].flatMap((fr) =>
            ['none', ...storeVariants].map((st): [string, string] => [fr, st]),
          ),
        ];
        expect(combinations).toHaveLength(16);

        for (const [fr, st] of combinations) {
          const appName = `app-${fr}-${st}`;
          await createProject({
            name: appName,
            frame: fr,
            store: st,
            cwd: matrixDir,
            skipRemoteCheck: true,
          });
          const appRoot = join(matrixDir, appName);
          expect(existsSync(join(appRoot, 'package.json'))).toBe(true);
          if (st !== 'none') {
            expect(existsSync(join(appRoot, 'src', 'store', 'index.ts'))).toBe(true);
          }
          // Verify rendered target file contains zero leftover Mustache `<%` or `%>` delimiters
          for (const relTarget of [
            'src/counter.ts',
            'src/components/MicroCounter.tsx',
            'src/components/HelloWorld.vue',
          ]) {
            const candidate = join(appRoot, relTarget);
            if (existsSync(candidate)) {
              const text = readFileSync(candidate, 'utf-8');
              expect(text).not.toContain('<%');
              expect(text).not.toContain('%>');
            }
          }
        }
      }

      // 7. Verify built `dist/index.node.mjs` and `dist/store.node.mjs` export exact static named keys (no `'module.exports'` leak)
      const coreNodeMjs = resolve(__dirname, '../dist/index.node.mjs');
      const coreEsmJs = resolve(__dirname, '../dist/index.js');
      const storeNodeMjs = resolve(__dirname, '../dist/store.node.mjs');
      const storeEsmJs = resolve(__dirname, '../dist/store.js');
      if (existsSync(coreNodeMjs) && existsSync(coreEsmJs) && existsSync(storeNodeMjs) && existsSync(storeEsmJs)) {
        const [nodeCore, esmCore, nodeStore, esmStore] = await Promise.all([
          import(coreNodeMjs),
          import(coreEsmJs),
          import(storeNodeMjs),
          import(storeEsmJs),
        ]);
        expect(Object.keys(nodeCore).sort()).toEqual(Object.keys(esmCore).sort());
        expect(Object.keys(nodeStore).sort()).toEqual(Object.keys(esmStore).sort());
        expect(Object.keys(nodeCore)).not.toContain('module.exports');

        // 8. Verify ESM SSR bundling (`platform: 'node', format: 'esm'`) across core + all 3 adapters produces pure ESM (zero `__require`)
        //    while unbundled Node ESM + CJS still unify onto the single CJS runtime instance!
        const { execFileSync } = await import('node:child_process');
        const pkgCoreRoot = resolve(__dirname, '..');
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `
              import { createRequire } from 'node:module';
              import * as esmCore from 'micro-reactive';
              import * as esmStore from 'micro-reactive/store';
              const r = createRequire(import.meta.url);
              const cjsCore = r('micro-reactive');
              const cjsStore = r('micro-reactive/store');
              if (esmCore.state !== cjsCore.state || esmStore.defineStore !== cjsStore.defineStore) {
                throw new Error('Dual-package split detected in Node ESM/CJS resolution!');
              }
            `,
          ],
          { cwd: pkgCoreRoot, stdio: 'pipe' },
        );

        const tsupReq = createRequire(req.resolve('tsup'));
        const esbuild = tsupReq('esbuild');
        const repoRoot = resolve(__dirname, '../../..');
        const ssrBundle = await esbuild.build({
          stdin: {
            contents: `
              import { state, computed } from 'micro-reactive';
              import { defineStore } from 'micro-reactive/store';
              import { useValue, useMicroState } from '@micro-reactive/react';
              import { useMicroRef, useMicroEffect } from '@micro-reactive/vue';
              import { fromMicro, useMicroSignal } from '@micro-reactive/solid';
              const s = state(21);
              const c = computed(() => s() * 2);
              const st = defineStore('ssr-bundle', () => ({ s }));
              if (c() !== 42 || st().s !== 21) throw new Error('SSR bundle state check failed');
              export { useValue, useMicroState, useMicroRef, useMicroEffect, fromMicro, useMicroSignal };
            `,
            resolveDir: pkgCoreRoot,
            loader: 'js',
          },
          alias: {
            '@micro-reactive/react': resolve(repoRoot, 'packages/react/dist/index.js'),
            '@micro-reactive/vue': resolve(repoRoot, 'packages/vue/dist/index.js'),
            '@micro-reactive/solid': resolve(repoRoot, 'packages/solid/dist/index.js'),
          },
          bundle: true,
          write: false,
          platform: 'node',
          format: 'esm',
          external: ['react', 'vue', 'solid-js'],
        });
        const bundledCode = ssrBundle.outputFiles[0].text;
        expect(bundledCode).not.toContain('__require(');
      }
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
