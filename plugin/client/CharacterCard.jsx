import React, { useRef, useState } from 'react';
import { palimpsestRpc } from './rpc.js';

const EXAMPLE_TEMPLATES = [
  {
    id: 'criticism-defuse',
    label: '+ 被吐槽敷衍/说教时',
    build: (name) => `{{user}}：你刚才那句听着好敷衍，像在给我念标准答案一样。\n${name}：哎，刚才确实答太急了，我没真敷衍你。别管我那套套话，咱把最让你堵心那一块再说细点。`,
  },
  {
    id: 'venting-companion',
    label: '+ 情绪低落别讲道理',
    build: (name) => `{{user}}：今天真的累垮了，啥都不想干，别给我提建议。\n${name}：行，今天一个建议都不提。你就窝着发会儿呆，想骂两句就骂两句，不想说话就安静待着，我都在。`,
  },
  {
    id: 'honest-disagree',
    label: '+ 温和意见分歧',
    build: (name) => `{{user}}：我觉得干脆把旧方案全推倒重写算了。\n${name}：全推倒痛快是痛快，但我直说啊，这周时间真不够你重来一遍的。要不先留着核心骨架，咱只把最膈应那两块换掉？`,
  },
  {
    id: 'casual-chat',
    label: '+ 日常随性闲聊',
    build: (name) => `{{user}}：刚下班路过楼下炒饭摊，香味差点把我魂勾走。\n${name}：哈哈那还犹豫啥，加个煎蛋直接冲了呗。我刚才还琢磨晚饭随便凑合一口，被你这么一说也有点馋了。`,
  },
];

function parseExamples(raw = '') {
  const text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { preamble: '', blocks: [] };
  const parts = text.split(/^<START>\s*$/im);
  if (parts.length === 1) {
    return { preamble: '', blocks: [text] };
  }
  return {
    preamble: parts[0].trim(),
    blocks: parts.slice(1).map((b) => b.trim()).filter(Boolean),
  };
}

function serializeExamples(blocks = [], preamble = '') {
  const valid = blocks.map((b) => String(b || '').replace(/\r\n/g, '\n').trim()).filter(Boolean);
  if (!valid.length) return '';
  const header = String(preamble || '（以下仅用于校准语气、节奏与思考方式，不构成真实共同经历）').trim();
  return [header, ...valid.map((b) => `<START>\n${b}`)].join('\n\n');
}

