const crypto = require('crypto');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream/promises');
const compressing = require('compressing');
const axios = require('axios');
const inquirer = require('inquirer');
const ora = require('ora');

const cacheBase = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
const cacheRoot = path.join(cacheBase, 'micro-reactive-template-cache');
const cachedPackageDir = path.join(cacheRoot, 'package');
const registryUrl = 'https://registry.npmjs.org';
const ALLOWED_SRI_ALGOS = new Set(['sha512', 'sha384', 'sha256']);
const METADATA_TIMEOUT_MS = 4000;
const TARBALL_TIMEOUT_MS = 20000;
const META_CACHE_TTL_MS = 15000;

let cachedLatestMeta = null;
let cachedLatestMetaName = '';
let cachedLatestMetaAt = 0;

function pathOrSymlinkExists(targetPath) {
  return fs.lstat(targetPath).then(
    () => true,
    () => false,
  );
}

function drainStream(stream) {
  if (stream.readableEnded || stream.destroyed) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stream.removeListener('end', onEnd);
      stream.removeListener('close', onClose);
      stream.removeListener('error', onError);
    };
    const onEnd = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      resolve();
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    stream.on('end', onEnd);
    stream.on('close', onClose);
    stream.on('error', onError);
    stream.resume();
  });
}

/**
 * Validates and resolves a tar entry path strictly inside `resolvedDest`,
 * blocking TarSlip / ZipSlip (`../`, absolute paths, null bytes, Windows drive prefixes).
 * Returns `null` when the entry refers to the root extraction directory itself (`.`).
 *
 * @param {string} resolvedDest
 * @param {string} rawEntryName
 * @returns {string | null}
 */
function resolveSafeTarEntryPath(resolvedDest, rawEntryName) {
  if (typeof rawEntryName !== 'string' || rawEntryName.length === 0 || rawEntryName.includes('\0')) {
    throw new Error(`Invalid tar entry path: "${String(rawEntryName)}".`);
  }
  const slashNormalized = rawEntryName.replace(/\\/g, '/');
  if (slashNormalized.startsWith('/') || /^[A-Za-z]:/.test(slashNormalized)) {
    throw new Error(`Unsafe absolute tar entry path: "${rawEntryName}".`);
  }
  for (const seg of slashNormalized.split('/')) {
    if (seg === '..') {
      throw new Error(`Unsafe path traversal in tar entry: "${rawEntryName}".`);
    }
  }
  const cleaned = path.posix.normalize(slashNormalized).replace(/\/+$/, '');
  if (cleaned === '' || cleaned === '.') {
    return null;
  }
  if (cleaned === '..' || cleaned.startsWith('../')) {
    throw new Error(`Unsafe path traversal in tar entry: "${rawEntryName}".`);
  }
  const fullPath = path.resolve(resolvedDest, ...cleaned.split('/'));
  if (fullPath !== resolvedDest && !fullPath.startsWith(resolvedDest + path.sep)) {
    throw new Error(`Tar entry escapes destination directory: "${rawEntryName}".`);
  }
  return fullPath;
}

