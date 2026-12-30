import React, { useEffect, useState } from 'react';
import { palimpsestRpc } from './rpc.js';

const SOURCE_LABELS = {
  'github-release': 'GitHub Release',
  'github-tag': 'GitHub Tag',
  'github-main': 'GitHub main',
  none: '未获取',
};

const INSTALL_LABELS = {
  local: '本地开发目录（file:）',
  github: 'GitHub 仓库（github:）',
  npm: 'npm 注册表',
  unknown: '未知来源',
};

export default function UpdatePanel({ setParentNotice, setParentError }) {
  const [info, setInfo] = useState(null);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadInfo = async () => {
    try {
      const res = await palimpsestRpc('system:info', {});
      setInfo(res);
    } catch (err) {
      setParentError?.(err?.message || String(err));
    }
  };

  useEffect(() => {
    loadInfo();
  }, []);

  const handleCheck = async (force = true) => {
    setChecking(true);
    setParentError?.('');
    try {
      const res = await palimpsestRpc('system:checkUpdate', { force });
      setInfo(res);
      if (res?.error) {
        setParentError?.(res.error);
      } else if (res?.hasUpdate) {
        setParentNotice?.(`发现新版本 v${res.latestVersion}（当前 v${res.currentVersion}）`);
      } else if (res?.latestVersion) {
        setParentNotice?.(`当前已是最新版本 v${res.currentVersion}`);
      }
    } catch (err) {
      setParentError?.(err?.message || String(err));
    } finally {
      setChecking(false);
    }
  };

  const handleCopyCommand = async (cmd) => {
    if (!cmd) return;
    try {
      await navigator.clipboard?.writeText(cmd);
      setCopied(true);
      setParentNotice?.('已复制更新命令');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setParentNotice?.(`请手动复制：${cmd}`);
    }
  };

  const currentVersion = info?.currentVersion || '—';
  const latestVersion = info?.latestVersion || '';
  const hasUpdate = Boolean(info?.hasUpdate);
  const dsh = info?.dsh || {};
  const install = info?.installSource || {};
  const compatText =
    dsh.compatible === true
      ? '兼容'
      : dsh.compatible === false
        ? '不兼容（建议更新插件或切换 DSH 版本）'
        : '未能自动检测';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="plm-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="plm-card-row" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>Palimpsest 版本与 GitHub 更新</strong>
            <span className="plm-pill plm-mono">v{currentVersion}</span>
            {hasUpdate && (
              <span className="plm-pill" style={{ color: 'var(--plm-accent)', borderColor: 'var(--plm-accent)' }}>
                有更新：v{latestVersion}
              </span>
            )}
            {!hasUpdate && latestVersion && !info?.error && (
              <span className="plm-pill">已是最新</span>
            )}
          </div>
          <button
            type="button"
            className="plm-btn plm-btn-primary"
            disabled={checking}
            onClick={() => handleCheck(true)}
          >
            {checking ? '检测中…' : '检查更新'}
          </button>
        </div>

        <div style={{ fontSize: 12, color: 'var(--plm-fg-2)', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>
            仓库：<a className="plm-md-link" href={info?.repoUrl || 'https://github.com/DNPMBHC/Palimpsest'} target="_blank" rel="noreferrer">{info?.repoSlug || 'DNPMBHC/Palimpsest'}</a>
          </div>
          <div>
            安装来源：{INSTALL_LABELS[install.kind] || INSTALL_LABELS.unknown}
            {install.profile ? ` · profile: ${install.profile}` : ''}
          </div>
          {latestVersion && (
            <div>
              远端最新：<span className="plm-mono">v{latestVersion}</span>（来源：{SOURCE_LABELS[info?.source] || info?.source}）
              {info?.releaseUrl && (
                <>
                  {' · '}
                  <a className="plm-md-link" href={info.releaseUrl} target="_blank" rel="noreferrer">查看发布说明</a>
                </>
              )}
            </div>
          )}
          {info?.checkedAt && (
            <div style={{ color: 'var(--plm-fg-3)', fontSize: 11.5 }}>
              上次检测：{new Date(info.checkedAt).toLocaleString()}{info.cached ? '（缓存）' : ''}
            </div>
          )}
          {info?.error && (
            <div style={{ color: 'var(--plm-danger)', fontSize: 12 }}>{info.error}</div>
          )}
        </div>

        {info?.releaseNotes && (
          <pre
            className="plm-mono"
            style={{
              margin: 0,
              padding: 10,
              borderRadius: 8,
              background: 'var(--plm-bg-2)',
              fontSize: 11.5,
              maxHeight: 160,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {info.releaseNotes}
          </pre>
        )}

        {install.updateCommand && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <code
              className="plm-mono"
              style={{
                flex: 1,
                minWidth: 200,
                padding: '6px 10px',
                borderRadius: 6,
                background: 'var(--plm-bg-2)',
                fontSize: 11.5,
                wordBreak: 'break-all',
              }}
            >
              {install.updateCommand}
            </code>
            <button
              type="button"
              className="plm-btn"
              onClick={() => handleCopyCommand(install.updateCommand)}
            >
              {copied ? '已复制' : '复制更新命令'}
            </button>
          </div>
        )}
      </div>

      <div className="plm-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="plm-card-row" style={{ alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 13.5 }}>DeepSeek Harness 兼容性检测</strong>
          <span
            className="plm-pill"
            style={dsh.compatible === false ? { color: 'var(--plm-danger)', borderColor: 'var(--plm-danger)' } : undefined}
          >
            {compatText}
          </span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--plm-fg-2)', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>当前 DSH 版本：<span className="plm-mono">{dsh.version ? `v${dsh.version}` : '未检测到'}</span></div>
          <div>插件要求范围：<span className="plm-mono">{dsh.requiredRange || '未声明'}</span></div>
          <div style={{ color: 'var(--plm-fg-3)', fontSize: 11.5 }}>
            {info?.restartHint || '更新或重新构建后，请重启 DeepSeek Harness 或在插件页重载 Palimpsest 以生效。'}
          </div>
        </div>
      </div>
    </div>
  );
}