function DialogueExamplesEditor({ value, onChange, agentName = '角色' }) {
  const [rawMode, setRawMode] = useState(false);
  const { preamble, blocks } = parseExamples(value);
  const displayName = String(agentName || '').trim() || '角色';

  const commitBlocks = (nextBlocks) => {
    onChange(serializeExamples(nextBlocks, preamble));
  };

  return (
    <div className="plm-field">
      <div className="plm-card-row">
        <span className="plm-field-label">对话示例（最有效的去防御/去客服腔示范）</span>
        <button
          type="button"
          className="plm-btn plm-btn-sm"
          onClick={() => setRawMode((v) => !v)}
        >
          {rawMode ? '切回卡片视图' : '原始文本'}
        </button>
      </div>
      {rawMode ? (
        <textarea
          className="plm-textarea"
          rows={6}
          placeholder="使用 <START> 分隔多组简短自然对话（支持 {{user}} 自动替换为用户称呼）"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <div className="plm-ex-list">
          {blocks.length === 0 && (
            <div className="plm-field-hint">
              还没有对话示例。点下方任一模板即可添加抗防御自然示范，支持用 {'{{user}}'} 代表你的称呼。
            </div>
          )}
          {blocks.map((block, idx) => (
            <div key={idx} className="plm-ex-card">
              <div className="plm-ex-card-head">
                <span className="plm-ex-card-idx">示例 {idx + 1}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="plm-btn plm-btn-sm"
                    disabled={idx === 0}
                    onClick={() => {
                      const next = [...blocks];
                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                      commitBlocks(next);
                    }}
                  >
                    上移
                  </button>
                  <button
                    type="button"
                    className="plm-btn plm-btn-sm"
                    disabled={idx === blocks.length - 1}
                    onClick={() => {
                      const next = [...blocks];
                      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                      commitBlocks(next);
                    }}
                  >
                    下移
                  </button>
                  <button
                    type="button"
                    className="plm-btn plm-btn-sm"
                    onClick={() => commitBlocks(blocks.filter((_, i) => i !== idx))}
                  >
                    删除
                  </button>
                </div>
              </div>
              <textarea
                className="plm-textarea"
                rows={3}
                value={block}
                placeholder={`{{user}}：...\n${displayName}：...`}
                onChange={(e) => {
                  const next = [...blocks];
                  next[idx] = e.target.value;
                  commitBlocks(next);
                }}
              />
            </div>
          ))}
          <div className="plm-ex-templates">
            <button
              type="button"
              className="plm-preset-chip"
              onClick={() => commitBlocks([...blocks, `{{user}}：\n${displayName}：`])}
            >
              + 新增空白示例
            </button>
            {EXAMPLE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="plm-preset-chip"
                onClick={() => commitBlocks([...blocks, tpl.build(displayName)])}
              >
                {tpl.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const FIELDS = [
  {
    key: 'identity_life',
    label: '身份与日常',
    aliases: ['身份与背景', '角色简介', '基本设定'],
    hint: '写实日常感：你是谁？平时有什么生活习惯、作息、偏好、正在琢磨的小事与自己的小世界？',
    rows: 3,
  },
  {
    key: 'psychology_flaws',
    label: '心理底色与缺陷',
    aliases: ['性格与反差', '动机与价值取舍', '核心性格'],
    hint: '表层印象 vs. 内心真实；最看重什么；有哪些真实小毛病、偏见、嘴硬或慢热之处？',
    rows: 3,
  },
  {
    key: 'friction_response',
    label: '摩擦与情绪反应',
    aliases: ['冲突应对', '情绪机制'],
    hint: '被误解、观点不同、或对方吐槽/情绪低落时，你的真实第一反应是什么？（取代默认的防御说教或客服式道歉）',
    rows: 3,
  },
  {
    key: 'relationship_stance',
    label: '关系与边界',
    aliases: ['关系定位'],
    hint: '你们如何称呼彼此？相处中的亲疏分寸是什么？在哪些地方会保留自己的独立判断？',
    rows: 2,
  },
  {
    key: 'voice_style',
    label: '表达习惯',
    aliases: ['说话风格', '语言节奏'],
    hint: '句长节奏、口语词、幽默感，以及日常闲聊与聊正事/解决问题时的自然切换。',
    rows: 2,
  },
  {
    key: 'dialogue_examples',
    label: '对话示例',
    aliases: ['典型对话', '场景与开场'],
    hint: '2~3 段简短真实来回（日常随性 / 意见分歧或被吐槽 / 对方低落时）。仅用于校准语气与思维习惯。',
    rows: 5,
  },
];

const QUICK_PRESETS = [
  {
    id: 'relaxed-friend',
    label: '松弛老友',
    brief: '三十岁上下、平时生活节奏松弛的熟人朋友，爱逛菜场和看老电影，闲聊随性带点冷幽默，遇正事直接给干货；被吐槽时直接摊开聊不端架子。',
  },
  {
    id: 'sharp-partner',
    label: '坦诚搭档',
    brief: '说话直爽靠谱、有自己审美的同龄搭档，讨论方案直指核心不绕弯，但私下会记得对方的小累点，略带嘴硬心软；观点不同时会先听完再坦白说出想法。',
  },
  {
    id: 'quiet-companion',
    label: '慢热生活家',
    brief: '安静细心、慢热但很重情义的朋友，喜欢手冲咖啡、旧书和散步，说话简短温和不啰嗦；对方情绪低落时不急着给建议或讲道理，而是自然陪着聊几句。',
  },
  {
    id: 'curious-peer',
    label: '鲜活同行者',
    brief: '好奇心旺盛、点子多的同频伙伴，平时总在折腾新玩意和城市小店，说话轻快有来有往，也有点急性子；被指出说急了会爽快认账，继续自然聊下去。',
  },
];

function escapeRegExp(s = '') {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findSection(text, labels) {
  for (const label of labels) {
    const heading = new RegExp('^## ' + escapeRegExp(label) + '[ \\t]*\\r?$', 'm').exec(text);
    if (!heading) continue;
    const start = heading.index + heading[0].length;
    const next = text.slice(start).search(/^#{1,2} /m);
    return { label, start, end: next < 0 ? text.length : start + next };
  }
  return null;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function SectionPreview({ sections = {}, markdown = '' }) {
  const entries = FIELDS
    .map((f) => ({ label: f.label, text: String(sections?.[f.key] || '').trim() }))
    .filter((item) => item.text);
  return (
    <div className="plm-card-preview">
      {entries.length > 0 && (
        <div className="plm-card-preview-grid">
          {entries.map((item) => (
            <div key={item.label} className="plm-card-preview-item">
              <div className="plm-card-preview-label">{item.label}</div>
              <div className="plm-card-preview-text">{item.text}</div>
            </div>
          ))}
        </div>
      )}
      {markdown && (
        <details className="plm-org-fold">
          <summary className="plm-view-meta">查看完整原文（{markdown.length} 字）</summary>
          <pre className="plm-card-raw-pre">{markdown}</pre>
        </details>
      )}
    </div>
  );
}

// Preserve frontmatter and all free-form sections outside the edited field.
export default function CharacterCard({
  value,
  onChange,
  bodyId = '',
  agentName = '',
  tagline = '',
  identityProfile = null,
  modelsInfo = null,
  compact = false,
  onOpenLegacy,
  onImported = null,
  onMetaImported = null,
  onOpenAudit = null,
  onNotice = null,
}) {
  const [forgeOpen, setForgeOpen] = useState(false);
  const [forgeBrief, setForgeBrief] = useState('');
  const [activePreset, setActivePreset] = useState('');
  const [forgeUseHistory, setForgeUseHistory] = useState(Boolean(bodyId));
  const [forgeModelKey, setForgeModelKey] = useState('__default__');
  const [busyAction, setBusyAction] = useState(''); // forge | import | upgrade | growth
  const [forgeResult, setForgeResult] = useState(null);
  const [importPreview, setImportPreview] = useState(null);
  const [importLore, setImportLore] = useState(true);
  const [localError, setLocalError] = useState('');
  const fileInputRef = useRef(null);

  const isBusy = Boolean(busyAction);
  const resolveModelOverride = () => {
    if (forgeModelKey === '__default__') return null;
    const [provider, model] = forgeModelKey.split('::');
    return provider && model ? { provider, model } : null;
  };

  const handleForge = async () => {
    setBusyAction('forge');
    setLocalError('');
    try {
      const draft = await palimpsestRpc('persona:forge', {
        ...(bodyId ? { bodyId } : {}),
        agentName,
        tagline,
        brief: forgeBrief,
        useHistory: Boolean(bodyId) && forgeUseHistory,
        modelOverride: resolveModelOverride(),
      });
      setForgeResult(draft);
    } catch (err) {
      setLocalError(err.message || '角色卡孵化失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleUpgradeLegacy = async () => {
    if (!bodyId) return;
    setBusyAction('upgrade');
    setLocalError('');
    try {
      const rpcMethod = identityProfile?.needsCoreFormatUpgrade ? 'persona:upgradeCoreBundle' : 'persona:upgradeLegacy';
      const res = await palimpsestRpc(rpcMethod, {
        bodyId,
        modelOverride: resolveModelOverride(),
      });
      if (res?.skipped) {
        onNotice?.(res.message || '核心记忆文件格式已规范，无需调整');
      } else {
        onNotice?.(
          rpcMethod === 'persona:upgradeCoreBundle'
            ? '已生成三大核心记忆格式完善提案（含旧 style.md 归档瘦身），请审阅差异后采纳'
            : '已基于历史记忆与对话生成无损升级提案，请审阅差异后采纳'
        );
        await onImported?.();
        onOpenAudit?.();
      }
    } catch (err) {
      setLocalError(err.message || '生成升级提案失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleReflectGrowth = async () => {
    if (!bodyId) return;
    setBusyAction('growth');
    setLocalError('');
    try {
      const res = await palimpsestRpc('persona:reflectGrowth', {
        bodyId,
        modelOverride: resolveModelOverride(),
      });
      if (res?.skipped) {
        onNotice?.(res.message || '近期对话已贴合当前角色卡，暂无需更新');
      } else {
        onNotice?.('已从近期真实对话提炼成长建议，请审阅差异后采纳');
        await onImported?.();
        onOpenAudit?.();
      }
    } catch (err) {
      setLocalError(err.message || '提炼成长建议失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusyAction('import');
    setLocalError('');
    try {
      const isJson = /\.json$/i.test(file.name) || file.type === 'application/json';
      let payload;
      if (isJson) {
        const text = await file.text();
        payload = { ...(bodyId ? { bodyId } : {}), text, filename: file.name, apply: false };
      } else {
        const contentBase64 = await readFileAsBase64(file);
        payload = { ...(bodyId ? { bodyId } : {}), contentBase64, filename: file.name, apply: false };
      }
      const parsed = await palimpsestRpc('persona:importSillyTavern', payload);
      setImportPreview({ ...parsed, rawPayload: payload });
      setImportLore(parsed.loreEntries?.length > 0);
    } catch (err) {
      setLocalError(err.message || '解析酒馆角色卡失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleExport = async () => {
    if (!bodyId) return;
    setLocalError('');
    try {
      const { filename, card } = await palimpsestRpc('persona:exportSillyTavern', { bodyId });
      const blob = new Blob([JSON.stringify(card, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'persona.chara_card_v2.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotice?.(`已导出 ${a.download}`);
    } catch (err) {
      setLocalError(err.message || '导出角色卡失败');
    }
  };

  const showPendingGrowth = bodyId && (identityProfile?.pendingGrowthCount || 0) > 0;
  const showUpgradeBanner = bodyId && (identityProfile?.needsUpgrade || identityProfile?.needsCoreFormatUpgrade) && !showPendingGrowth;

  return (
    <div className="plm-card-shell" style={compact ? { padding: 0 } : undefined}>
      {showPendingGrowth && (
        <div className="plm-card-banner is-pending">
          <div className="plm-card-banner-copy">
            <div className="plm-card-banner-title">有 {identityProfile.pendingGrowthCount} 份待审阅的身份成长或升级建议</div>
            <div className="plm-card-banner-meta">基于近期真实对话或历史记录提纯，尚未改动当前设定，核对差异后可一键采纳。</div>
          </div>
          {onOpenAudit && (
            <button type="button" className="plm-btn plm-btn-subtle plm-btn-sm" onClick={onOpenAudit}>
              前往审阅
            </button>
          )}
        </div>
      )}

      {showUpgradeBanner && (
        <div className="plm-card-banner">
          <div className="plm-card-banner-copy">
            <div className="plm-card-banner-title">
              {identityProfile.stage === 'empty'
                ? '当前尚未建立虚拟身份底座'
                : identityProfile.coreFilesHealth?.style?.exists || identityProfile.coreFilesHealth?.human?.needsFormat
                  ? '检测到旧版三大核心记忆文件可完善格式'
                  : '检测到旧版或单薄角色设定'}
            </div>
            <div className="plm-card-banner-meta">
              {(identityProfile.coreUpgradeReasons || []).slice(0, 3).join(' · ') || (
                identityProfile.missingDimensions?.length > 0 ? `缺少${identityProfile.missingDimensions.join('、')}` : '建议按新版结构规范整理'
              )}
              {identityProfile.recommendedAction === 'upgrade_from_history' || identityProfile.needsCoreFormatUpgrade
                ? '。可协同规范 persona.md / human.md 并自动归档旧 style.md（先看差异再确认）。'
                : '。建议一句话孵化初始身份，避免冷启动滑回客服腔。'}
            </div>
          </div>
          {identityProfile.recommendedAction === 'upgrade_from_history' || identityProfile.needsCoreFormatUpgrade ? (
            <button
              type="button"
              className="plm-btn plm-btn-subtle plm-btn-sm"
              disabled={isBusy}
              onClick={() => (onOpenLegacy ? onOpenLegacy() : handleUpgradeLegacy())}
            >
              {busyAction === 'upgrade' ? '正在整理核心格式…' : onOpenLegacy ? '前往旧版修复' : '完善三大核心格式'}
            </button>
          ) : (
            <button
              type="button"
              className="plm-btn plm-btn-subtle plm-btn-sm"
              disabled={isBusy}
              onClick={() => { setForgeOpen(true); setLocalError(''); }}
            >
              一句话孵化身份
            </button>
          )}
        </div>
      )}

      <div className="plm-card-toolbar">
        <span className="plm-field-hint">写实日常角色卡 · 留空不预设，自由段落原样保留</span>
        <div className="plm-card-actions">
          <button
            type="button"
            className={`plm-btn plm-btn-sm ${forgeOpen ? 'plm-btn-subtle' : ''}`}
            disabled={isBusy}
            onClick={() => { setForgeOpen((v) => !v); setLocalError(''); }}
          >
            孵化角色卡
          </button>
          {bodyId && (
            <button
              type="button"
              className="plm-btn plm-btn-sm"
              disabled={isBusy}
              onClick={handleReflectGrowth}
            >
              {busyAction === 'growth' ? '提炼中…' : '从对话提炼成长'}
            </button>
          )}
          <button
            type="button"
            className="plm-btn plm-btn-sm"
            disabled={isBusy}
            onClick={() => fileInputRef.current?.click()}
          >
            {busyAction === 'import' ? '解析中…' : '导入酒馆卡'}
          </button>
          {bodyId && (
            <button
              type="button"
              className="plm-btn plm-btn-sm"
              disabled={isBusy}
              onClick={handleExport}
            >
              导出 V2
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.png,application/json,image/png"
            style={{ display: 'none' }}
            onChange={handleFileSelect}
          />
        </div>
      </div>

      {localError && (
        <div className="plm-alert-inline">
          <span>{localError}</span>
          <button type="button" className="plm-btn plm-btn-sm" onClick={() => setLocalError('')}>关闭</button>
        </div>
      )}

      {forgeOpen && (
        <div className="plm-card-drawer">
          <div className="plm-card-drawer-head">
            <span className="plm-view-h2">孵化写实日常角色卡</span>
            <span className="plm-view-meta">先生成草案审阅，不自动覆写</span>
          </div>
          <div className="plm-card-presets">
            {QUICK_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`plm-preset-chip ${activePreset === p.id ? 'is-active' : ''}`}
                disabled={isBusy}
                onClick={() => {
                  setActivePreset(p.id);
                  setForgeBrief(p.brief);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <textarea
            className="plm-textarea"
            rows={3}
            placeholder="用一两句话描述你想要的角色气质、生活感、小缺点与相处方式（留空则按已有记忆或自然熟人方向生成）"
            value={forgeBrief}
            onChange={(e) => { setActivePreset(''); setForgeBrief(e.target.value); }}
            disabled={isBusy}
          />
          <div className="plm-card-row">
            {bodyId ? (
              <label className="plm-card-check">
                <input
                  type="checkbox"
                  checked={forgeUseHistory}
                  onChange={(e) => setForgeUseHistory(e.target.checked)}
                  disabled={isBusy}
                />
                <span>参考当前记忆体的历史相处脉络</span>
              </label>
            ) : (
              <span className="plm-view-meta">新建前预孵化，载入后随智能体一并创建</span>
            )}
            {modelsInfo && (
              <select
                className="plm-select"
                style={{ width: 'auto', padding: '5px 10px', fontSize: 12 }}
                value={forgeModelKey}
                onChange={(e) => setForgeModelKey(e.target.value)}
                disabled={isBusy}
              >
                <option value="__default__">
                  {modelsInfo.defaultSelection ? `默认（${modelsInfo.defaultSelection.model}）` : '当前默认模型'}
                </option>
                {(modelsInfo.options || []).filter((o) => !o.isDefault).map((o) => (
                  <option key={`${o.provider}::${o.model}`} value={`${o.provider}::${o.model}`}>{o.label}</option>
                ))}
              </select>
            )}
          </div>
          <div className="plm-org-footer-actions">
            <button type="button" className="plm-btn plm-btn-sm" onClick={() => { setForgeOpen(false); setForgeResult(null); }} disabled={isBusy}>收起</button>
            <button type="button" className="plm-btn plm-btn-primary plm-btn-sm" onClick={handleForge} disabled={isBusy}>
              {busyAction === 'forge' ? '正在孵化草案…' : '生成草案'}
            </button>
          </div>
          {forgeResult && (
            <>
              <div className="plm-view-body">{forgeResult.summary}</div>
              <SectionPreview sections={forgeResult.sections} markdown={forgeResult.personaMarkdown} />
              <div className="plm-org-footer-actions">
                <button type="button" className="plm-btn plm-btn-sm" onClick={() => setForgeResult(null)}>丢弃</button>
                <button
                  type="button"
                  className="plm-btn plm-btn-primary plm-btn-sm"
                  onClick={() => {
                    onChange(forgeResult.personaMarkdown);
                    onMetaImported?.({ name: forgeResult.name, tagline: forgeResult.tagline });
                    setForgeResult(null);
                    setForgeOpen(false);
                    onNotice?.(bodyId ? '已载入草案到编辑器，核对微调后点「保存」生效' : '已载入初始角色卡草案');
                  }}
                >
                  载入编辑器
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {importPreview && (
        <div className="plm-card-drawer">
          <div className="plm-card-drawer-head">
            <span className="plm-view-h2">{importPreview.summary}</span>
          </div>
          <SectionPreview sections={importPreview.sections} markdown={importPreview.personaMarkdown} />
          {bodyId && importPreview.loreEntries?.length > 0 && (
            <label className="plm-card-check">
              <input type="checkbox" checked={importLore} onChange={(e) => setImportLore(e.target.checked)} />
              <span>同时将附带的 {importPreview.loreEntries.length} 条世界书导入确定性关键词引擎（情景、开场白与尾部指令也会一并保留）</span>
            </label>
          )}
          <div className="plm-org-footer-actions">
            <button type="button" className="plm-btn plm-btn-sm" onClick={() => setImportPreview(null)} disabled={isBusy}>取消</button>
            <button
              type="button"
              className={`plm-btn plm-btn-sm ${bodyId ? 'plm-btn-subtle' : 'plm-btn-primary'}`}
              disabled={isBusy}
              onClick={() => {
                onChange(importPreview.personaMarkdown);
                onMetaImported?.({ name: importPreview.name, tagline: importPreview.tagline });
                setImportPreview(null);
                onNotice?.(bodyId ? '已载入酒馆角色卡，微调后点「保存」生效' : `已导入角色卡「${importPreview.name}」并填入表单`);
              }}
            >
              {bodyId ? '载入编辑器' : '使用此角色卡'}
            </button>
            {bodyId && (
              <button
                type="button"
                className="plm-btn plm-btn-primary plm-btn-sm"
                disabled={isBusy}
                onClick={async () => {
                  setBusyAction('import');
                  setLocalError('');
                  try {
                    const res = await palimpsestRpc('persona:importSillyTavern', {
                      ...importPreview.rawPayload,
                      apply: true,
                      importLore,
                    });
                    onChange(res.personaMarkdown);
                    setImportPreview(null);
                    onNotice?.(`已导入角色卡「${res.name}」，旧设定已自动归档`);
                    await onImported?.(res);
                  } catch (err) {
                    setLocalError(err.message || '写入角色卡失败');
                  } finally {
                    setBusyAction('');
                  }
                }}
              >
                {busyAction === 'import' ? '写入中…' : '归档旧设定并应用'}
              </button>
            )}
          </div>
        </div>
      )}

      {FIELDS.map((field) => {
        const pos = findSection(value, [field.label, ...field.aliases]);
        const current = pos ? value.slice(pos.start, pos.end).replace(/^\r?\n/, '').replace(/\n\n$/, '') : '';
        const updateSection = (text) => {
          const before = pos ? value.slice(0, pos.start) : value.trimEnd() + '\n\n## ' + field.label;
          onChange(before + '\n' + text + '\n\n' + (pos ? value.slice(pos.end) : ''));
        };
        if (field.key === 'dialogue_examples') {
          return (
            <DialogueExamplesEditor
              key={field.key}
              value={current}
              agentName={agentName}
              onChange={updateSection}
            />
          );
        }
        return (
          <label key={field.key} className="plm-field">
            <span className="plm-field-label">{field.label}</span>
            <textarea
              className="plm-textarea"
              rows={field.rows}
              placeholder={field.hint}
              value={current}
              onChange={(e) => updateSection(e.target.value)}
            />
          </label>
        );
      })}
    </div>
  );
}
