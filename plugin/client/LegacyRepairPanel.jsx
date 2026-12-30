import React, { useEffect, useRef, useState } from 'react';
import { palimpsestRpc } from './rpc.js';

const GROUP_LABELS = {
  core: '核心文档（persona / human / style）',
  memory: '记忆文档去补丁与瘦身',
  structure: '结构规范与链接修复',
};

const ACTION_LABELS = {
  enrich_identity: '身份升级',
  write: '规范重构',
  archive: '归档瘦身',
  prune_patch: '去补丁瘦身',
  lint_fix: '结构修复',
  create: '补建索引',
};

export default function LegacyRepairPanel({
  bodyId,
  modelOverride = null,
  activeJob = null,
  refreshNonce = 0,
  onTaskStarted,
  onCancelTask,
  onChanged,
  onNotice,
  onError,
}) {
  const [scan, setScan] = useState(null);
  const [plans, setPlans] = useState([]);
  const [standards, setStandards] = useState(null);
  const [customRulesDraft, setCustomRulesDraft] = useState('');
  const [customRulesDirty, setCustomRulesDirty] = useState(false);
  const [savingRules, setSavingRules] = useState(false);

  const [modules, setModules] = useState({
    coreDocs: true,
    memoryPatches: true,
    structureLint: true,
    loreMigration: true,
  });
  const [busy, setBusy] = useState(false);
  const [deselectedByPlan, setDeselectedByPlan] = useState({});
  const [skipLoreByPlan, setSkipLoreByPlan] = useState({});
  const [skipExtrasByPlan, setSkipExtrasByPlan] = useState({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAll = async (targetBodyId = bodyId, { syncSelection = false } = {}) => {
    if (!targetBodyId) return;
    try {
      const [scanRes, plansRes, stdRes] = await Promise.all([
        palimpsestRpc('legacy:scan', { bodyId: targetBodyId }),
        palimpsestRpc('legacy:listPlans', { bodyId: targetBodyId }),
        palimpsestRpc('curator:getStandards', {}),
      ]);
      if (!mountedRef.current) return;
      setScan(scanRes);
      const nextPlans = Array.isArray(plansRes) ? plansRes : [];
      setPlans(nextPlans);
      // 自动取消勾选后台运行期间已发生变动的 stale 文件，防止应用时误撞乐观锁
      setDeselectedByPlan((prev) => {
        const next = { ...prev };
        for (const p of nextPlans) {
          if (!['pending_review', 'interrupted'].includes(p?.status)) continue;
          const stalePaths = (p.updates || []).filter((u) => u?.stale).map((u) => u.path);
          if (stalePaths.length > 0) {
            next[p.id] = [...new Set([...(next[p.id] || []), ...stalePaths])];
          }
        }
        return next;
      });
      setStandards(stdRes);
      if (!customRulesDirty) {
        setCustomRulesDraft(stdRes?.customRules || '');
      }
      if (syncSelection && scanRes?.recommendedModules) {
        setModules({
          coreDocs: Boolean(scanRes.recommendedModules.coreDocs),
          memoryPatches: Boolean(scanRes.recommendedModules.memoryPatches),
          structureLint: Boolean(scanRes.recommendedModules.structureLint),
          loreMigration: Boolean(scanRes.recommendedModules.loreMigration),
        });
      }
    } catch (err) {
      onError?.(err?.message || '扫描旧版数据失败');
    }
  };

  useEffect(() => {
    loadAll(bodyId, { syncSelection: true });
  }, [bodyId]);

  useEffect(() => {
    if (refreshNonce > 0) loadAll(bodyId, { syncSelection: false });
  }, [refreshNonce]);

  const handleSaveCustomRules = async () => {
    setSavingRules(true);
    try {
      await palimpsestRpc('settings:update', { customCurationRules: customRulesDraft });
      const stdRes = await palimpsestRpc('curator:getStandards', {});
      setStandards(stdRes);
      setCustomRulesDraft(stdRes?.customRules || '');
      setCustomRulesDirty(false);
      onNotice?.('已保存整理 AI 补充规则');
    } catch (err) {
      onError?.(err?.message || '保存整理规则失败');
    } finally {
      setSavingRules(false);
    }
  };

  const handleStartRepair = async (resumePlanId = '') => {
    if (!bodyId || busy || activeJob?.status === 'running') return;
    setBusy(true);
    onError?.('');
    try {
      await palimpsestRpc('legacy:startRepair', {
        bodyId,
        resumePlanId: resumePlanId || undefined,
        options: resumePlanId ? undefined : modules,
        customCurationRules: customRulesDraft,
        modelOverride,
      });
      onTaskStarted?.();
    } catch (err) {
      onError?.(err?.message || (resumePlanId ? '继续修复失败' : '启动旧版修复失败'));
    } finally {
      setBusy(false);
    }
  };

  const toggleFile = (planId, filePath) => {
    setDeselectedByPlan((prev) => {
      const cur = new Set(prev[planId] || []);
      if (cur.has(filePath)) cur.delete(filePath);
      else cur.add(filePath);
      return { ...prev, [planId]: [...cur] };
    });
  };

  const isRunning = activeJob?.status === 'running';
  const anySelected = modules.coreDocs || modules.memoryPatches || modules.structureLint || modules.loreMigration;
  const interruptedPlan = !isRunning ? plans.find((p) => p?.status === 'interrupted') || null : null;
  const interruptedCk = interruptedPlan?.checkpoint || null;
  const interruptedDeselected = new Set(deselectedByPlan[interruptedPlan?.id] || []);
  const interruptedSelectedPaths = (interruptedPlan?.updates || [])
    .map((u) => u.path)
    .filter((p) => !interruptedDeselected.has(p));
  const interruptedReadyCount =
    interruptedSelectedPaths.length +
    (interruptedPlan?.loreMigrationPlan && !skipLoreByPlan[interruptedPlan.id] ? 1 : 0) +
    (interruptedPlan?.extrasPatch?.userPersona?.name && !skipExtrasByPlan[interruptedPlan.id] ? 1 : 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 0. 首屏置顶中断恢复条：无论是否已产出部分结果，第一眼即可点「继续处理」 */}
      {interruptedPlan && (
        <div className="plm-card-banner is-pending">
          <div className="plm-card-banner-copy">
            <div className="plm-card-banner-title">
              上次旧版修复已中断（已完成 {interruptedCk?.completedUnits ?? 0}/{interruptedCk?.totalUnits ?? 0}）
            </div>
            <div className="plm-card-banner-meta">
              {interruptedPlan.interruptReason || '进度与配置已保留，可切换弹窗顶部模型后继续处理。'}
            </div>
          </div>
          <div className="plm-card-actions">
            <button
              type="button"
              className="plm-btn plm-btn-primary plm-btn-sm"
              disabled={busy || isRunning}
              onClick={() => handleStartRepair(interruptedPlan.id)}
            >
              继续处理
            </button>
            {interruptedReadyCount > 0 && (
              <button
                type="button"
                className="plm-btn plm-btn-subtle plm-btn-sm"
                disabled={busy || isRunning}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const applied = await palimpsestRpc('legacy:applyPlan', {
                      bodyId,
                      planId: interruptedPlan.id,
                      selectedPaths: interruptedSelectedPaths,
                      includeLoreMigration: Boolean(interruptedPlan.loreMigrationPlan) && !skipLoreByPlan[interruptedPlan.id],
                      includeExtrasPatch: Boolean(interruptedPlan.extrasPatch) && !skipExtrasByPlan[interruptedPlan.id],
                    });
                    onNotice?.(`已应用已完成项（更新 ${applied.appliedPaths?.length || 0} 项，支持一键撤销）`);
                    await loadAll(bodyId);
                    await onChanged?.();
                  } catch (err) {
                    onError?.(err?.message || '应用已完成项失败');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                应用已完成项 ({interruptedReadyCount})
              </button>
            )}
            <button
              type="button"
              className="plm-btn plm-btn-sm"
              disabled={busy || isRunning}
              onClick={async () => {
                setBusy(true);
                try {
                  await palimpsestRpc('legacy:rejectPlan', { bodyId, planId: interruptedPlan.id });
                  onNotice?.('已丢弃该中断修复草稿');
                  await loadAll(bodyId);
                } catch (err) {
                  onError?.(err?.message || '丢弃失败');
                } finally {
                  setBusy(false);
                }
              }}
            >
              丢弃
            </button>
          </div>
        </div>
      )}

      {/* 1. 紧凑全仓体检 + 修复范围 */}
      <div className="plm-org-card">
        <div className="plm-card-row">
          <div className="plm-view-h2">全仓旧版体检与修复</div>
          <button type="button" className="plm-btn plm-btn-sm" disabled={isRunning} onClick={() => loadAll(bodyId, { syncSelection: true })}>
            重新扫描
          </button>
        </div>

        {scan && (
          <>
            <div className="plm-stat-strip">
              <span className={`plm-pill ${scan.needsRepair ? 'plm-pill-info' : 'plm-pill-ok'}`}>
                {scan.needsRepair ? '发现可修复项' : '状态健康'}
              </span>
              {scan.totals.totalPatchCount > 0 && (
                <span className="plm-pill plm-pill-neutral">旧补丁 {scan.totals.totalPatchCount} 条</span>
              )}
              {scan.totals.patchedDocCount > 0 && (
                <span className="plm-pill plm-pill-neutral">含补丁记忆 {scan.totals.patchedDocCount} 份</span>
              )}
              {scan.core.style?.exists && (
                <span className="plm-pill plm-pill-neutral">旧版 style.md</span>
              )}
              {scan.totals.fixableLintCount > 0 && (
                <span className="plm-pill plm-pill-neutral">结构死链 {scan.totals.fixableLintCount} 处</span>
              )}
              {scan.totals.unmigratedLoreCount > 0 && (
                <span className="plm-pill plm-pill-neutral">待迁世界书 {scan.totals.unmigratedLoreCount} 条</span>
              )}
            </div>

            {scan.core.reasons?.length > 0 && (
              <div className="plm-view-meta">
                核心项：{scan.core.reasons.join('；')}
                {scan.core.suggestedUserName ? ` · 可同步称呼「${scan.core.suggestedUserName}」` : ''}
              </div>
            )}

            {scan.memory.patchedDocs?.length > 0 && (
              <details className="plm-org-fold">
                <summary>查看检出的 {scan.memory.patchedDocs.length} 份含补丁记忆文档</summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  {scan.memory.patchedDocs.slice(0, 12).map((doc) => (
                    <div key={doc.path} className="plm-org-quote" style={{ margin: 0 }}>
                      <div className="plm-stat-strip">
                        <span className="plm-org-diff-path">{doc.path}</span>
                        <span className="plm-pill">{doc.patchCount} 条</span>
                      </div>
                      {doc.samples?.map((s, idx) => (
                        <div key={idx} className="plm-view-meta" style={{ marginTop: 2 }}>• {s}</div>
                      ))}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7, paddingTop: 4 }}>
          <label className="plm-card-check">
            <input
              type="checkbox"
              checked={modules.coreDocs}
              disabled={isRunning}
              onChange={(e) => setModules((m) => ({ ...m, coreDocs: e.target.checked }))}
            />
            <span><strong>完善三大核心文档</strong>（规范 persona / human，融合并归档旧 style.md）</span>
          </label>
          <label className="plm-card-check">
            <input
              type="checkbox"
              checked={modules.memoryPatches}
              disabled={isRunning}
              onChange={(e) => setModules((m) => ({ ...m, memoryPatches: e.target.checked }))}
            />
            <span><strong>清理记忆文档旧补丁并瘦身</strong>（仅改认知层，原始事实账本只读不动）</span>
          </label>
          <label className="plm-card-check">
            <input
              type="checkbox"
              checked={modules.structureLint}
              disabled={isRunning}
              onChange={(e) => setModules((m) => ({ ...m, structureLint: e.target.checked }))}
            />
            <span><strong>修复结构规范与失效链接</strong>（frontmatter、目录索引与相对路径）</span>
          </label>
          {scan?.loreMigration?.available && (
            <label className="plm-card-check">
              <input
                type="checkbox"
                checked={modules.loreMigration}
                disabled={isRunning}
                onChange={(e) => setModules((m) => ({ ...m, loreMigration: e.target.checked }))}
              />
              <span><strong>迁移旧静态世界书</strong>（将 {scan.loreMigration.count} 条背景迁入世界书引擎）</span>
            </label>
          )}
        </div>

        <details className="plm-org-fold">
          <summary>整理 AI 系统提示词标准与补充规则（全局生效）</summary>
          <div className="plm-org-options" style={{ marginTop: 8 }}>
            {standards && (
              <pre className="plm-card-raw-pre" style={{ maxHeight: 160 }}>
                {`${standards.coreRulesText}\n\n${standards.memoryRulesText}`}
              </pre>
            )}
            <label className="plm-field">
              <span className="plm-field-label">补充整理规则（可选）</span>
              <textarea
                className="plm-textarea"
                rows={2}
                placeholder="例如：human.md 工作项目只保留今年在推进的；人物关系控制在 800 字内…"
                value={customRulesDraft}
                disabled={isRunning || savingRules}
                onChange={(e) => {
                  setCustomRulesDraft(e.target.value);
                  setCustomRulesDirty(true);
                }}
              />
            </label>
            <div className="plm-org-footer-actions">
              <button
                type="button"
                className="plm-btn plm-btn-subtle plm-btn-sm"
                disabled={!customRulesDirty || savingRules || isRunning}
                onClick={handleSaveCustomRules}
              >
                {savingRules ? '保存中…' : customRulesDirty ? '保存补充规则' : '已保存'}
              </button>
            </div>
          </div>
        </details>

        <div className="plm-org-footer-actions">
          {isRunning && activeJob?.id && (
            <button type="button" className="plm-btn plm-btn-sm" onClick={() => onCancelTask?.(activeJob.id)}>
              取消任务
            </button>
          )}
          <button
            type="button"
            className="plm-btn plm-btn-primary plm-btn-sm"
            disabled={isRunning || busy || !anySelected}
            onClick={() => handleStartRepair('')}
          >
            {isRunning ? `后台修复中 (${activeJob.progress || 0}%)…` : '生成修复方案'}
          </button>
        </div>
      </div>

      {/* 2. 待审与中断修复方案（支持断点续跑、先应用已完成项与整包撤销） */}
      {plans.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="plm-field-label">修复方案记录</div>
          {plans.slice(0, 8).map((plan) => {
            const isInterrupted = plan.status === 'interrupted';
            const isPending = plan.status === 'pending_review';
            const isActionable = isPending || isInterrupted;
            const ck = plan.checkpoint || null;
            const statusText = plan.undoneAt
              ? '已撤销'
              : isInterrupted
                ? `已中断 (${ck?.completedUnits ?? 0}/${ck?.totalUnits ?? 0})`
                : plan.status === 'running'
                  ? '运行中'
                  : isPending
                    ? '待审阅'
                    : plan.status === 'applied'
                      ? '已应用'
                      : '已略过';
            const deselected = new Set(deselectedByPlan[plan.id] || []);
            const allPaths = (plan.updates || []).map((u) => u.path);
            const selectedPaths = allPaths.filter((p) => !deselected.has(p));
            const includeLore = Boolean(plan.loreMigrationPlan) && !skipLoreByPlan[plan.id];
            const includeExtras = Boolean(plan.extrasPatch) && !skipExtrasByPlan[plan.id];
            const failedCount = Object.keys(ck?.failedMemoryPaths || {}).length;
            const groups = ['core', 'memory', 'structure']
              .map((g) => ({ key: g, label: GROUP_LABELS[g], items: (plan.updates || []).filter((u) => u.group === g) }))
              .filter((g) => g.items.length > 0);

            return (
              <div key={plan.id} className={`plm-org-report ${isActionable ? 'is-pending' : ''}`}>
                <details open={isActionable || undefined}>
                  <summary className="plm-org-report-head" style={{ cursor: 'pointer' }}>
                    <span className="plm-org-report-badges">
                      <span className={`plm-pill ${isActionable ? 'plm-pill-info' : plan.status === 'applied' && !plan.undoneAt ? 'plm-pill-ok' : ''}`}>
                        {statusText}
                      </span>
                      <span className="plm-view-body" style={{ color: 'var(--plm-fg)', fontWeight: 500 }}>
                        {plan.summary?.slice(0, 56) || '旧版数据修复方案'}
                      </span>
                    </span>
                    <span className="plm-view-meta">{plan.createdAt?.slice(0, 10)} · 展开/收起</span>
                  </summary>

                  <div className="plm-org-options" style={{ marginTop: 10 }}>
                    {isInterrupted && (
                      <div className="plm-alert-inline">
                        <span style={{ flex: 1 }}>
                          {plan.interruptReason || '上次修复已中断，已完成进度已保留；可切换顶部模型后点「继续修复」从断点接着跑，或直接应用已完成项。'}
                        </span>
                      </div>
                    )}

                    <div className="plm-stat-strip">
                      <span className="plm-pill">已产出 {plan.stats?.totalFiles || 0} 份</span>
                      {(plan.stats?.estimatedPatchesRemoved || 0) > 0 && (
                        <span className="plm-pill plm-pill-ok">清补丁 {plan.stats.estimatedPatchesRemoved} 条</span>
                      )}
                      {Number.isFinite(plan.stats?.totalCharDelta) && plan.stats.totalCharDelta !== 0 && (
                        <span className="plm-pill">
                          {plan.stats.totalCharDelta > 0 ? `+${plan.stats.totalCharDelta}` : plan.stats.totalCharDelta} 字
                        </span>
                      )}
                      {plan.stats?.styleArchived && <span className="plm-pill">归档旧 style.md</span>}
                      {(plan.stats?.loreMigratedCount || 0) > 0 && (
                        <span className="plm-pill">迁世界书 {plan.stats.loreMigratedCount} 条</span>
                      )}
                      {failedCount > 0 && (
                        <span className="plm-pill plm-pill-info">{failedCount} 份单文档暂未完成</span>
                      )}
                    </div>

                    {plan.warnings?.length > 0 && (
                      <div className="plm-notice-inline">
                        <span>{plan.warnings.join('；')}</span>
                      </div>
                    )}

                    {groups.map((grp) => (
                      <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="plm-field-label">{grp.label}（{grp.items.length}）</div>
                        {grp.items.map((u) => {
                          const checked = !deselected.has(u.path);
                          return (
                            <div key={u.path} className="plm-org-diff-box">
                              <div className="plm-org-diff-meta">
                                <div className="plm-card-row">
                                  <label className="plm-card-check" style={{ fontWeight: 500, color: 'var(--plm-fg)' }}>
                                    {isActionable && (
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={Boolean(u.stale)}
                                        onChange={() => toggleFile(plan.id, u.path)}
                                      />
                                    )}
                                    <span className="plm-org-diff-path">{u.path}</span>
                                    <span className="plm-pill">{ACTION_LABELS[u.action] || u.action}</span>
                                    {u.stale && <span className="plm-pill plm-pill-info">已变动·跳过</span>}
                                  </label>
                                  <span className="plm-view-meta">
                                    {u.beforeChars} → {u.afterChars} 字（{u.charDelta > 0 ? `+${u.charDelta}` : u.charDelta}）
                                  </span>
                                </div>
                                {u.reason && <div style={{ marginTop: 4 }}>{u.reason}</div>}
                                {u.removedItems?.length > 0 && (
                                  <div className="plm-view-meta" style={{ marginTop: 3 }}>
                                    移除：{u.removedItems.join('；')}
                                  </div>
                                )}
                              </div>
                              {(u.removedLines?.length > 0 || u.addedLines?.length > 0) && (
                                <details className="plm-org-fold" style={{ padding: '6px 11px 8px' }}>
                                  <summary className="plm-view-meta">
                                    查看差异（删 {u.removedLines?.length || 0} / 增 {u.addedLines?.length || 0} 行）
                                  </summary>
                                  <div className="plm-org-diff-scroll">
                                    {(u.removedLines || []).slice(0, 20).map((line, i) => (
                                      <div key={`d-${i}`} className="plm-diff-row is-del">- {line}</div>
                                    ))}
                                    {(u.addedLines || []).slice(0, 20).map((line, i) => (
                                      <div key={`a-${i}`} className="plm-diff-row is-add">+ {line}</div>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}

                    {plan.loreMigrationPlan && (
                      <label className="plm-card-check">
                        {isActionable && (
                          <input
                            type="checkbox"
                            checked={includeLore}
                            onChange={(e) => setSkipLoreByPlan((prev) => ({ ...prev, [plan.id]: !e.target.checked }))}
                          />
                        )}
                        <span>
                          迁移 {plan.loreMigrationPlan.added} 条旧背景至世界书（{plan.loreMigrationPlan.entryNames.slice(0, 4).join('、')}）
                        </span>
                      </label>
                    )}

                    {plan.extrasPatch?.userPersona?.name && (
                      <label className="plm-card-check">
                        {isActionable && (
                          <input
                            type="checkbox"
                            checked={includeExtras}
                            onChange={(e) => setSkipExtrasByPlan((prev) => ({ ...prev, [plan.id]: !e.target.checked }))}
                          />
                        )}
                        <span>{plan.extrasPatch.reason}</span>
                      </label>
                    )}

                    {isActionable && (
                      <div className="plm-org-footer-actions">
                        <button
                          type="button"
                          className="plm-btn plm-btn-sm"
                          disabled={busy || isRunning}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await palimpsestRpc('legacy:rejectPlan', { bodyId, planId: plan.id });
                              onNotice?.(isInterrupted ? '已丢弃该中断修复草稿' : '已略过该修复方案');
                              await loadAll(bodyId);
                            } catch (err) {
                              onError?.(err?.message || '操作失败');
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          {isInterrupted ? '丢弃' : '略过'}
                        </button>
                        {(isInterrupted || failedCount > 0) && (
                          <button
                            type="button"
                            className={`plm-btn plm-btn-sm ${isInterrupted ? 'plm-btn-primary' : 'plm-btn-subtle'}`}
                            disabled={busy || isRunning}
                            onClick={() => handleStartRepair(plan.id)}
                          >
                            {isInterrupted ? '继续处理（断点续跑）' : `继续补修 (${failedCount})`}
                          </button>
                        )}
                        {(selectedPaths.length > 0 || includeLore || includeExtras) && (
                          <button
                            type="button"
                            className={`plm-btn plm-btn-sm ${isInterrupted ? 'plm-btn-subtle' : 'plm-btn-primary'}`}
                            disabled={busy || isRunning}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                const applied = await palimpsestRpc('legacy:applyPlan', {
                                  bodyId,
                                  planId: plan.id,
                                  selectedPaths,
                                  includeLoreMigration: includeLore,
                                  includeExtrasPatch: includeExtras,
                                });
                                onNotice?.(`旧版修复已完成（更新 ${applied.appliedPaths?.length || 0} 项，支持一键撤销）`);
                                await loadAll(bodyId);
                                await onChanged?.();
                              } catch (err) {
                                onError?.(err?.message || '应用修复失败');
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            {busy
                              ? '应用中…'
                              : isInterrupted
                                ? `应用已完成项 (${selectedPaths.length + (includeLore ? 1 : 0) + (includeExtras ? 1 : 0)})`
                                : `确认应用 (${selectedPaths.length + (includeLore ? 1 : 0) + (includeExtras ? 1 : 0)})`}
                          </button>
                        )}
                      </div>
                    )}

                    {plan.status === 'applied' && plan.backupId && !plan.undoneAt && (
                      <div className="plm-org-footer-actions" style={{ justifyContent: 'flex-start' }}>
                        <button
                          type="button"
                          className="plm-btn plm-btn-subtle plm-btn-sm"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await palimpsestRpc('legacy:undoRepair', { bodyId, planId: plan.id });
                              onNotice?.('已一键撤销本次旧版修复，全部文件已原样恢复');
                              await loadAll(bodyId);
                              await onChanged?.();
                            } catch (err) {
                              onError?.(err?.message || '撤销修复失败');
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          一键整包撤销
                        </button>
                      </div>
                    )}
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
