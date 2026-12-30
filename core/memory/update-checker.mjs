/**
 * Palimpsest 插件版本信息与 GitHub 更新检测（零外部运行时依赖）
 *
 * 职责：
 * 1. 读取插件自身 package.json（版本、repository.url、engines.dsh）
 * 2. 识别当前 DeepSeek Harness profile 中的安装来源（file: / github: / npm）并给出准确更新命令
 * 3. 检测本地 DeepSeek Harness 运行时版本并与 engines.dsh 做严格语义化兼容校验
 * 4. 请求 GitHub Releases API（无 Release 时回退 tags 与 main/package.json）检查插件更新，带内存缓存与超时降级
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_REPO_SLUG = 'DNPMBHC/Folio';
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 6000;
const MAC_DSH_CLI = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';

const updateCache = new Map();

export function clearUpdateCheckCache() {
  updateCache.clear();
}

export function parseSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '');
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    raw: s,
  };
}

function comparePrerelease(aPre, bPre) {
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

export function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseSemver(a) : a;
  const pb = typeof b === 'string' ? parseSemver(b) : b;
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

/**
 * 对齐 DSH 的 engines.dsh 解析语义（includePrerelease: true）：
 * - `<0.5.0-0` 会拒绝 `0.5.0-rc.1`
 * - `<0.5.0` 会放行 `0.5.0-rc.1`
 */
export function matchesDshRange(version, range) {
  const v = parseSemver(version);
  if (!v || !range || typeof range !== 'string') return null;
  const orGroups = range.split('||').map((s) => s.trim()).filter(Boolean);
  if (orGroups.length === 0) return null;

  for (const group of orGroups) {
    const tokens = group.split(/\s+/).filter(Boolean);
    let ok = true;
    for (const token of tokens) {
      const m = token.match(/^(>=|<=|>|<|=)?(.+)$/);
      if (!m) {
        ok = false;
        break;
      }
      const op = m[1] || '=';
      const target = parseSemver(m[2]);
      if (!target) {
        ok = false;
        break;
      }
      const cmp = compareSemver(v, target);
      if (op === '>=' && cmp < 0) ok = false;
      else if (op === '>' && cmp <= 0) ok = false;
      else if (op === '<=' && cmp > 0) ok = false;
      else if (op === '<' && cmp >= 0) ok = false;
      else if (op === '=' && cmp !== 0) ok = false;
      if (!ok) break;
    }
    if (ok) return true;
  }
  return false;
}

export function parseGithubRepoSlug(repoUrl = '') {
  const raw = String(repoUrl || '').trim();
  if (!raw) return DEFAULT_REPO_SLUG;
  const m = raw.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  if (m) return m[1];
  if (/^[^/\s]+\/[^/\s]+$/.test(raw)) return raw.replace(/\.git$/i, '');
  return DEFAULT_REPO_SLUG;
}

export function findPluginRoot(startDir) {
  let cur = path.resolve(startDir || process.cwd());
  for (let i = 0; i < 6; i += 1) {
    const pkgPath = path.join(cur, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg?.name === 'folio' || pkg?.name === 'palimpsest') return cur;
      } catch {
        // ignore invalid package.json
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(startDir || process.cwd());
}

export function readPluginManifest(pluginRoot) {
  const root = findPluginRoot(pluginRoot);
  const pkgPath = path.join(root, 'package.json');
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository?.url || '');
    const repoSlug = parseGithubRepoSlug(repoUrl);
    return {
      root,
      name: String(pkg.name || 'folio'),
      version: String(pkg.version || '0.0.0'),
      repoSlug,
      repoUrl: `https://github.com/${repoSlug}`,
      dshRange: String(pkg.engines?.dsh || ''),
    };
  } catch {
    return {
      root,
      name: 'folio',
      version: '0.0.0',
      repoSlug: DEFAULT_REPO_SLUG,
      repoUrl: `https://github.com/${DEFAULT_REPO_SLUG}`,
      dshRange: '',
    };
  }
}

