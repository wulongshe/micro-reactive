const path = require('path');
const fs = require('fs-extra');
const ora = require('ora');
const Mustache = require('mustache');
const axios = require('axios');
const { getNames, getPath, ensureLatest, refresh, safeExtractTgz } = require('micro-reactive-template');
const Command = require('./command');

const registryUrl = 'https://registry.npmjs.org';
const SUPPORTED_MAJOR = '3.';
const FALLBACK_VERSION_RANGE = '^3.0.0';
const MUSTACHE_TAGS = ['<%', '%>'];
const REGISTRY_TIMEOUT_MS = 4000;

function pathOrSymlinkExists(targetPath) {
  return fs.lstat(targetPath).then(
    () => true,
    () => false,
  );
}

const FRAME_ADAPTERS = {
  react: '@micro-reactive/react',
  vue3: '@micro-reactive/vue',
  solidjs: '@micro-reactive/solid',
};

const STORE_TEMPLATE_TARGETS = {
  native: 'src/counter.ts',
  react: 'src/components/MicroCounter.tsx',
  vue3: 'src/components/HelloWorld.vue',
  solidjs: 'src/components/MicroCounter.tsx',
};

/**
 * @typedef {Object} Options
 * @property {string} name
 * @property {string} frame
 * @property {string} store
 * @property {string} [cwd]
 * @property {boolean} [skipRemoteCheck]
 */

/**
 * @param {Options} options
 */
module.exports = async function create(options) {
  const { name, frame, store, cwd = process.cwd(), skipRemoteCheck = false } = options || {};

  const nameValidation = Command.validateProjectName(name);
  if (nameValidation !== true) {
    throw new Error(nameValidation);
  }

  const validFrames = getNames('frame');
  if (!validFrames.includes(frame)) {
    throw new Error(`Unsupported frame template "${String(frame)}". Expected one of: ${validFrames.join(', ')}.`);
  }

  const validStores = getNames('store');
  if (frame === 'native' && (!store || store === 'none')) {
    throw new Error(`The "native" frame template requires a store template (${validStores.join(', ')}).`);
  }
  if (frame === 'pack' && store && store !== 'none') {
    throw new Error('The "pack" frame template does not support a store template (expected "none").');
  }
  if (store && store !== 'none' && !validStores.includes(store)) {
    throw new Error(`Unsupported store template "${String(store)}". Expected one of: none, ${validStores.join(', ')}.`);
  }

  const resolvedCwd = path.resolve(cwd);
  const targetPath = path.resolve(resolvedCwd, name);
  if (targetPath === resolvedCwd || !targetPath.startsWith(resolvedCwd + path.sep)) {
    throw new Error(`Target path "${targetPath}" must be a subdirectory inside "${resolvedCwd}".`);
  }

  // Confirm overwrite BEFORE making any network update requests (lstat also catches broken symlinks)
  if (await pathOrSymlinkExists(targetPath)) {
    if (!(await Command.exists())) return;
  }

  if (!skipRemoteCheck) {
    const checkSpinner = ora('Checking template updates...').start();
    const isLatest = await ensureLatest();
    checkSpinner.stop();
    if (!isLatest) {
      try {
        await refresh();
      } catch {
        ora().warn('Unable to download remote template update; continuing with local templates.');
      }
    }
  }

  const spinner = ora();
  spinner.start('Project initialization...');
  const parentDir = path.dirname(targetPath);
  await fs.ensureDir(parentDir);

  // Stage inside the target's parent directory so `fs.rename` stays on the same filesystem
  // and never degrades into a destructive cross-device delete+copy (`EXDEV`).
  const workTmpDir = await fs.mkdtemp(path.join(parentDir, `.micro-create-${path.basename(targetPath)}-`));
  const extractDir = path.join(workTmpDir, 'extract');
  const stagingDir = path.join(workTmpDir, 'staged');
  try {
    await fs.ensureDir(extractDir);
    await safeExtractTgz(getPath('frame', frame), extractDir);
    await fs.copy(path.join(extractDir, frame), stagingDir);
    await replacePackageJson(path.resolve(stagingDir, 'package.json'), name, frame, skipRemoteCheck);
    await copyStore(stagingDir, extractDir, options);

    // Same-filesystem atomic swap with automatic rollback if targetPath already exists (or is a broken symlink)
    let backupPath = null;
    if (await pathOrSymlinkExists(targetPath)) {
      backupPath = path.join(workTmpDir, 'backup-existing');
      await fs.rename(targetPath, backupPath);
    }
    try {
      await fs.rename(stagingDir, targetPath);
    } catch (swapErr) {
      if (backupPath && !(await pathOrSymlinkExists(targetPath))) {
        await fs.rename(backupPath, targetPath).catch(() => {});
      }
      throw swapErr;
    }
  } catch (err) {
    spinner.fail('Project initialization failed.');
    throw err;
  } finally {
    await fs.remove(workTmpDir);
  }
  spinner.succeed('Project initialization completed! 🎉');
  const nextStepCmd = frame === 'pack' ? 'pnpm test && pnpm run build' : 'pnpm run dev';
  spinner.succeed(`Run the following commands to install dependencies and start the project:
  - cd ${name}
  - pnpm install
  - ${nextStepCmd}`);
};