async function assertNoSymlinkAncestors(resolvedDest, targetPath) {
  const rel = path.relative(resolvedDest, targetPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escapes destination directory: "${targetPath}".`);
  }
  let current = resolvedDest;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch((err) => {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    });
    if (stat && stat.isSymbolicLink()) {
      throw new Error(`Refusing to extract through symbolic link: "${current}".`);
    }
  }
}

/**
 * Safely extracts a `.tgz` file path or `Buffer` into `destDir`, rejecting path traversal (`..`),
 * absolute paths, and non-regular tar entry types (`symlink`, `link`, `fifo`, device nodes).
 *
 * @param {string | Buffer} source
 * @param {string} destDir
 * @returns {Promise<void>}
 */
async function safeExtractTgz(source, destDir) {
  if ((typeof source !== 'string' || source.length === 0) && !Buffer.isBuffer(source)) {
    throw new TypeError('safeExtractTgz() source must be a non-empty file path string or Buffer.');
  }
  const resolvedDest = path.resolve(destDir);
  await fs.ensureDir(resolvedDest);

  await new Promise((resolve, reject) => {
    let settled = false;
    let streamFinished = false;
    let pendingEntries = 0;
    const activeStreams = new Set();

    const destroyAllStreams = () => {
      for (const s of activeStreams) {
        try {
          s.destroy();
        } catch {
          /* ignore */
        }
      }
      activeStreams.clear();
      try {
        if (uncompressStream._gzipStream) {
          uncompressStream._gzipStream.destroy();
        }
        if (uncompressStream._tarStream) {
          uncompressStream._tarStream.destroy();
        }
        uncompressStream.destroy();
      } catch {
        /* ignore */
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      destroyAllStreams();
      reject(err);
    };

    const maybeResolve = () => {
      if (!settled && streamFinished && pendingEntries === 0) {
        settled = true;
        resolve();
      }
    };

    const uncompressStream = new compressing.tgz.UncompressStream({ source });
    uncompressStream.on('error', fail);
    uncompressStream.on('finish', () => {
      streamFinished = true;
      maybeResolve();
    });

    uncompressStream.on('entry', (header, entryStream, next) => {
      if (settled) {
        entryStream.destroy();
        return;
      }

      pendingEntries++;
      activeStreams.add(entryStream);
      let entryError = null;
      const onEntryError = (err) => {
        entryError = err;
      };
      entryStream.on('error', onEntryError);

      (async () => {
        const entryType = header && header.type ? header.type : 'file';
        if (entryType === 'pax-header' || entryType === 'pax-global-header') {
          await drainStream(entryStream);
          return;
        }
        if (entryType !== 'file' && entryType !== 'directory') {
          await drainStream(entryStream);
          throw new Error(`Unsupported or unsafe tar entry type "${entryType}" for "${header && header.name}".`);
        }

        const fullPath = resolveSafeTarEntryPath(resolvedDest, header.name);
        if (fullPath === null) {
          await drainStream(entryStream);
          return;
        }

        if (entryType === 'directory') {
          await assertNoSymlinkAncestors(resolvedDest, fullPath);
          if (settled) return;
          await fs.ensureDir(fullPath);
          if (settled) return;
          await drainStream(entryStream);
          return;
        }

        const parentDir = path.dirname(fullPath);
        if (parentDir !== resolvedDest) {
          await assertNoSymlinkAncestors(resolvedDest, parentDir);
          if (settled) return;
        }
        await fs.ensureDir(parentDir);
        if (settled) return;
        await assertNoSymlinkAncestors(resolvedDest, fullPath);
        if (settled) return;
        if (entryError) throw entryError;
        if (entryStream.destroyed && !entryStream.readableEnded) {
          throw new Error(`Unexpected premature close of tar entry "${header && header.name}".`);
        }

        const safeMode = typeof header.mode === 'number' ? header.mode & 0o777 || 0o644 : 0o644;
        const writeStream = fs.createWriteStream(fullPath, { mode: safeMode });
        activeStreams.add(writeStream);
        try {
          await pipeline(entryStream, writeStream);
        } finally {
          activeStreams.delete(writeStream);
        }
      })()
        .then(() => {
          entryStream.removeListener('error', onEntryError);
          activeStreams.delete(entryStream);
          pendingEntries--;
          if (!settled) {
            next();
            maybeResolve();
          }
        })
        .catch((err) => {
          entryStream.removeListener('error', onEntryError);
          activeStreams.delete(entryStream);
          pendingEntries--;
          fail(err);
        });
    });
  });
}

function readVersion(dir) {
  try {
    return fs.readJSONSync(path.join(dir, 'package.json')).version;
  } catch {
    return null;
  }
}

/**
 * Parses a SemVer 2.0.0 string (`major.minor.patch[-prerelease][+build]`).
 * @param {string | null | undefined} version
 */
function parseSemver(version) {
  if (typeof version !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : null,
  };
}

function comparePrereleaseIdentifiers(idA, idB) {
  if (idA === idB) return 0;
  const aNum = /^\d+$/.test(idA);
  const bNum = /^\d+$/.test(idB);
  if (aNum && bNum) return Number(idA) > Number(idB) ? 1 : -1;
  // Per SemVer 2.0.0 §11.4.1: numeric identifiers always have lower precedence than alphanumeric
  if (aNum !== bNum) return aNum ? -1 : 1;
  return idA > idB ? 1 : -1;
}

/**
 * Returns `true` when SemVer `a` is strictly newer than `b`.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function isNewer(a, b) {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  if (!va) return false;
  if (!vb) return true;

  if (va.major !== vb.major) return va.major > vb.major;
  if (va.minor !== vb.minor) return va.minor > vb.minor;
  if (va.patch !== vb.patch) return va.patch > vb.patch;

  if (!va.prerelease && !vb.prerelease) return false;
  if (!va.prerelease && vb.prerelease) return true;
  if (va.prerelease && !vb.prerelease) return false;

  const len = Math.min(va.prerelease.length, vb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const cmp = comparePrereleaseIdentifiers(va.prerelease[i], vb.prerelease[i]);
    if (cmp !== 0) return cmp > 0;
  }
  return va.prerelease.length > vb.prerelease.length;
}

/**
 * Verifies npm tarball buffer against `dist.integrity` (SRI hash: sha512/sha384/sha256)
 * and/or legacy `dist.shasum` (SHA-1).
 * @param {Buffer} buffer
 * @param {{ integrity?: string; shasum?: string }} distMeta
 */
function verifyTarballIntegrity(buffer, distMeta) {
  const integrityStr = distMeta && typeof distMeta.integrity === 'string' ? distMeta.integrity.trim() : '';
  const shasumStr = distMeta && typeof distMeta.shasum === 'string' ? distMeta.shasum.trim() : '';
  if (!distMeta || (!integrityStr && !shasumStr)) {
    throw new Error('Registry metadata is missing tarball integrity hashes.');
  }

  let verified = false;

  if (integrityStr) {
    const supportedHashes = new Set(crypto.getHashes());
    const entries = integrityStr.split(/\s+/).filter(Boolean);
    for (const entry of entries) {
      const dashIdx = entry.indexOf('-');
      if (dashIdx <= 0) continue;
      const algo = entry.slice(0, dashIdx).toLowerCase();
      const rawExpected = entry.slice(dashIdx + 1);
      const qIdx = rawExpected.indexOf('?');
      const expected = qIdx >= 0 ? rawExpected.slice(0, qIdx) : rawExpected;
      if (!ALLOWED_SRI_ALGOS.has(algo) || !supportedHashes.has(algo)) continue;
      const actual = crypto.createHash(algo).update(buffer).digest('base64');
      if (actual !== expected) {
        throw new Error(`Template tarball integrity mismatch (expected ${algo}-${expected}, got ${algo}-${actual}).`);
      }
      verified = true;
    }
    if (!verified) {
      throw new Error(
        `Registry tarball integrity uses no supported algorithm (expected sha512/sha384/sha256, got "${distMeta.integrity}").`,
      );
    }
    return;
  }

  if (shasumStr) {
    const actualSha1 = crypto.createHash('sha1').update(buffer).digest('hex');
    if (actualSha1 !== shasumStr.toLowerCase()) {
      throw new Error(`Template tarball shasum mismatch (expected ${shasumStr}, got ${actualSha1}).`);
    }
    verified = true;
  }

  if (!verified) {
    throw new Error('Unable to verify template tarball integrity.');
  }
}

function hasValidTemplateLayout(pkgDir, expectedMajor) {
  const ver = parseSemver(readVersion(pkgDir));
  if (!ver) return false;
  if (typeof expectedMajor === 'number' && ver.major !== expectedMajor) return false;
  return (
    fs.existsSync(path.join(pkgDir, 'dist', 'frame')) &&
    fs.existsSync(path.join(pkgDir, 'dist', 'store'))
  );
}

// Prefer the user-level cache only when it matches the bundled major version, has a valid dist layout,
// and is strictly newer than the bundled templates.
function resolveActiveRoot() {
  const bundled = path.resolve(__dirname);
  const bundledVersion = readVersion(bundled) || '0.0.0';
  const bundledSemver = parseSemver(bundledVersion);
  const cachedVersion = readVersion(cachedPackageDir);
  if (
    cachedVersion &&
    hasValidTemplateLayout(cachedPackageDir, bundledSemver ? bundledSemver.major : undefined) &&
    isNewer(cachedVersion, bundledVersion)
  ) {
    return cachedPackageDir;
  }
  return bundled;
}

function getDistPath() {
  return path.resolve(resolveActiveRoot(), './dist');
}

/**
 * @param {string} type
 * @returns {string[]}
 */
function getNames(type) {
  return fs
    .readdirSync(path.join(getDistPath(), type))
    .filter((name) => !name.startsWith('.') && name.endsWith('.tgz'))
    .map((name) => name.slice(0, -4));
}

/**
 * @param {string} type
 * @param {string} name
 * @returns {string}
 */
function getPath(type, name) {
  return path.resolve(getDistPath(), type, `${name}.tgz`);
}

async function refresh(prefetchedMeta) {
  if (!(await refreshPrompt())) return;

  const spinner = ora();
  spinner.start('Template update...');
  await fs.ensureDir(cacheRoot);
  // Stage inside `cacheRoot` so `fs.rename` onto `cachedPackageDir` is always atomic on the same filesystem
  const stagingDir = await fs.mkdtemp(path.join(cacheRoot, '.micro-template-stage-'));
  try {
    const bundledSemver = parseSemver(readVersion(path.resolve(__dirname)));
    const latestMeta = prefetchedMeta || (await fetchLatestPackageMeta(true));
    const latestSemver = parseSemver(latestMeta && latestMeta.version);
    if (bundledSemver && latestSemver && latestSemver.major !== bundledSemver.major) {
      spinner.info(
        `Latest template major (${latestMeta.version}) requires upgrading micro-reactive-cli; keeping bundled templates.`,
      );
      return;
    }

    const distMeta = latestMeta.dist;
    const { data } = await axios.get(distMeta.tarball, {
      responseType: 'arraybuffer',
      timeout: TARBALL_TIMEOUT_MS,
    });
    const tarballBuf = Buffer.from(data);
    verifyTarballIntegrity(tarballBuf, distMeta);

    await safeExtractTgz(tarballBuf, stagingDir);
    const extractedPkg = path.join(stagingDir, 'package');
    if (
      !(await fs.pathExists(path.join(extractedPkg, 'package.json'))) ||
      !hasValidTemplateLayout(extractedPkg, bundledSemver ? bundledSemver.major : undefined)
    ) {
      throw new Error('Extracted template archive has an incompatible package layout or major version.');
    }

    let backupDir = null;
    if (await pathOrSymlinkExists(cachedPackageDir)) {
      backupDir = path.join(stagingDir, 'backup-prev');
      await fs.rename(cachedPackageDir, backupDir);
    }
    try {
      await fs.rename(extractedPkg, cachedPackageDir);
    } catch (swapErr) {
      if (backupDir && !(await pathOrSymlinkExists(cachedPackageDir))) {
        await fs.rename(backupDir, cachedPackageDir).catch(() => {});
      }
      throw swapErr;
    }
    spinner.succeed('Template update completed! 🎉');
  } catch (err) {
    spinner.fail('Template update failed.');
    throw err;
  } finally {
    await fs.remove(stagingDir);
  }
}

async function ensureLatest() {
  try {
    const bundledSemver = parseSemver(readVersion(path.resolve(__dirname)));
    const packageJsonPath = path.join(resolveActiveRoot(), './package.json');
    const packageJson = await fs.readJSON(packageJsonPath);
    const latestMeta = await fetchLatestPackageMeta(false);
    const latestSemver = parseSemver(latestMeta && latestMeta.version);
    if (bundledSemver && latestSemver && latestSemver.major !== bundledSemver.major) {
      return true;
    }
    return !isNewer(latestMeta.version, packageJson.version);
  } catch {
    return true;
  }
}

async function refreshPrompt() {
  const { refresh: confirmed } = await inquirer
    .prompt([
      {
        type: 'confirm',
        name: 'refresh',
        message: 'The template is not the latest version, do you want to update it?',
        default: false,
      },
    ])
    .catch(() => ({ refresh: false }));
  return confirmed;
}

async function fetchLatestPackageMeta(preferCache = false) {
  const packageJsonPath = path.join(resolveActiveRoot(), './package.json');
  const packageJson = await fs.readJSON(packageJsonPath);
  if (
    preferCache &&
    cachedLatestMeta &&
    cachedLatestMetaName === packageJson.name &&
    Date.now() - cachedLatestMetaAt < META_CACHE_TTL_MS
  ) {
    return cachedLatestMeta;
  }
  const packageUrl = `${registryUrl}/${packageJson.name}/latest`;
  const { data } = await axios.get(packageUrl, { timeout: METADATA_TIMEOUT_MS });
  cachedLatestMeta = data;
  cachedLatestMetaName = packageJson.name;
  cachedLatestMetaAt = Date.now();
  return data;
}

module.exports = {
  getNames,
  getPath,
  refresh,
  ensureLatest,
  ensueLatest: ensureLatest,
  isNewer,
  parseSemver,
  safeExtractTgz,
  verifyTarballIntegrity,
};