export function detectInstallSource({ profileDir = '', repoSlug = DEFAULT_REPO_SLUG, pluginName = 'folio' } = {}) {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const candidates = profileDir
    ? [{ profile: path.basename(profileDir), dir: profileDir }]
    : [
        { profile: 'desktop', dir: path.join(dshHome, 'profiles', 'desktop') },
        { profile: 'web', dir: path.join(dshHome, 'profiles', 'web') },
      ];

  const lookupNames = [pluginName, 'folio', 'palimpsest'].filter(Boolean);
  for (const item of candidates) {
    const pkgPath = path.join(item.dir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const matchedName = lookupNames.find((n) => typeof pkg?.dependencies?.[n] === 'string');
      const spec = matchedName ? pkg.dependencies[matchedName] : '';
      if (!spec) continue;
      let kind = 'npm';
      if (spec.startsWith('file:') || spec.startsWith('link:')) kind = 'local';
      else if (spec.startsWith('github:') || spec.includes('github.com')) kind = 'github';
      return {
        kind,
        profile: item.profile,
        spec,
        updateCommand:
          kind === 'local'
            ? `git pull && npm run build`
            : `dsh plugin --profile ${item.profile} add github:${repoSlug}`,
      };
    } catch {
      // ignore
    }
  }

  return {
    kind: 'unknown',
    profile: 'desktop',
    spec: '',
    updateCommand: `dsh plugin --profile desktop add github:${repoSlug}`,
  };
}

export async function detectDshRuntimeVersion({ execFileFn = execFileAsync } = {}) {
  const envVersion = String(process.env.DSH_VERSION || process.env.DEEPSEEK_HARNESS_VERSION || '').trim();
  if (envVersion && parseSemver(envVersion)) {
    return { version: envVersion.replace(/^v/i, ''), source: 'env' };
  }

  const cliCandidates = [];
  if (process.platform === 'darwin' && fs.existsSync(MAC_DSH_CLI)) {
    cliCandidates.push({ bin: MAC_DSH_CLI, source: 'desktop-cli' });
  }
  cliCandidates.push({ bin: 'dsh', source: 'cli' });

  for (const cand of cliCandidates) {
    try {
      const res = await execFileFn(cand.bin, ['--version'], { timeout: 3000 });
      const raw = String(res?.stdout || '').trim().split(/\r?\n/).pop() || '';
      const parsed = parseSemver(raw);
      if (parsed) {
        return { version: parsed.raw, source: cand.source };
      }
    } catch {
      // try next candidate
    }
  }

  return { version: '', source: 'unavailable' };
}

export async function getSystemPluginInfo({ pluginRoot, profileDir = '', execFileFn = execFileAsync } = {}) {
  const manifest = readPluginManifest(pluginRoot);
  const install = detectInstallSource({
    profileDir,
    repoSlug: manifest.repoSlug,
    pluginName: manifest.name,
  });
  const dshRuntime = await detectDshRuntimeVersion({ execFileFn });
  const compatible = dshRuntime.version
    ? matchesDshRange(dshRuntime.version, manifest.dshRange)
    : null;

  return {
    name: manifest.name,
    currentVersion: manifest.version,
    repoSlug: manifest.repoSlug,
    repoUrl: manifest.repoUrl,
    releasesUrl: `${manifest.repoUrl}/releases`,
    installSource: install,
    restartHint: '更新或重新构建后，请重启 DeepSeek Harness 或在插件页重载 Folio 以生效。',
    dsh: {
      version: dshRuntime.version,
      source: dshRuntime.source,
      requiredRange: manifest.dshRange,
      compatible,
    },
  };
}