/**
 * @param {string} packagePath
 * @param {string} name
 * @param {string} frame
 * @param {boolean} [skipRemoteCheck]
 */
async function replacePackageJson(packagePath, name, frame, skipRemoteCheck = false) {
  const dependenceList = ['micro-reactive'];
  if (FRAME_ADAPTERS[frame]) {
    dependenceList.push(FRAME_ADAPTERS[frame]);
  }
  const packageJson = await fs.readJson(packagePath);
  const depVersions = await Promise.all(
    dependenceList.map(async (dep) => [
      dep,
      skipRemoteCheck ? FALLBACK_VERSION_RANGE : await latestCompatibleRange(dep),
    ]),
  );
  depVersions.forEach(([dep, version]) => ((packageJson.dependencies ??= {})[dep] = version));
  packageJson.name = name;
  if (frame === 'pack' && packageJson.bin && typeof packageJson.bin === 'object') {
    const binCmd = name.includes('/') ? name.split('/').pop() : name;
    const binTarget = packageJson.bin.index || Object.values(packageJson.bin)[0] || 'bin/index.js';
    packageJson.bin = { [binCmd]: binTarget };
  }
  await fs.writeJson(packagePath, packageJson, { spaces: 2 });
}

/**
 * @param {string} stagingDir
 * @param {string} extractDir
 * @param {Options} options
 */
async function copyStore(stagingDir, extractDir, { store, frame }) {
  const hasStore = Boolean(store && store !== 'none');
  if (hasStore) {
    await safeExtractTgz(getPath('store', store), extractDir);
    await fs.copy(path.join(extractDir, store), path.resolve(stagingDir, 'src/store'));
  }

  const targetRelPath = STORE_TEMPLATE_TARGETS[frame];
  if (targetRelPath) {
    const filePath = path.resolve(stagingDir, targetRelPath);
    if (await fs.pathExists(filePath)) {
      const rawContent = await fs.readFile(filePath, 'utf-8');
      const rendered = Mustache.render(
        rawContent,
        {
          hasStore,
          isModuleStore: store === 'module',
        },
        {},
        {
          tags: MUSTACHE_TAGS,
          escape: (value) => String(value),
        },
      );
      await fs.writeFile(filePath, rendered);
    }
  }
}

/**
 * Resolves a compatible `^3.x.y` version range from the lightweight `/latest` npm endpoint.
 * @param {string} packageName
 * @returns {Promise<string>}
 */
async function latestCompatibleRange(packageName) {
  try {
    const packageUrl = `${registryUrl}/${packageName}/latest`;
    const { data } = await axios.get(packageUrl, { timeout: REGISTRY_TIMEOUT_MS });
    const latest = String(data && data.version ? data.version : '');
    if (latest.startsWith(SUPPORTED_MAJOR)) {
      return `^${latest}`;
    }
    return FALLBACK_VERSION_RANGE;
  } catch {
    return FALLBACK_VERSION_RANGE;
  }
}
