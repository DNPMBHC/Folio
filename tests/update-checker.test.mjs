import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkPluginUpdate,
  clearUpdateCheckCache,
  compareSemver,
  detectInstallSource,
  getSystemPluginInfo,
  matchesDshRange,
  parseGithubRepoSlug,
  parseSemver,
} from '../core/memory/update-checker.mjs';

test('parseSemver / compareSemver 正确处理正式版与预发布版本', () => {
  assert.equal(parseSemver('v0.4.0')?.raw, '0.4.0');
  assert.equal(compareSemver('0.4.0', '0.3.2') > 0, true);
  assert.equal(compareSemver('0.4.0-rc.1', '0.4.0') < 0, true);
  assert.equal(compareSemver('0.4.0-rc.2', '0.4.0-rc.1') > 0, true);
  assert.equal(compareSemver('v0.4.0', '0.4.0'), 0);
});

test('matchesDshRange 严格按 includePrerelease 语义校验 <0.5.0-0', () => {
  const range = '>=0.2.0-0 <0.3.0-0 || >=0.3.0-0 <0.4.0-0 || >=0.4.0-0 <0.5.0-0';
  assert.equal(matchesDshRange('0.2.2-rc.5', range), true);
  assert.equal(matchesDshRange('0.3.0-rc.5', range), true);
  assert.equal(matchesDshRange('0.4.0-alpha.1', range), true);
  assert.equal(matchesDshRange('0.5.0-rc.1', range), false);
  assert.equal(matchesDshRange('0.1.9', range), false);
});

test('parseGithubRepoSlug 支持 https / git+https / ssh', () => {
  assert.equal(parseGithubRepoSlug('https://github.com/DNPMBHC/Palimpsest.git'), 'DNPMBHC/Palimpsest');
  assert.equal(parseGithubRepoSlug('git+https://github.com/DNPMBHC/Palimpsest.git'), 'DNPMBHC/Palimpsest');
  assert.equal(parseGithubRepoSlug('git@github.com:DNPMBHC/Palimpsest.git'), 'DNPMBHC/Palimpsest');
});

test('detectInstallSource 正确识别 local / github / npm', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-upd-profile-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      dependencies: { palimpsest: 'file:/some/local/path' },
    }));
    const localInfo = detectInstallSource({ profileDir: tmp });
    assert.equal(localInfo.kind, 'local');
    assert.equal(localInfo.updateCommand, 'git pull && npm run build');

    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      dependencies: { palimpsest: 'github:DNPMBHC/Palimpsest' },
    }));
    const ghInfo = detectInstallSource({ profileDir: tmp, repoSlug: 'DNPMBHC/Palimpsest' });
    assert.equal(ghInfo.kind, 'github');
    assert.ok(ghInfo.updateCommand.includes('github:DNPMBHC/Palimpsest'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkPluginUpdate 优先读取 GitHub Release 并支持缓存', async () => {
  clearUpdateCheckCache();
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          tag_name: 'v9.9.9',
          name: 'Release v9.9.9',
          body: '更新说明内容',
          html_url: 'https://github.com/DNPMBHC/Palimpsest/releases/tag/v9.9.9',
          published_at: '2026-12-30T12:00:00Z',
        });
      },
    };
  };
  const mockExec = async () => ({ stdout: '0.3.0-rc.5\n' });

  const res1 = await checkPluginUpdate({
    pluginRoot: path.resolve(process.cwd()),
    fetchFn: mockFetch,
    execFileFn: mockExec,
    now: 1000,
  });
  assert.equal(res1.hasUpdate, true);
  assert.equal(res1.latestVersion, '9.9.9');
  assert.equal(res1.source, 'github-release');
  assert.equal(res1.dsh.version, '0.3.0-rc.5');
  assert.equal(res1.dsh.compatible, true);
  assert.equal(calls, 1);

  const res2 = await checkPluginUpdate({
    pluginRoot: path.resolve(process.cwd()),
    fetchFn: mockFetch,
    execFileFn: mockExec,
    now: 2000,
  });
  assert.equal(res2.cached, true);
  assert.equal(calls, 1);
});

test('checkPluginUpdate 在无 Release (404) 时回退 tags 并优雅处理异常', async () => {
  clearUpdateCheckCache();
  const resTag = await checkPluginUpdate({
    pluginRoot: path.resolve(process.cwd()),
    fetchFn: async (url) => {
      if (url.includes('/releases/latest')) {
        return { ok: false, status: 404, async text() { return '{}'; } };
      }
      if (url.includes('/tags')) {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify([{ name: 'v0.3.1' }, { name: 'v9.1.0' }, { name: 'not-semver' }]);
          },
        };
      }
      throw new Error(`unexpected url: ${url}`);
    },
    execFileFn: async () => { throw new Error('no cli'); },
    force: true,
  });
  assert.equal(resTag.source, 'github-tag');
  assert.equal(resTag.latestVersion, '9.1.0');
  assert.equal(resTag.hasUpdate, true);
  assert.equal(resTag.dsh.compatible, null);

  clearUpdateCheckCache();
  const resErr = await checkPluginUpdate({
    pluginRoot: path.resolve(process.cwd()),
    fetchFn: async () => {
      const e = new Error('timeout');
      e.name = 'AbortError';
      throw e;
    },
    execFileFn: async () => ({ stdout: '0.3.0-rc.5\n' }),
    force: true,
  });
  assert.equal(resErr.hasUpdate, false);
  assert.ok(resErr.error.includes('超时'));

  const info = await getSystemPluginInfo({
    pluginRoot: path.resolve(process.cwd()),
    execFileFn: async () => ({ stdout: '0.3.0-rc.5\n' }),
  });
  assert.equal(info.currentVersion, '0.4.0');
});
