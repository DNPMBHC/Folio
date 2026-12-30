import React, { useEffect, useRef, useState } from 'react';
import CharacterCard from './CharacterCard.jsx';
import { palimpsestRpc } from './rpc.js';

export const CHARACTER_SECTIONS = [
  {
    id: 'card',
    label: '身份与对话示例',
    desc: '写实日常 6 分区、可视化示例卡片与酒馆卡导入导出',
  },
  {
    id: 'lorebook',
    label: '世界书',
    desc: '聊到关键词 0ms 触发背景设定，支持常驻条目与导入导出',
  },
  {
    id: 'persona_notes',
    label: '我的身份与场景便签',
    desc: '我在 TA 眼里的称呼与定位、默认便签、开场白与防防御底部指令',
  },
  {
    id: 'journal',
    label: 'TA 的日常与想法',
    desc: '直观浏览与维护角色近期生活切片与独立观点',
  },
  {
    id: 'sandbox',
    label: '无痕试聊与透视',
    desc: '零记忆污染抗防御压力试聊，实时查看 Prompt 组装与 Token',
  },
];

const STRESS_PROMPTS = [
  { label: '测吐槽敷衍', text: '你刚才那句听着好敷衍，像在给我念标准答案一样。' },
  { label: '测情绪低落', text: '今天真的累垮了，啥都不想干，别给我讲道理也别提建议。' },
  { label: '测意见分歧', text: '我觉得你这个想法太理想化了，现实里根本行不通。' },
  { label: '测日常闲聊', text: '刚下班路过楼下买了一份炒面，你最近都在忙什么？' },
];

const EMPTY_LORE_DRAFT = {
  id: '',
  name: '',
  enabled: true,
  constant: false,
  selective: false,
  keysText: '',
  secondaryKeysText: '',
  caseSensitive: false,
  useRegex: false,
  priority: 100,
  content: '',
};

function toLoreDraft(entry) {
  if (!entry) return { ...EMPTY_LORE_DRAFT };
  return {
    id: entry.id || '',
    name: entry.name || '',
    enabled: entry.enabled !== false,
    constant: Boolean(entry.constant),
    selective: Boolean(entry.selective),
    keysText: (entry.keys || []).join(', '),
    secondaryKeysText: (entry.secondaryKeys || []).join(', '),
    caseSensitive: Boolean(entry.caseSensitive),
    useRegex: Boolean(entry.useRegex),
    priority: Number(entry.priority ?? 100),
    content: entry.content || '',
  };
}