async function fetchJsonWithTimeout(url, { fetchFn, timeoutMs, headers = {} }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Folio-Update-Checker',
        ...headers,
      },
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkPluginUpdate({
  pluginRoot,
  profileDir = '',
  fetchFn = globalThis.fetch,
  execFileFn = execFileAsync,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  force = false,
  now = Date.now(),
} = {}) {
  const info = await getSystemPluginInfo({ pluginRoot, profileDir, execFileFn });
  const cacheKey = `${info.repoSlug}@${info.currentVersion}`;
  if (!force && cacheTtlMs > 0) {
    const cached = updateCache.get(cacheKey);
    if (cached && now - cached.checkedAt < cacheTtlMs) {
      return {
        ...info,
        ...cached.payload,
        checkedAt: cached.checkedAt,
        cached: true,
      };
    }
  }

  if (typeof fetchFn !== 'function') {
    return {
      ...info,
      latestVersion: '',
      hasUpdate: false,
      source: 'none',
      releaseUrl: info.releasesUrl,
      releaseName: '',
      releaseNotes: '',
      publishedAt: '',
      checkedAt: now,
      cached: false,
      error: '当前运行环境不支持 fetch 网络请求',
    };
  }

  let latestVersion = '';
  let source = 'none';
  let releaseUrl = info.releasesUrl;
  let releaseName = '';
  let releaseNotes = '';
  let publishedAt = '';
  let error = '';

  try {
    // 1. 优先读取 GitHub Releases /latest
    const rel = await fetchJsonWithTimeout(
      `https://api.github.com/repos/${info.repoSlug}/releases/latest`,
      { fetchFn, timeoutMs }
    );

    if (rel.ok && rel.data?.tag_name) {
      latestVersion = String(rel.data.tag_name).replace(/^v/i, '');
      source = 'github-release';
      releaseUrl = rel.data.html_url || info.releasesUrl;
      releaseName = String(rel.data.name || rel.data.tag_name || '');
      releaseNotes = String(rel.data.body || '').slice(0, 4000);
      publishedAt = String(rel.data.published_at || '');
    } else if (rel.status === 404) {
      // 2. 仓库尚无正式 Release 时，回退查询 tags
      const tags = await fetchJsonWithTimeout(
        `https://api.github.com/repos/${info.repoSlug}/tags?per_page=15`,
        { fetchFn, timeoutMs }
      );
      if (tags.ok && Array.isArray(tags.data)) {
        const semverTags = tags.data
          .map((t) => ({ name: String(t?.name || ''), parsed: parseSemver(t?.name) }))
          .filter((t) => Boolean(t.parsed))
          .sort((a, b) => compareSemver(b.parsed, a.parsed));
        if (semverTags.length > 0) {
          latestVersion = semverTags[0].parsed.raw;
          source = 'github-tag';
          releaseUrl = `${info.repoUrl}/releases/tag/${encodeURIComponent(semverTags[0].name)}`;
          releaseName = semverTags[0].name;
        }
      }
      // 3. 若仍无有效 tag，再回退读取 main 分支 package.json
      if (!latestVersion) {
        const pkgRes = await fetchJsonWithTimeout(
          `https://raw.githubusercontent.com/${info.repoSlug}/main/package.json`,
          { fetchFn, timeoutMs, headers: { Accept: 'application/json' } }
        );
        if (pkgRes.ok && pkgRes.data?.version) {
          latestVersion = String(pkgRes.data.version).replace(/^v/i, '');
          source = 'github-main';
          releaseUrl = info.repoUrl;
          releaseName = `v${latestVersion}`;
        }
      }
    } else {
      error = rel.status === 403
        ? 'GitHub API 触发频率限制，请稍后再试'
        : `GitHub API 返回异常状态（HTTP ${rel.status}）`;
    }
  } catch (err) {
    error = err?.name === 'AbortError'
      ? '检测更新超时，请检查网络连接或稍后再试'
      : `检测更新失败：${err?.message || String(err)}`;
  }

  const currentParsed = parseSemver(info.currentVersion);
  const latestParsed = parseSemver(latestVersion);
  const hasUpdate = Boolean(currentParsed && latestParsed && compareSemver(latestParsed, currentParsed) > 0);

  const payload = {
    latestVersion,
    hasUpdate,
    source,
    releaseUrl,
    releaseName,
    releaseNotes,
    publishedAt,
    error,
  };

  if (!error) {
    updateCache.set(cacheKey, { checkedAt: now, payload });
  }

  return {
    ...info,
    ...payload,
    checkedAt: now,
    cached: false,
  };
}