export default function CharacterWorkbench({
  bodyId,
  agentName = '',
  tagline = '',
  identityProfile = null,
  modelsInfo = null,
  section = 'card',
  onSelectSection,
  onOpenAudit,
  onOpenLegacy,
  onChanged,
  onNotice,
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // 1) 核心 persona.md
  const [personaRaw, setPersonaRaw] = useState('');
  const [personaDirty, setPersonaDirty] = useState(false);

  // 2) 世界书 lorebook.json
  const [lorebook, setLorebook] = useState({ version: 1, scanDepth: 4, tokenBudget: 1800, entries: [] });
  const [selectedLoreId, setSelectedLoreId] = useState('');
  const [loreDraft, setLoreDraft] = useState({ ...EMPTY_LORE_DRAFT });
  const [loreTestText, setLoreTestText] = useState('');
  const [loreTestResult, setLoreTestResult] = useState(null);
  const loreFileRef = useRef(null);

  // 3) 我的身份卡 + 场景便签 + 情景/开场白/尾部指令
  const [extras, setExtras] = useState({
    scenario: '',
    firstMes: '',
    alternateGreetings: [],
    systemPromptOverride: '',
    postHistoryInstructions: '',
    defaultAuthorNote: '',
    userPersona: { name: '', description: '', relationshipHint: '' },
  });
  const [extrasDirty, setExtrasDirty] = useState(false);

  // 4) TA 的日常与想法
  const [lifeItems, setLifeItems] = useState([]);
  const [thoughtItems, setThoughtItems] = useState([]);
  const [newLifeText, setNewLifeText] = useState('');
  const [newThoughtText, setNewThoughtText] = useState('');
  const [journalDirty, setJournalDirty] = useState(false);

  // 5) 无痕试聊 & Prompt 透视
  const [sandboxMsgs, setSandboxMsgs] = useState([]);
  const [sandboxInput, setSandboxInput] = useState('');
  const [sandboxNote, setSandboxNote] = useState('');
  const [sandboxModelKey, setSandboxModelKey] = useState('__default__');
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [inspectSample, setInspectSample] = useState('');
  const [inspection, setInspection] = useState(null);

  const loadWorkspace = async (targetBodyId = bodyId) => {
    if (!targetBodyId) return;
    setLoading(true);
    setError('');
    try {
      const [fileRes, extrasRes, loreRes, journalRes] = await Promise.all([
        palimpsestRpc('memory:read', { bodyId: targetBodyId, path: 'persona.md' }).catch(() => ({ raw: '' })),
        palimpsestRpc('persona:getExtras', { bodyId: targetBodyId }),
        palimpsestRpc('lorebook:get', { bodyId: targetBodyId }),
        palimpsestRpc('persona:getSelfJournal', { bodyId: targetBodyId }),
      ]);
      setPersonaRaw(fileRes?.raw || '');
      setPersonaDirty(false);
      setExtras(extrasRes || {});
      setExtrasDirty(false);
      const lb = loreRes || { version: 1, scanDepth: 4, tokenBudget: 1800, entries: [] };
      setLorebook(lb);
      if (lb.entries?.length > 0) {
        const keep = lb.entries.find((e) => e.id === selectedLoreId) || lb.entries[0];
        setSelectedLoreId(keep.id);
        setLoreDraft(toLoreDraft(keep));
      } else {
        setSelectedLoreId('');
        setLoreDraft({ ...EMPTY_LORE_DRAFT });
      }
      setLifeItems(journalRes?.life || []);
      setThoughtItems(journalRes?.thoughts || []);
      setJournalDirty(false);
      setSandboxNote(extrasRes?.defaultAuthorNote || '');
    } catch (err) {
      setError(err?.message || '加载角色配置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSandboxMsgs([]);
    setInspection(null);
    setLoreTestResult(null);
    loadWorkspace(bodyId);
  }, [bodyId]);

  useEffect(() => {
    if (section === 'sandbox' && bodyId && !inspection) {
      palimpsestRpc('persona:inspectPrompt', {
        bodyId,
        sampleMessage: inspectSample,
        authorNoteOverride: sandboxNote,
      }).then(setInspection).catch(() => {});
    }
  }, [section, bodyId]);

  const resolveSandboxModel = () => {
    if (sandboxModelKey === '__default__') return null;
    const [provider, model] = sandboxModelKey.split('::');
    return provider && model ? { provider, model } : null;
  };

  const handleSavePersona = async () => {
    if (!bodyId) return;
    setSaving(true);
    setError('');
    try {
      await palimpsestRpc('memory:write', { bodyId, path: 'persona.md', content: personaRaw });
      setPersonaDirty(false);
      onNotice?.('角色卡已保存，下一轮对话立即生效');
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '保存角色卡失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveExtras = async () => {
    if (!bodyId) return;
    setSaving(true);
    setError('');
    try {
      const saved = await palimpsestRpc('persona:saveExtras', { bodyId, extras });
      setExtras(saved);
      setExtrasDirty(false);
      onNotice?.('我的身份、场景便签与开场白配置已保存');
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '保存配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveJournal = async () => {
    if (!bodyId) return;
    setSaving(true);
    setError('');
    try {
      await palimpsestRpc('persona:saveSelfJournal', { bodyId, life: lifeItems, thoughts: thoughtItems });
      setJournalDirty(false);
      onNotice?.('TA 的日常与想法已更新');
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '保存日常失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveLoreEntry = async () => {
    if (!bodyId) return;
    setSaving(true);
    setError('');
    try {
      const res = await palimpsestRpc('lorebook:upsertEntry', {
        bodyId,
        entry: {
          id: loreDraft.id || undefined,
          name: loreDraft.name,
          enabled: loreDraft.enabled,
          constant: loreDraft.constant,
          selective: loreDraft.selective,
          keys: loreDraft.keysText.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean),
          secondaryKeys: loreDraft.secondaryKeysText.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean),
          caseSensitive: loreDraft.caseSensitive,
          useRegex: loreDraft.useRegex,
          priority: Number(loreDraft.priority || 100),
          content: loreDraft.content,
        },
      });
      setLorebook(res.lorebook);
      setSelectedLoreId(res.entry.id);
      setLoreDraft(toLoreDraft(res.entry));
      onNotice?.(`世界书条目「${res.entry.name}」已保存`);
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '保存世界书条目失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLoreEntry = async (entryId) => {
    if (!bodyId || !entryId) return;
    setSaving(true);
    setError('');
    try {
      const res = await palimpsestRpc('lorebook:deleteEntry', { bodyId, entryId });
      setLorebook(res.lorebook);
      const next = res.lorebook.entries?.[0] || null;
      setSelectedLoreId(next?.id || '');
      setLoreDraft(toLoreDraft(next));
      onNotice?.('已删除世界书条目');
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '删除条目失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLoreEnabled = async (entry) => {
    if (!bodyId || !entry?.id) return;
    try {
      const res = await palimpsestRpc('lorebook:upsertEntry', {
        bodyId,
        entry: { ...entry, enabled: !entry.enabled },
      });
      setLorebook(res.lorebook);
      if (selectedLoreId === entry.id) setLoreDraft(toLoreDraft(res.entry));
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '切换条目状态失败');
    }
  };

  const handleSaveLoreMeta = async (patch) => {
    if (!bodyId) return;
    const next = { ...lorebook, ...patch };
    setLorebook(next);
    try {
      const saved = await palimpsestRpc('lorebook:save', { bodyId, lorebook: next });
      setLorebook(saved);
    } catch (err) {
      setError(err?.message || '保存世界书设置失败');
    }
  };

  const handleTestLore = async () => {
    if (!bodyId) return;
    setError('');
    try {
      const res = await palimpsestRpc('lorebook:testMatch', { bodyId, text: loreTestText });
      setLoreTestResult(res);
    } catch (err) {
      setError(err?.message || '测试命中失败');
    }
  };

  const handleImportLoreFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !bodyId) return;
    setSaving(true);
    setError('');
    try {
      const text = await file.text();
      const res = await palimpsestRpc('lorebook:import', { bodyId, text, mode: 'merge' });
      setLorebook(res.lorebook);
      const first = res.lorebook.entries?.[0] || null;
      if (first) {
        setSelectedLoreId(first.id);
        setLoreDraft(toLoreDraft(first));
      }
      onNotice?.(`已导入 ${res.importedCount} 条世界书（新增 ${res.added} / 更新 ${res.updated}）`);
      await onChanged?.();
    } catch (err) {
      setError(err?.message || '导入世界书 JSON 失败');
    } finally {
      setSaving(false);
    }
  };

  const handleExportLore = async () => {
    if (!bodyId) return;
    try {
      const { filename, worldInfo } = await palimpsestRpc('lorebook:export', { bodyId });
      const blob = new Blob([JSON.stringify(worldInfo, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'world_info.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotice?.(`已导出 ${a.download}`);
    } catch (err) {
      setError(err?.message || '导出世界书失败');
    }
  };

  const handleInspectPrompt = async (sampleOverride = null) => {
    if (!bodyId) return;
    setError('');
    try {
      const res = await palimpsestRpc('persona:inspectPrompt', {
        bodyId,
        sampleMessage: sampleOverride !== null ? sampleOverride : inspectSample,
        authorNoteOverride: sandboxNote,
      });
      setInspection(res);
    } catch (err) {
      setError(err?.message || '生成 Prompt 透视失败');
    }
  };

  const handleSendSandbox = async (presetText = '') => {
    const text = String(presetText || sandboxInput).trim();
    if (!text || !bodyId || sandboxBusy) return;
    const nextMsgs = [...sandboxMsgs, { role: 'user', text }];
    setSandboxMsgs(nextMsgs);
    if (!presetText) setSandboxInput('');
    setInspectSample(text);
    setSandboxBusy(true);
    setError('');
    try {
      const res = await palimpsestRpc('persona:sandboxChat', {
        bodyId,
        messages: nextMsgs.map((m) => ({ role: m.role, text: m.text })),
        authorNoteOverride: sandboxNote,
        modelOverride: resolveSandboxModel(),
      });
      setSandboxMsgs([
        ...nextMsgs,
        {
          role: 'assistant',
          text: res.reply || '（模型返回为空）',
          slopCheck: res.slopCheck || null,
          collected: false,
        },
      ]);
      if (res.inspection) setInspection(res.inspection);
    } catch (err) {
      setError(err?.message || '无痕试聊调用失败');
    } finally {
      setSandboxBusy(false);
    }
  };

  const matchedIds = new Set((loreTestResult?.matchedEntries || []).map((e) => e.id));
  const matchedKeyMap = new Map((loreTestResult?.matchedEntries || []).map((e) => [e.id, new Set(e.matchedKeys || [])]));

  return (
    <div className="plm-wb-shell">
      <div className="plm-wb-header">
        <div className="plm-wb-subtabs" role="tablist" aria-label="性格工作台分区">
          {CHARACTER_SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={section === s.id}
              className={`plm-wb-subtab ${section === s.id ? 'is-active' : ''}`}
              onClick={() => onSelectSection?.(s.id)}
            >
              <span>{s.label}</span>
              {s.id === 'lorebook' && lorebook.entries.length > 0 && (
                <span className="plm-wb-count">{lorebook.entries.length}</span>
              )}
              {s.id === 'journal' && (lifeItems.length + thoughtItems.length) > 0 && (
                <span className="plm-wb-count">{lifeItems.length + thoughtItems.length}</span>
              )}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {section === 'card' && (
            <button
              type="button"
              className={`plm-btn plm-btn-sm ${personaDirty ? 'plm-btn-primary' : ''}`}
              disabled={saving || !personaDirty}
              onClick={handleSavePersona}
            >
              {saving ? '保存中…' : personaDirty ? '保存角色卡' : '已保存'}
            </button>
          )}
          {section === 'persona_notes' && (
            <button
              type="button"
              className={`plm-btn plm-btn-sm ${extrasDirty ? 'plm-btn-primary' : ''}`}
              disabled={saving || !extrasDirty}
              onClick={handleSaveExtras}
            >
              {saving ? '保存中…' : extrasDirty ? '保存配置' : '已保存'}
            </button>
          )}
          {section === 'journal' && (
            <button
              type="button"
              className={`plm-btn plm-btn-sm ${journalDirty ? 'plm-btn-primary' : ''}`}
              disabled={saving || !journalDirty}
              onClick={handleSaveJournal}
            >
              {saving ? '保存中…' : journalDirty ? '保存日常' : '已保存'}
            </button>
          )}
        </div>
      </div>

      <div className="plm-wb-body">
        <div className="plm-wb-container">
          {error && (
            <div className="plm-alert-inline">
              <span>{error}</span>
              <button type="button" className="plm-btn plm-btn-sm" onClick={() => setError('')}>关闭</button>
            </div>
          )}

          {loading ? (
            <div className="plm-view-meta" style={{ padding: 20 }}>正在加载角色设定…</div>
          ) : section === 'card' ? (
            <CharacterCard
              compact
              value={personaRaw}
              onChange={(next) => {
                setPersonaRaw(next);
                setPersonaDirty(true);
              }}
              bodyId={bodyId}
              agentName={agentName}
              tagline={tagline}
              identityProfile={identityProfile}
              modelsInfo={modelsInfo}
              onImported={async () => {
                await loadWorkspace(bodyId);
                await onChanged?.();
              }}
              onOpenAudit={onOpenAudit}
              onOpenLegacy={onOpenLegacy}
              onNotice={onNotice}
            />
          ) : section === 'lorebook' ? (
            <>
              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">确定性世界书（World Info / Lorebook）</div>
                    <div className="plm-wb-section-sub">
                      聊到对应关键词时 0ms 精准注入背景，不聊时 0 Token 占用；支持常驻背景、正则、次级关键词与 SillyTavern World Info 导入导出。
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="plm-btn plm-btn-sm"
                      onClick={() => {
                        setSelectedLoreId('__new__');
                        setLoreDraft({ ...EMPTY_LORE_DRAFT });
                      }}
                    >
                      新建条目
                    </button>
                    <button type="button" className="plm-btn plm-btn-sm" onClick={() => loreFileRef.current?.click()}>
                      导入 JSON
                    </button>
                    <button type="button" className="plm-btn plm-btn-sm" onClick={handleExportLore} disabled={lorebook.entries.length === 0}>
                      导出 JSON
                    </button>
                    <input
                      ref={loreFileRef}
                      type="file"
                      accept=".json,application/json"
                      style={{ display: 'none' }}
                      onChange={handleImportLoreFile}
                    />
                  </div>
                </div>

                <div className="plm-lore-test-bar">
                  <input
                    className="plm-input"
                    style={{ flex: 1, minWidth: 220 }}
                    placeholder="输入一句模拟聊天内容，测试会触发哪些世界书条目…"
                    value={loreTestText}
                    onChange={(e) => setLoreTestText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleTestLore(); }}
                  />
                  <button type="button" className="plm-btn plm-btn-subtle plm-btn-sm" onClick={handleTestLore}>
                    测试命中
                  </button>
                  <label className="plm-card-check" style={{ fontSize: 12 }}>
                    <span>扫描轮数</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      className="plm-input"
                      style={{ width: 58, padding: '4px 6px', fontSize: 12 }}
                      value={lorebook.scanDepth}
                      onChange={(e) => handleSaveLoreMeta({ scanDepth: Number(e.target.value) || 4 })}
                    />
                  </label>
                  <label className="plm-card-check" style={{ fontSize: 12 }}>
                    <span>Token 上限</span>
                    <input
                      type="number"
                      min={200}
                      max={12000}
                      step={100}
                      className="plm-input"
                      style={{ width: 76, padding: '4px 6px', fontSize: 12 }}
                      value={lorebook.tokenBudget}
                      onChange={(e) => handleSaveLoreMeta({ tokenBudget: Number(e.target.value) || 1800 })}
                    />
                  </label>
                </div>

                {loreTestResult && (
                  <div className="plm-notice-inline">
                    <span>
                      命中 {loreTestResult.matchedEntries.length} 条按需条目（约 {loreTestResult.totalDynamicTokens} Token）
                      {loreTestResult.constantEntries.length > 0 ? `，另有 ${loreTestResult.constantEntries.length} 条常驻条目始终生效` : ''}
                      {loreTestResult.matchedEntries.length > 0
                        ? `：${loreTestResult.matchedEntries.map((e) => `${e.name}[${e.matchedKeys.join('/')}]`).join('、')}`
                        : '。'}
                    </span>
                    <button type="button" className="plm-btn plm-btn-sm" onClick={() => setLoreTestResult(null)}>清除</button>
                  </div>
                )}
              </div>

              <div className="plm-lore-layout">
                <div className="plm-lore-list">
                  {lorebook.entries.length === 0 ? (
                    <div className="plm-wb-section">
                      <div className="plm-view-meta">还没有世界书条目。可点「新建条目」添加重要朋友、共同梗或专属背景，也可直接导入酒馆 World Info JSON。</div>
                    </div>
                  ) : (
                    lorebook.entries.map((entry) => {
                      const isHit = matchedIds.has(entry.id);
                      const hitKeys = matchedKeyMap.get(entry.id) || new Set();
                      return (
                        <div
                          key={entry.id}
                          role="button"
                          tabIndex={0}
                          className={`plm-lore-item ${selectedLoreId === entry.id ? 'is-active' : ''} ${!entry.enabled ? 'is-disabled' : ''} ${isHit ? 'is-matched' : ''}`}
                          onClick={() => {
                            setSelectedLoreId(entry.id);
                            setLoreDraft(toLoreDraft(entry));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setSelectedLoreId(entry.id);
                              setLoreDraft(toLoreDraft(entry));
                            }
                          }}
                        >
                          <div className="plm-lore-item-head">
                            <span className="plm-lore-item-title">{entry.name}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              {entry.constant && <span className="plm-pill plm-pill-info">常驻</span>}
                              <input
                                type="checkbox"
                                checked={entry.enabled}
                                title={entry.enabled ? '已启用' : '已停用'}
                                onClick={(e) => e.stopPropagation()}
                                onChange={() => handleToggleLoreEnabled(entry)}
                              />
                            </div>
                          </div>
                          <div className="plm-lore-keys">
                            {(entry.keys || []).slice(0, 6).map((k) => (
                              <span key={k} className={`plm-lore-key-chip ${hitKeys.has(k) ? 'is-hit' : ''}`}>{k}</span>
                            ))}
                            {entry.constant && entry.keys.length === 0 && (
                              <span className="plm-lore-key-chip">始终生效</span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="plm-wb-section">
                  <div className="plm-wb-section-head">
                    <div className="plm-wb-section-title">{loreDraft.id ? '编辑条目' : '新建世界书条目'}</div>
                    {loreDraft.id && (
                      <button
                        type="button"
                        className="plm-btn plm-btn-sm"
                        disabled={saving}
                        onClick={() => handleDeleteLoreEntry(loreDraft.id)}
                      >
                        删除条目
                      </button>
                    )}
                  </div>

                  <label className="plm-field">
                    <span className="plm-field-label">条目名称</span>
                    <input
                      className="plm-input"
                      placeholder="例如：老城区咖啡馆 / 共同黑话 / 宠物橘猫"
                      value={loreDraft.name}
                      onChange={(e) => setLoreDraft((d) => ({ ...d, name: e.target.value }))}
                    />
                  </label>

                  <div className="plm-card-row">
                    <label className="plm-card-check">
                      <input
                        type="checkbox"
                        checked={loreDraft.enabled}
                        onChange={(e) => setLoreDraft((d) => ({ ...d, enabled: e.target.checked }))}
                      />
                      <span>启用此条目</span>
                    </label>
                    <label className="plm-card-check">
                      <input
                        type="checkbox"
                        checked={loreDraft.constant}
                        onChange={(e) => setLoreDraft((d) => ({ ...d, constant: e.target.checked }))}
                      />
                      <span>常驻生效（不依赖关键词，写入稳定前缀）</span>
                    </label>
                    <label className="plm-card-check">
                      <span>优先级</span>
                      <input
                        type="number"
                        className="plm-input"
                        style={{ width: 68, padding: '4px 6px', fontSize: 12 }}
                        value={loreDraft.priority}
                        onChange={(e) => setLoreDraft((d) => ({ ...d, priority: Number(e.target.value) || 100 }))}
                      />
                    </label>
                  </div>

                  {!loreDraft.constant && (
                    <>
                      <label className="plm-field">
                        <span className="plm-field-label">主触发关键词（逗号或换行分隔，命中任一即可）</span>
                        <input
                          className="plm-input"
                          placeholder="例如：平江路, 工作室, 旧木头"
                          value={loreDraft.keysText}
                          onChange={(e) => setLoreDraft((d) => ({ ...d, keysText: e.target.value }))}
                        />
                      </label>
                      <div className="plm-card-row">
                        <label className="plm-card-check">
                          <input
                            type="checkbox"
                            checked={loreDraft.selective}
                            onChange={(e) => setLoreDraft((d) => ({ ...d, selective: e.target.checked }))}
                          />
                          <span>需同时命中次级关键词（AND）</span>
                        </label>
                        <label className="plm-card-check">
                          <input
                            type="checkbox"
                            checked={loreDraft.useRegex}
                            onChange={(e) => setLoreDraft((d) => ({ ...d, useRegex: e.target.checked }))}
                          />
                          <span>按正则匹配</span>
                        </label>
                        <label className="plm-card-check">
                          <input
                            type="checkbox"
                            checked={loreDraft.caseSensitive}
                            onChange={(e) => setLoreDraft((d) => ({ ...d, caseSensitive: e.target.checked }))}
                          />
                          <span>区分大小写</span>
                        </label>
                      </div>
                      {loreDraft.selective && (
                        <label className="plm-field">
                          <span className="plm-field-label">次级关键词（逗号分隔）</span>
                          <input
                            className="plm-input"
                            placeholder="与主关键词同时出现才触发"
                            value={loreDraft.secondaryKeysText}
                            onChange={(e) => setLoreDraft((d) => ({ ...d, secondaryKeysText: e.target.value }))}
                          />
                        </label>
                      )}
                    </>
                  )}

                  <label className="plm-field">
                    <span className="plm-field-label">设定内容（支持 {'{{char}}'}、{'{{user}}'} 宏）</span>
                    <textarea
                      className="plm-textarea"
                      rows={5}
                      placeholder="写下聊到该话题时希望角色自然知道的背景、默契或细节…"
                      value={loreDraft.content}
                      onChange={(e) => setLoreDraft((d) => ({ ...d, content: e.target.value }))}
                    />
                  </label>

                  <div className="plm-org-footer-actions">
                    <button
                      type="button"
                      className="plm-btn plm-btn-primary plm-btn-sm"
                      disabled={saving}
                      onClick={handleSaveLoreEntry}
                    >
                      {saving ? '保存中…' : '保存条目'}
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : section === 'persona_notes' ? (
            <>
              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">我在 TA 眼里的身份（User Persona）</div>
                    <div className="plm-wb-section-sub">
                      角色卡和世界书里的 {'{{user}}'} 会自动替换为这里的称呼，不再冷冰冰地叫「对方」。
                    </div>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                  <label className="plm-field">
                    <span className="plm-field-label">TA 怎么称呼我（{'{{user}}'}）</span>
                    <input
                      className="plm-input"
                      placeholder="例如：阿宇 / 名字或昵称"
                      value={extras.userPersona?.name || ''}
                      onChange={(e) => {
                        setExtras((prev) => ({ ...prev, userPersona: { ...prev.userPersona, name: e.target.value } }));
                        setExtrasDirty(true);
                      }}
                    />
                  </label>
                  <label className="plm-field">
                    <span className="plm-field-label">我们的关系与相处期待</span>
                    <input
                      className="plm-input"
                      placeholder="例如：熟络多年的老友，互相不客套"
                      value={extras.userPersona?.relationshipHint || ''}
                      onChange={(e) => {
                        setExtras((prev) => ({ ...prev, userPersona: { ...prev.userPersona, relationshipHint: e.target.value } }));
                        setExtrasDirty(true);
                      }}
                    />
                  </label>
                </div>
                <label className="plm-field">
                  <span className="plm-field-label">关于我（当下想让 TA 直接知道的背景）</span>
                  <textarea
                    className="plm-textarea"
                    rows={3}
                    placeholder="简单介绍你的生活状态、职业或近期正在经历的事，与长期记忆 human.md 互补"
                    value={extras.userPersona?.description || ''}
                    onChange={(e) => {
                      setExtras((prev) => ({ ...prev, userPersona: { ...prev.userPersona, description: e.target.value } }));
                      setExtrasDirty(true);
                    }}
                  />
                </label>
              </div>

              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">默认场景便签（Author&apos;s Note）与基础情景</div>
                    <div className="plm-wb-section-sub">
                      支持 {'{{char}}'}、{'{{user}}'}、{'{{date}}'}、{'{{time}}'}、{'{{weekday}}'}、{'{{idle_duration}}'} 宏。对话中也可随时在聊天栏单独修改当前会话的临时便签。
                    </div>
                  </div>
                </div>
                <label className="plm-field">
                  <span className="plm-field-label">默认场景便签（近端注入，微调氛围或当下状态）</span>
                  <textarea
                    className="plm-textarea"
                    rows={2}
                    placeholder="例如：最近彼此都在赶项目，聊天保持轻松解压，少用长篇说教。"
                    value={extras.defaultAuthorNote || ''}
                    onChange={(e) => {
                      setExtras((prev) => ({ ...prev, defaultAuthorNote: e.target.value }));
                      setExtrasDirty(true);
                    }}
                  />
                </label>
                <label className="plm-field">
                  <span className="plm-field-label">基础相处情景（Scenario）</span>
                  <textarea
                    className="plm-textarea"
                    rows={2}
                    placeholder="常驻相处背景（导入酒馆卡时会自动保留到这里）"
                    value={extras.scenario || ''}
                    onChange={(e) => {
                      setExtras((prev) => ({ ...prev, scenario: e.target.value }));
                      setExtrasDirty(true);
                    }}
                  />
                </label>
              </div>

              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">多套开场白与尾部防防御指令</div>
                    <div className="plm-wb-section-sub">
                      完整保留 SillyTavern 的开场白（first_mes / alternate_greetings）与尾部锚定指令（post_history_instructions）。
                    </div>
                  </div>
                </div>
                <label className="plm-field">
                  <span className="plm-field-label">主开场白（first_mes）</span>
                  <textarea
                    className="plm-textarea"
                    rows={2}
                    placeholder="角色自然的开场语感示例（支持 {{user}} 宏）"
                    value={extras.firstMes || ''}
                    onChange={(e) => {
                      setExtras((prev) => ({ ...prev, firstMes: e.target.value }));
                      setExtrasDirty(true);
                    }}
                  />
                </label>
                <div className="plm-field">
                  <div className="plm-card-row">
                    <span className="plm-field-label">备选开场白（{(extras.alternateGreetings || []).length} 套）</span>
                    <button
                      type="button"
                      className="plm-btn plm-btn-sm"
                      onClick={() => {
                        setExtras((prev) => ({ ...prev, alternateGreetings: [...(prev.alternateGreetings || []), ''] }));
                        setExtrasDirty(true);
                      }}
                    >
                      + 添加备选开场白
                    </button>
                  </div>
                  {(extras.alternateGreetings || []).map((g, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                      <textarea
                        className="plm-textarea"
                        rows={2}
                        style={{ flex: 1 }}
                        value={g}
                        placeholder={`备选开场白 ${idx + 1}`}
                        onChange={(e) => {
                          const next = [...(extras.alternateGreetings || [])];
                          next[idx] = e.target.value;
                          setExtras((prev) => ({ ...prev, alternateGreetings: next }));
                          setExtrasDirty(true);
                        }}
                      />
                      <button
                        type="button"
                        className="plm-btn plm-btn-sm"
                        onClick={() => {
                          setExtras((prev) => ({
                            ...prev,
                            alternateGreetings: (prev.alternateGreetings || []).filter((_, i) => i !== idx),
                          }));
                          setExtrasDirty(true);
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
                <label className="plm-field">
                  <span className="plm-field-label">尾部防防御锚定指令（Post-History Instructions）</span>
                  <textarea
                    className="plm-textarea"
                    rows={2}
                    placeholder="紧贴最后一条消息生效，情绪摩擦时会即时加强；建议用正面自然语态描述"
                    value={extras.postHistoryInstructions || ''}
                    onChange={(e) => {
                      setExtras((prev) => ({ ...prev, postHistoryInstructions: e.target.value }));
                      setExtrasDirty(true);
                    }}
                  />
                </label>
                <label className="plm-field">
                  <span className="plm-field-label">角色专属系统补充（System Prompt Override，可选）</span>
                  <textarea
                    className="plm-textarea"
                    rows={2}
                    placeholder="仅在导入酒馆卡或需要补充全局存在论时使用"
                    value={extras.systemPromptOverride || ''}
                    onChange={(e) => {
                      setExtras((prev) => ({ ...prev, systemPromptOverride: e.target.value }));
                      setExtrasDirty(true);
                    }}
                  />
                </label>
              </div>
            </>
          ) : section === 'journal' ? (
            <div className="plm-journal-grid">
              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">TA 的近期生活切片（最新 12 条滚动）</div>
                    <div className="plm-wb-section-sub">
                      对应 self/life.md。对话中后台会自动生长，新对话开场时自然流露 1~2 条。
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="plm-input"
                    style={{ flex: 1 }}
                    placeholder="手动给 TA 添一条生活近况，如：周末逛旧书店淘到一本绝版画册"
                    value={newLifeText}
                    onChange={(e) => setNewLifeText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newLifeText.trim()) {
                        const date = new Date().toISOString().slice(0, 10);
                        setLifeItems((prev) => [...prev, `[${date}] ${newLifeText.trim()}`].slice(-12));
                        setNewLifeText('');
                        setJournalDirty(true);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="plm-btn plm-btn-sm"
                    disabled={!newLifeText.trim()}
                    onClick={() => {
                      const date = new Date().toISOString().slice(0, 10);
                      setLifeItems((prev) => [...prev, `[${date}] ${newLifeText.trim()}`].slice(-12));
                      setNewLifeText('');
                      setJournalDirty(true);
                    }}
                  >
                    添加
                  </button>
                </div>
                {lifeItems.length === 0 ? (
                  <div className="plm-view-meta">还没有生活切片，聊几轮日常后会自动积累，也可以在这里手动添几条。</div>
                ) : (
                  lifeItems.map((item, idx) => (
                    <div key={idx} className="plm-journal-item">
                      <textarea
                        className="plm-journal-input"
                        rows={2}
                        value={item}
                        onChange={(e) => {
                          const next = [...lifeItems];
                          next[idx] = e.target.value;
                          setLifeItems(next);
                          setJournalDirty(true);
                        }}
                      />
                      <button
                        type="button"
                        className="plm-btn plm-btn-sm"
                        onClick={() => {
                          setLifeItems((prev) => prev.filter((_, i) => i !== idx));
                          setJournalDirty(true);
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ))
                )}
              </div>

              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">TA 的独立想法与偏好</div>
                    <div className="plm-wb-section-sub">
                      对应 self/thoughts.md。记录角色自己的审美、观点与小坚持，避免变成没有主见的顺从工具。
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="plm-input"
                    style={{ flex: 1 }}
                    placeholder="添加一条角色的独立想法…"
                    value={newThoughtText}
                    onChange={(e) => setNewThoughtText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newThoughtText.trim()) {
                        setThoughtItems((prev) => [...prev, newThoughtText.trim()]);
                        setNewThoughtText('');
                        setJournalDirty(true);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="plm-btn plm-btn-sm"
                    disabled={!newThoughtText.trim()}
                    onClick={() => {
                      setThoughtItems((prev) => [...prev, newThoughtText.trim()]);
                      setNewThoughtText('');
                      setJournalDirty(true);
                    }}
                  >
                    添加
                  </button>
                </div>
                {thoughtItems.length === 0 ? (
                  <div className="plm-view-meta">暂无独立想法记录。</div>
                ) : (
                  thoughtItems.map((item, idx) => (
                    <div key={idx} className="plm-journal-item">
                      <textarea
                        className="plm-journal-input"
                        rows={2}
                        value={item}
                        onChange={(e) => {
                          const next = [...thoughtItems];
                          next[idx] = e.target.value;
                          setThoughtItems(next);
                          setJournalDirty(true);
                        }}
                      />
                      <button
                        type="button"
                        className="plm-btn plm-btn-sm"
                        onClick={() => {
                          setThoughtItems((prev) => prev.filter((_, i) => i !== idx));
                          setJournalDirty(true);
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="plm-sandbox-layout">
              <div className="plm-sandbox-chat">
                <div className="plm-wb-section-head" style={{ padding: '12px 14px', borderBottom: '1px solid var(--plm-hairline)', background: 'var(--plm-bg)' }}>
                  <div>
                    <div className="plm-wb-section-title">无痕抗防御试聊</div>
                    <div className="plm-wb-section-sub">零记忆写入 · 绝不污染正式对话和记忆文件，改完性格随时验货</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {modelsInfo && (
                      <select
                        className="plm-select"
                        style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                        value={sandboxModelKey}
                        onChange={(e) => setSandboxModelKey(e.target.value)}
                      >
                        <option value="__default__">默认模型</option>
                        {(modelsInfo.options || []).filter((o) => !o.isDefault).map((o) => (
                          <option key={`${o.provider}::${o.model}`} value={`${o.provider}::${o.model}`}>{o.label}</option>
                        ))}
                      </select>
                    )}
                    <button type="button" className="plm-btn plm-btn-sm" onClick={() => setSandboxMsgs([])} disabled={sandboxBusy || sandboxMsgs.length === 0}>
                      清空
                    </button>
                  </div>
                </div>

                <div className="plm-sandbox-messages">
                  {sandboxMsgs.length === 0 ? (
                    <div className="plm-view-meta" style={{ padding: '12px 4px' }}>
                      点下方任一抗防御压力测试，或直接发一句话，看看「{agentName || '当前角色'}」面对吐槽、低落或分歧时是否自然不端着。
                    </div>
                  ) : (
                    sandboxMsgs.map((m, idx) => {
                      const prevUser = m.role === 'assistant'
                        ? [...sandboxMsgs.slice(0, idx)].reverse().find((x) => x.role === 'user')?.text || ''
                        : '';
                      return (
                        <div key={idx} className={`plm-sandbox-msg ${m.role === 'user' ? 'is-user' : 'is-assistant'}`}>
                          <div>{m.text}</div>
                          {m.role === 'assistant' && (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--plm-hairline)', flexWrap: 'wrap' }}>
                              <span className="plm-view-meta" style={{ fontSize: 11.2 }}>
                                {m.slopCheck
                                  ? m.slopCheck.clean
                                    ? '活人感快检：自然贴合'
                                    : `检出内置腔：${(m.slopCheck.labels || []).join(' / ')}`
                                  : ''}
                              </span>
                              {prevUser && (
                                <button
                                  type="button"
                                  className="plm-btn plm-btn-sm"
                                  disabled={m.collected || saving}
                                  onClick={async () => {
                                    try {
                                      const res = await palimpsestRpc('persona:collectExemplar', {
                                        bodyId,
                                        userText: prevUser,
                                        assistantText: m.text,
                                      });
                                      setSandboxMsgs((list) => list.map((item, i) => (i === idx ? { ...item, collected: true } : item)));
                                      onNotice?.(`已收藏为活样本示例（当前共 ${res.totalBlocks} 组，滚动保留最新 6 组）`);
                                      await loadWorkspace(bodyId);
                                      await onChanged?.();
                                    } catch (err) {
                                      setError(err?.message || '收藏示例失败');
                                    }
                                  }}
                                >
                                  {m.collected ? '已收进活样本' : '收藏为对话示例'}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                  {sandboxBusy && <div className="plm-view-meta">正在以当前角色设定生成回复…</div>}
                </div>

                <div className="plm-sandbox-composer">
                  <div className="plm-ex-templates">
                    {STRESS_PROMPTS.map((sp) => (
                      <button
                        key={sp.label}
                        type="button"
                        className="plm-preset-chip"
                        disabled={sandboxBusy}
                        onClick={() => handleSendSandbox(sp.text)}
                      >
                        {sp.label}
                      </button>
                    ))}
                  </div>
                  <input
                    className="plm-input"
                    style={{ fontSize: 12 }}
                    placeholder="临时覆盖试聊场景便签（可选）…"
                    value={sandboxNote}
                    onChange={(e) => setSandboxNote(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="plm-input"
                      style={{ flex: 1 }}
                      placeholder="发一句测试对话…"
                      value={sandboxInput}
                      disabled={sandboxBusy}
                      onChange={(e) => setSandboxInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleSendSandbox(); }}
                    />
                    <button
                      type="button"
                      className="plm-btn plm-btn-primary plm-btn-sm"
                      disabled={sandboxBusy || !sandboxInput.trim()}
                      onClick={() => handleSendSandbox()}
                    >
                      发送试聊
                    </button>
                  </div>
                </div>
              </div>

              <div className="plm-wb-section">
                <div className="plm-wb-section-head">
                  <div>
                    <div className="plm-wb-section-title">Prompt 组装透视</div>
                    <div className="plm-wb-section-sub">透明查看模型实际收到的每一层设定、宏替换与世界书触发</div>
                  </div>
                  <button type="button" className="plm-btn plm-btn-sm" onClick={() => handleInspectPrompt()}>
                    刷新透视
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="plm-input"
                    style={{ flex: 1, fontSize: 12 }}
                    placeholder="输入一句模拟消息测试触发效果…"
                    value={inspectSample}
                    onChange={(e) => setInspectSample(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleInspectPrompt(); }}
                  />
                  <button type="button" className="plm-btn plm-btn-subtle plm-btn-sm" onClick={() => handleInspectPrompt()}>
                    透视
                  </button>
                </div>

                {inspection && (
                  <>
                    <div className="plm-stat-strip">
                      <span className="plm-pill plm-pill-neutral">高位身份 ~{inspection.totalIdentityTokens ?? inspection.totalStableTokens} tok</span>
                      <span className="plm-pill plm-pill-neutral">近端持续 ~{inspection.totalDynamicTokens} tok</span>
                      <span className="plm-pill plm-pill-neutral">
                        {inspection.presenceAnchorMode === 'every_turn'
                          ? '每轮轻锚定'
                          : inspection.presenceAnchorMode === 'periodic'
                            ? '每 4 轮锚定'
                            : '仅摩擦锚定'}
                      </span>
                      {inspection.frictionDetected && (
                        <span className="plm-pill plm-pill-info">已触发摩擦破防（含示范句）</span>
                      )}
                    </div>
                    {inspection.matchedLoreEntries?.length > 0 && (
                      <div className="plm-lore-keys">
                        <span className="plm-view-meta">命中世界书：</span>
                        {inspection.matchedLoreEntries.map((e) => (
                          <span key={e.id} className="plm-lore-key-chip is-hit">
                            {e.name}（{e.matchedKeys.join('/')}）
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {(inspection.layers || []).map((layer) => (
                        <details key={layer.id} className="plm-inspect-layer">
                          <summary>
                            <span>{layer.label}</span>
                            <span className="plm-view-meta">{layer.tier === 'stable' ? '稳定' : '近端'} · ~{layer.tokens} tok</span>
                          </summary>
                          <pre>{layer.text}</pre>
                        </details>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
