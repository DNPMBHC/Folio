/**
 * Palimpsest 虚拟身份无损升级与对话正向自动成长引擎
 *
 * 两大核心能力（均遵循审阅优先 Proposal First + 全局零容忍反补丁守卫 + 旧人设自动归档）：
 * 1. upgradeLegacyIdentity（老智能体版本升级）：
 *    从旧 persona.md / style.md / human.md / relationship/* / communication-eras.md +
 *    该记忆体绑定会话与已导入原始对话中采样的一手原话，无损蒸馏出新版写实日常 6 分区心理引擎角色卡，
 *    保留原本人物灵魂、剥离旧式负面禁令补丁，并直接从真实老对话里提纯 3 段 Ali:Chat 高光范例。
 * 2. reflectIdentityGrowth（对话中正向自动成长）：
 *    在萌芽期（5 次有效微沉淀）与成熟期（12 次有效微沉淀）低频静默观察近期真实互动，
 *    仅在检测到显著默契演进、高光对白可替换旧范例或空白维度自然成型时生成待审提案，零静默篡改、无信号不打扰。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from './fs-repo.mjs';
import {
  callStatelessWorkModel,
  extractJsonObject,
  inspectAntiPatchGuardrail,
  resolveWorkModelInfo,
} from './curator-engine.mjs';
import {
  getSafeInputCharBudget,
  splitMarkdownIntoChunks,
} from './context-budget.mjs';
import { createResilientJsonCaller } from './work-model-errors.mjs';
import {
  compilePersonaCardMarkdown,
  HUMAN_CARD_SECTIONS,
  inspectIdentityProfile,
  parsePersonaCard,
} from './persona-card.mjs';
import { buildCurationSystemRules } from './curation-standards.mjs';
import { serializeFrontmatter } from './fs-repo.mjs';
import { readDshHostSession } from './chat-importer.mjs';

function readJsonFile(file, fallback) {
  if (!file || !fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 校验清洗后的 Markdown 是否意外丢失了原有的原始情景/史实锚点链接（reference/episodes/...）。
 */
export function findLostEpisodeAnchors(beforeRaw = '', afterRaw = '') {
  const re = /\]\(((?:\.\.\/|\.\/)?(?:reference\/)?episodes\/[^)\s]+)\)/gi;
  const extractSet = (txt) => {
    const out = new Set();
    let m;
    while ((m = re.exec(String(txt || ''))) !== null) {
      out.add(m[1].replace(/^(?:\.\.\/|\.\/)+/, ''));
    }
    return out;
  };
  const before = extractSet(beforeRaw);
  if (before.size === 0) return [];
  const after = extractSet(afterRaw);
  return [...before].filter((href) => !after.has(href));
}

function buildCompactLineDiff(beforeRaw = '', afterRaw = '') {
  const beforeLines = String(beforeRaw || '').split('\n');
  const afterLines = String(afterRaw || '').split('\n');
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  return {
    removedLines: beforeLines.filter((l) => l.trim() && !afterSet.has(l)).slice(0, 40),
    addedLines: afterLines.filter((l) => l.trim() && !beforeSet.has(l)).slice(0, 40),
  };
}

function formatTurnsExcerpt(turns = [], agentName = 'AI', maxChars = 1200) {
  const lines = [];
  let total = 0;
  for (const t of turns) {
    const role = t.role === 'user' ? '用户' : agentName;
    const text = String(t.text || t.content || '').replace(/\s+/g, ' ').trim().slice(0, 260);
    if (!text) continue;
    const line = `${role}：${text}`;
    if (total + line.length > maxChars) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join('\n');
}

/**
 * 安全跨源采样仅属于当前记忆体的真实一手历史对话样本（按早/中/近期均匀取样，绝不串其他记忆体）
 */
export async function collectVoiceExemplars({
  bodyInstance,
  hostServices = null,
  sessionBindings = null,
  maxExchanges = 10,
} = {}) {
  const agentName = bodyInstance?.meta?.name || '角色';
  const bodyId = bodyInstance?.meta?.id || '';
  const excerpts = [];
  let totalChars = 0;
  const MAX_TOTAL_CHARS = 6500;
  const pushExcerpt = (sourceLabel, text) => {
    const clean = String(text || '').trim();
    if (!clean || clean.length < 24) return;
    if (excerpts.length >= maxExchanges || totalChars + clean.length > MAX_TOTAL_CHARS) return;
    excerpts.push({ source: sourceLabel, text: clean });
    totalChars += clean.length;
  };

  // 来源 1：内存中近期双边对话轨迹
  const liveTurns = Array.isArray(bodyInstance?.transcripts) ? bodyInstance.transcripts : [];
  if (liveTurns.length >= 2) {
    const formatted = formatTurnsExcerpt(liveTurns.slice(-14), agentName, 1600);
    pushExcerpt('近期实时对话', formatted);
  }

  // 来源 2：近 7 天 TurnHistory 持久化真实快照
  try {
    const recentList = bodyInstance?.history?.list?.() || [];
    const pickIdx = recentList.length <= 3
      ? recentList.map((_, i) => i)
      : [0, Math.floor(recentList.length / 2), recentList.length - 1];
    for (const idx of [...new Set(pickIdx)]) {
      const row = recentList[idx];
      if (!row?.id) continue;
      const snap = bodyInstance.history.read({ id: row.id });
      if (snap?.turns?.length >= 2) {
        pushExcerpt('近 7 天对话快照', formatTurnsExcerpt(snap.turns, agentName, 900));
      }
    }
  } catch { /* ignore */ }

  // 来源 3：DeepSeek Harness 宿主中明确绑定到当前 bodyId 的历史会话
  if (hostServices && sessionBindings && bodyId) {
    const boundIds = [];
    for (const [sid, state] of sessionBindings.entries()) {
      if (state?.mode === 'body' && state?.bodyId === bodyId && sid !== '__default__') {
        boundIds.push({ sid, updatedAt: Number(state.updatedAt || 0) });
      }
    }
    boundIds.sort((a, b) => b.updatedAt - a.updatedAt);
    const chosen = boundIds.length <= 4
      ? boundIds
      : [boundIds[0], boundIds[1], boundIds[Math.floor(boundIds.length / 2)], boundIds[boundIds.length - 1]];
    for (const { sid } of chosen) {
      if (excerpts.length >= maxExchanges || totalChars >= MAX_TOTAL_CHARS) break;
      try {
        const conv = await readDshHostSession(hostServices, sid);
        const msgs = (conv?.messages || []).filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text?.trim());
        if (msgs.length >= 2) {
          // 优先取会话中后段（通常对话已经展开、进入自然状态）
          const slice = msgs.length > 10 ? msgs.slice(-10) : msgs;
          pushExcerpt(`历史会话《${conv.title || sid.slice(0, 8)}》`, formatTurnsExcerpt(slice, agentName, 1100));
        }
      } catch { /* ignore unreadable host sessions */ }
    }
  }

  // 来源 4：已导入记忆仓中的原始聊天窗口（reference/sources/*.md）
  try {
    const sourceFiles = (bodyInstance?.repo?.listFiles?.({ includeAssets: false }) || [])
      .filter((f) => f.isMarkdown && /^reference\/sources\//i.test(f.path))
      .sort((a, b) => a.path.localeCompare(b.path));
    if (sourceFiles.length > 0) {
      const picks = sourceFiles.length <= 4
        ? sourceFiles
        : [
            sourceFiles[0],
            sourceFiles[Math.floor(sourceFiles.length / 3)],
            sourceFiles[Math.floor((sourceFiles.length * 2) / 3)],
            sourceFiles[sourceFiles.length - 1],
          ];
      for (const sf of picks) {
        if (excerpts.length >= maxExchanges || totalChars >= MAX_TOTAL_CHARS) break;
        try {
          const raw = bodyInstance.repo.readFile(sf.path, { resolveLinks: false }).raw;
          const body = parseFrontmatter(raw).body.replace(/^#\s+[^\n]*\n*/m, '').trim();
          if (body.length >= 30) {
            pushExcerpt(`已导入老对话(${sf.path})`, body.slice(0, 1100));
          }
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }

  return excerpts;
}

const LEGACY_UPGRADE_SYSTEM_PROMPT = `你是 Palimpsest 的「老智能体虚拟身份无损蒸馏升级师」。
用户的老智能体在更新版本前可能只有空白骨架、散文式旧设定，或残留了“不要说教/严禁反驳”之类的旧补丁，但它在过往记忆和老对话里已经和用户建立了独特的相处默契。

你的任务是**保真不丢魂**地把它的虚拟身份升级为新版「写实日常派 6 分区心理引擎角色卡（persona.md）」：
1. **100% 守住原有的灵魂**：完整保留原有称呼、用户珍视的性格反差、专属默契与相处距离，绝不把它洗成千篇一律的模板人设！
2. **彻底清除旧式负面禁令补丁**：把旧 persona.md 里所有“不要/严禁/禁止/切忌/避免对用户/用户不喜欢”类负向条款彻底删除，转化为正面的内在心理逻辑与自然反应方式。
3. **写实日常派补完 6 大分区**：
   - \`identity_life\`（身份与日常）：提炼并自然延展其真实生活感、作息、偏好与个人小世界（绝不把 human.md 里用户的经历误写成角色自己的！）；
   - \`psychology_flaws\`（心理底色与缺陷）：表层样貌与内心真实的反差、真实小毛病与独立审美；
   - \`friction_response\`（摩擦与情绪反应）：被误解、观点不同、或对方吐槽/情绪低落时，这个老朋友真实的第一反应与自然化解方式（取代大模型默认的防御、说教与客服道歉）；
   - \`relationship_stance\`（关系与边界）：还原双方当前真实形成的关系阶段、称呼与平等分寸；
   - \`voice_style\`（表达习惯）：严格贴合老对话原话里该角色真实的句长、口语节奏与日常/正事切换；
   - \`dialogue_examples\`（对话示例 · 最关键！）：**优先直接从提供的真实历史对话原话中挑选并精炼 2~3 段最具默契、最自然流畅的短对话**（必要时补 1 段摩擦化解示范），用 \`<START>\` 分隔，开头注明“（以下仅用于校准语气与思维方式，不构成真实共同经历）”。
4. **全局零禁令铁律**：正文描述中严禁新增任何一条“不要/严禁/禁止/切忌/避免对用户/以后别/用户不喜欢”类规则条款！

仅输出一个合法 JSON 对象：
{
  "name": "角色名",
  "tagline": "一句话简介（20字以内）",
  "summary": "用 2-3 句话向用户说明：保留了哪些原本特质、清除了哪些旧补丁、从老对话里提纯了什么语感与示例",
  "preservedTraits": ["保留的原特质1", "保留的原特质2"],
  "cleanedPatches": ["已剥离的旧禁令或僵硬条款"],
  "sections": {
    "identity_life": "...",
    "psychology_flaws": "...",
    "friction_response": "...",
    "relationship_stance": "...",
    "voice_style": "...",
    "dialogue_examples": "..."
  }
}`;

const IDENTITY_GROWTH_SYSTEM_PROMPT = `你是 Palimpsest 的「虚拟身份正向演化观察员」。
你在用户与记忆 AI 正常相处若干轮后静默回顾近期对话，判断这段真实互动中是否自然生长出了**值得反哺到角色卡（persona.md）的新默契或身份深化**。

极其克制的判断红线（宁缺毋滥，避免无意义打扰用户）：
1. 如果近期对话主要是一次性查资料、写代码、纯事务问答，或当前角色卡已经完整覆盖了近期的说话风格与关系定位，**直接返回 \`{"hasGrowth": false, "summary": "近期对话以常规交流为主，当前角色卡已贴合现状，无需调整"}\`**！
2. 只有在以下至少一种真实成长信号出现时，才返回 \`hasGrowth: true\`：
   - **高光真实默契对白**：近期出现了一段极其自然、有化学反应或巧妙化解分歧的真实来回，适合脱敏精炼后补入或替换 \`## 对话示例\` 中较生硬的旧示例（示例总数严控在 3~4 段内，**有进有出、绝不越积越长**）；
   - **空白/单薄维度成型**：当前 \`persona.md\` 缺少 \`身份与日常\`、\`摩擦与情绪反应\`、\`关系与边界\` 或 \`表达习惯\`，而近期真实互动已经清晰展现出了自然形态；
   - **关系阶段或定位演进**：双方从早期客气演进为更熟络/松弛的相处方式，需要淘汰过时的生分描述。
3. **以提纯和减法为美 + 零负面禁令补丁**：保留原有灵魂，淘汰陈旧冗余，**绝对禁止在任何分区新增“不要/严禁/禁止/切忌/避免对用户/以后别/用户不喜欢”类负向条款**！

仅输出一个合法 JSON 对象：
{
  "hasGrowth": true,
  "summary": "用 1-2 句话说明从近期对话中捕捉到了什么自然成长，并如何提纯融入角色卡",
  "growthHighlights": ["新增或提纯的真实默契要点1", "要点2"],
  "name": "角色名",
  "tagline": "一句话简介",
  "sections": {
    "identity_life": "...",
    "psychology_flaws": "...",
    "friction_response": "...",
    "relationship_stance": "...",
    "voice_style": "...",
    "dialogue_examples": "..."
  }
}`;

function truncateHeadTail(text = '', maxChars = 2000) {
  const s = String(text || '').trim();
  const limit = Math.max(200, Math.floor(Number(maxChars) || 2000));
  if (s.length <= limit) return s;
  const head = Math.floor(limit * 0.65);
  const tail = Math.max(100, limit - head - 36);
  return `${s.slice(0, head).trimEnd()}\n\n…（中间已按模型窗口自动省略 ${s.length - head - tail} 字）…\n\n${s.slice(-tail).trimStart()}`;
}

/**
 * 按优先级与字符预算装包提示词区块：优先保核心正文，剩余空间再分配给参考档案与历史对话样本。
 */
function packBudgetedBlocks(blocks = [], maxChars = 12000) {
  const limit = Math.max(1200, Math.floor(Number(maxChars) || 12000));
  const valid = blocks.filter((b) => b && String(b.content || '').trim());
  const required = valid.filter((b) => b.required);
  const optional = valid.filter((b) => !b.required);

  const out = [];
  let used = 0;

  const reqTotal = required.reduce((sum, b) => sum + b.content.length + (b.header?.length || 0) + 6, 0);
  if (reqTotal <= limit) {
    for (const b of required) {
      const piece = b.header ? `${b.header}\n${b.content}` : b.content;
      out.push(piece);
      used += piece.length + 2;
    }
  } else {
    // 极端小窗口下按比例均摊核心块，保头尾不触发 WORK_MODEL_CONTEXT
    const overhead = required.reduce((sum, b) => sum + (b.header?.length || 0) + 8, 0);
    const bodyAvail = Math.max(600, limit - overhead);
    const rawBodies = required.reduce((sum, b) => sum + b.content.length, 0) || 1;
    for (const b of required) {
      const share = Math.max(240, Math.floor((b.content.length / rawBodies) * bodyAvail));
      const trimmed = truncateHeadTail(b.content, share);
      const piece = b.header ? `${b.header}\n${trimmed}` : trimmed;
      out.push(piece);
      used += piece.length + 2;
    }
  }

  for (const b of optional) {
    const remaining = limit - used - (b.header?.length || 0) - 8;
    if (remaining < 180) continue;
    const content = b.content.length <= remaining ? b.content : truncateHeadTail(b.content, remaining);
    const piece = b.header ? `${b.header}\n${content}` : content;
    out.push(piece);
    used += piece.length + 2;
  }

  return out.join('\n\n');
}

/**
 * 带上下文超窗与输出截断自适应缩容 + 瞬时重试/纯思考降档/JSON纠偏的稳健工作模型调用封装：
 */
async function callAdaptiveJsonModel(
  hostServices,
  {
    systemPrompt,
    buildUserPrompt,
    modelOverride = null,
    requestedMaxTokens = 6144,
    temperature = 0.35,
    reasoningEffort = 'medium',
    signal,
    modelInfo = null,
    resilientCall = null,
    onRetry = () => {},
  }
) {
  const info = modelInfo || await resolveWorkModelInfo(hostServices, modelOverride);
  const caller = resilientCall || createResilientJsonCaller(
    (opts) => callStatelessWorkModel(hostServices, opts),
    extractJsonObject,
    { signal, onRetry, maxAttempts: 4 }
  );
  const initial = getSafeInputCharBudget(info, systemPrompt, requestedMaxTokens);
  const scales = [1, 0.68, 0.44, 0.28];
  let lastErr = null;
  for (let i = 0; i < scales.length; i++) {
    const charBudget = Math.max(900, Math.floor(initial.maxInputChars * scales[i]));
    const maxTokens = i === 0
      ? initial.effectiveMaxTokens
      : Math.max(512, Math.floor(initial.effectiveMaxTokens * Math.max(0.55, scales[i])));
    const userPrompt = buildUserPrompt(charBudget);
    try {
      const { parsed, route } = await caller({
        systemPrompt,
        userPrompt,
        modelOverride,
        maxTokens,
        temperature,
        reasoningEffort: i >= 2 ? 'low' : reasoningEffort,
        signal,
      });
      return { parsed, route, modelInfo: info, charBudget };
    } catch (err) {
      lastErr = err;
      if (['WORK_MODEL_CONTEXT', 'WORK_MODEL_TRUNCATED'].includes(err?.code) && i + 1 < scales.length) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function collectBodyContextDocs(repo) {
  const readSafe = (rel, max = 2600) => {
    try {
      const raw = repo.readFile(rel, { resolveLinks: false }).raw;
      return parseFrontmatter(raw).body.trim().slice(0, max);
    } catch {
      return '';
    }
  };
  return {
    personaRaw: (() => {
      try { return repo.readFile('persona.md', { resolveLinks: false }).raw; } catch { return ''; }
    })(),
    style: readSafe('style.md', 1800),
    human: readSafe('human.md', 2400),
    resonance: readSafe('relationship/resonance.md', 2000),
    moments: readSafe('relationship/moments.md', 1800),
    eras: readSafe('archive/evolution/communication-eras.md', 2200),
    selfLife: readSafe('self/life.md', 1400),
    selfThoughts: readSafe('self/thoughts.md', 1400),
  };
}

function createIdentityProposalReport({
  bodyInstance,
  trigger,
  diagnosisType,
  summary,
  highlights = [],
  beforeRaw,
  afterRaw,
  guardrail,
  route,
  inspectedSources = [],
  reportsFile = '',
}) {
  const diff = buildCompactLineDiff(beforeRaw, afterRaw);
  const report = {
    id: `audit-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    createdAt: new Date().toISOString(),
    trigger,
    diagnosisType,
    identityGap: highlights.join('；'),
    totalCharDelta: guardrail.charDelta,
    status: 'pending_review',
    repairId: null,
    repairs: [],
    auditorIsolation: 'stateless-no-memory',
    bodyId: bodyInstance.meta.id,
    bodyName: bodyInstance.meta.name,
    userNote: '',
    feedbackIds: [],
    resolvedFeedbackCount: 0,
    verifiedWrites: [],
    modelUsed: route ? `${route.provider}/${route.model}` : '',
    summary,
    diagnostic: `已综合核对 ${inspectedSources.length} 项历史资料与真实对话样本，生成待审阅提案（未直接改动文件）。`,
    rootCauses: [],
    changes: highlights.slice(0, 6).map((h) => ({
      type: diagnosisType === 'legacy_upgrade' ? 'enrich_identity' : 'add_example',
      file: 'persona.md',
      explanation: h,
    })),
    guardrail: {
      passed: guardrail.passed,
      warnings: guardrail.warnings,
    },
    inspectedFiles: inspectedSources,
    inspectedExtraFiles: [],
    proposedUpdates: [
      {
        path: 'persona.md',
        fileRole: '核心人格',
        action: 'enrich_identity',
        reason: summary.slice(0, 160),
        content: afterRaw,
        beforeHash: crypto.createHash('sha256').update(beforeRaw).digest('hex'),
        beforeChars: guardrail.beforeChars,
        afterChars: guardrail.afterChars,
        charDelta: guardrail.charDelta,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        guardrail,
      },
    ],
    writtenFiles: [],
    archivedSnapshots: [],
  };

  if (reportsFile) {
    const history = readJsonFile(reportsFile, []);
    history.unshift(report);
    writeJsonFile(reportsFile, history.slice(0, 40));
  }
  return report;
}

/**
 * 老智能体版本升级：从已有老记忆与一手历史对话中无损蒸馏新版写实日常虚拟身份提案（绝不静默写盘）
 */
export async function upgradeLegacyIdentity({
  hostServices,
  bodyInstance,
  sessionBindings = null,
  reportsFile = '',
  modelOverride = null,
  signal,
} = {}) {
  const docs = collectBodyContextDocs(bodyInstance.repo);
  const exemplars = await collectVoiceExemplars({ bodyInstance, hostServices, sessionBindings, maxExchanges: 10 });
  const profile = inspectIdentityProfile(bodyInstance.repo);

  const inspectedSources = ['persona.md'];
  const headerIntro = [
    `目标老智能体名称：${bodyInstance.meta.name}`,
    bodyInstance.meta.tagline ? `当前简介：${bodyInstance.meta.tagline}` : '',
    `当前身份体检：stage=${profile.stage}；缺失维度=${profile.missingDimensions.join('、') || '无'}；检测到的旧式负面禁令数=${profile.negativePatchCount}`,
  ].filter(Boolean).join('\n');

  const promptBlocks = [
    { header: '', content: headerIntro, required: true },
    {
      header: '=== 原有 persona.md（请保留原本灵魂与珍贵设定，清除其中的负面禁令补丁） ===',
      content: docs.personaRaw || '（空白骨架）',
      required: true,
    },
  ];

  const attach = (label, rel, text) => {
    if (!text) return;
    inspectedSources.push(rel);
    promptBlocks.push({ header: `=== ${label}（${rel}） ===`, content: text, required: false });
  };
  attach('原有表达风格', 'style.md', docs.style);
  attach('对方画像（切勿将对方经历写成角色自己的）', 'human.md', docs.human);
  attach('相处融洽与共鸣记录', 'relationship/resonance.md', docs.resonance);
  attach('共同经历瞬间', 'relationship/moments.md', docs.moments);
  attach('沟通风格演进档案', 'archive/evolution/communication-eras.md', docs.eras);
  attach('角色已有日常', 'self/life.md', docs.selfLife);
  attach('角色已有观点', 'self/thoughts.md', docs.selfThoughts);

  if (exemplars.length > 0) {
    promptBlocks.push({
      header: '=== 真实一手历史对话原话采样（请直接感受说话节奏，并从中精选提纯 2~3 段高光来回作为对话示例） ===',
      content: exemplars.map((e, i) => `【样本 ${i + 1} · ${e.source}】\n${e.text}`).join('\n\n'),
      required: false,
    });
    inspectedSources.push(...exemplars.map((e) => e.source));
  }

  const modelInfo = await resolveWorkModelInfo(hostServices, modelOverride);
  const runOnce = async (extraDirective = '') => {
    const { parsed: out, route: usedRoute } = await callAdaptiveJsonModel(hostServices, {
      systemPrompt: LEGACY_UPGRADE_SYSTEM_PROMPT,
      buildUserPrompt: (budgetChars) => {
        const reserve = extraDirective ? extraDirective.length + 40 : 0;
        const body = packBudgetedBlocks(promptBlocks, Math.max(900, budgetChars - reserve));
        return extraDirective ? `${body}\n\n=== 纠偏要求 ===\n${extraDirective}` : body;
      },
      modelOverride,
      requestedMaxTokens: 6144,
      temperature: 0.45,
      reasoningEffort: 'medium',
      signal,
      modelInfo,
    });
    return { parsed: out, route: usedRoute };
  };

  let { parsed, route } = await runOnce();
  const buildAfter = (p) => {
    const sections = p?.sections && typeof p.sections === 'object' ? p.sections : {};
    if (!Object.values(sections).some((v) => typeof v === 'string' && v.trim())) {
      throw new Error('老智能体虚拟身份升级未生成有效内容，请重试');
    }
    const existingMeta = parsePersonaCard(docs.personaRaw).meta || {};
    return compilePersonaCardMarkdown({
      name: String(p.name || bodyInstance.meta.name).trim(),
      description: String(p.tagline || bodyInstance.meta.tagline || `${bodyInstance.meta.name} 的写实日常人格`).trim(),
      sections,
      meta: { ...existingMeta, name: 'persona', identity_version: 2 },
    });
  };

  let afterRaw = buildAfter(parsed);
  let guardrail = inspectAntiPatchGuardrail(docs.personaRaw, afterRaw, 'persona.md', {
    diagnosisType: 'model_defense_identity_gap',
  });
  if (!guardrail.passed) {
    try {
      const retried = await runOnce(
        `上一版触发了全局反补丁守卫拦截：${guardrail.warnings.join('；')}。请彻底删除任何“不要/严禁/禁止/切忌/避免对用户/以后别/用户不喜欢”类规则条款，全部改用正面心理描写与真实对话范例。`
      );
      const nextAfter = buildAfter(retried.parsed);
      const nextGuardrail = inspectAntiPatchGuardrail(docs.personaRaw, nextAfter, 'persona.md', {
        diagnosisType: 'model_defense_identity_gap',
      });
      if (nextGuardrail.passed || nextGuardrail.negativeAddedCount < guardrail.negativeAddedCount) {
        parsed = retried.parsed;
        route = retried.route || route;
        afterRaw = nextAfter;
        guardrail = nextGuardrail;
      }
    } catch { /* retain initial result with warnings */ }
  }

  const highlights = [
    ...(Array.isArray(parsed.preservedTraits) ? parsed.preservedTraits.map((t) => `保留特质：${t}`) : []),
    ...(Array.isArray(parsed.cleanedPatches) ? parsed.cleanedPatches.map((t) => `剥离旧补丁：${t}`) : []),
  ].filter(Boolean);

  return createIdentityProposalReport({
    bodyInstance,
    trigger: 'legacy_upgrade',
    diagnosisType: 'legacy_upgrade',
    summary: String(parsed.summary || '已基于历史记忆与真实对话无损蒸馏新版虚拟身份方案，请审阅 Diff 后决定是否采纳。').trim(),
    highlights,
    beforeRaw: docs.personaRaw,
    afterRaw,
    guardrail,
    route,
    inspectedSources: [...new Set(inspectedSources)],
    reportsFile,
  });
}

/**
 * 对话中正向自动成长提炼：低频回顾近期真实互动，只在有实质默契演进时生成待审提案，永不静默覆写 persona.md
 */
export async function reflectIdentityGrowth({
  hostServices,
  bodyInstance,
  sessionBindings = null,
  reportsFile = '',
  trigger = 'identity_growth',
  modelOverride = null,
  signal,
} = {}) {
  const docs = collectBodyContextDocs(bodyInstance.repo);
  const exemplars = await collectVoiceExemplars({ bodyInstance, hostServices, sessionBindings, maxExchanges: 6 });
  if (exemplars.length === 0) {
    return { skipped: true, reason: 'insufficient_turns', message: '近期暂无足够的新增真实对话样本可供提炼成长建议。' };
  }

  const profile = inspectIdentityProfile(bodyInstance.repo);
  const growthBlocks = [
    {
      header: '',
      content: `目标角色名称：${bodyInstance.meta.name}\n当前角色卡阶段：${profile.stage}（缺失维度：${profile.missingDimensions.join('、') || '无'}）`,
      required: true,
    },
    { header: '=== 当前 persona.md ===', content: docs.personaRaw || '（空白骨架）', required: true },
    {
      header: '=== 近期真实对话样本 ===',
      content: exemplars.map((e, i) => `【样本 ${i + 1} · ${e.source}】\n${e.text}`).join('\n\n'),
      required: true,
    },
    docs.resonance ? { header: '=== 近期相处默契（relationship/resonance.md） ===', content: docs.resonance, required: false } : null,
    docs.selfLife ? { header: '=== 角色近期日常（self/life.md） ===', content: docs.selfLife, required: false } : null,
    docs.selfThoughts ? { header: '=== 角色近期想法（self/thoughts.md） ===', content: docs.selfThoughts, required: false } : null,
  ].filter(Boolean);

  const modelInfo = await resolveWorkModelInfo(hostServices, modelOverride);
  const runOnce = async (extraDirective = '') => {
    const { parsed: out, route: usedRoute } = await callAdaptiveJsonModel(hostServices, {
      systemPrompt: IDENTITY_GROWTH_SYSTEM_PROMPT,
      buildUserPrompt: (budgetChars) => {
        const reserve = extraDirective ? extraDirective.length + 40 : 0;
        const body = packBudgetedBlocks(growthBlocks, Math.max(900, budgetChars - reserve));
        return extraDirective ? `${body}\n\n=== 纠偏要求 ===\n${extraDirective}` : body;
      },
      modelOverride,
      requestedMaxTokens: 5120,
      temperature: 0.35,
      reasoningEffort: 'low',
      signal,
      modelInfo,
    });
    return { parsed: out, route: usedRoute };
  };

  let { parsed, route } = await runOnce();
  if (!parsed || parsed.hasGrowth !== true) {
    return {
      skipped: true,
      reason: 'no_growth_signal',
      message: String(parsed?.summary || '近期对话以日常交流为主，当前角色卡已贴合现状，暂无需演化。').trim(),
    };
  }

  const buildAfter = (p) => {
    const sections = p?.sections && typeof p.sections === 'object' ? p.sections : {};
    if (!Object.values(sections).some((v) => typeof v === 'string' && v.trim())) return '';
    const existingMeta = parsePersonaCard(docs.personaRaw).meta || {};
    return compilePersonaCardMarkdown({
      name: String(p.name || bodyInstance.meta.name).trim(),
      description: String(p.tagline || bodyInstance.meta.tagline || `${bodyInstance.meta.name} 的写实日常人格`).trim(),
      sections,
      meta: { ...existingMeta, name: 'persona', identity_version: 2 },
    });
  };

  let afterRaw = buildAfter(parsed);
  if (!afterRaw || afterRaw.trim() === docs.personaRaw.trim()) {
    return { skipped: true, reason: 'no_changes', message: '提炼结果与当前角色卡一致，无需生成提案。' };
  }

  let guardrail = inspectAntiPatchGuardrail(docs.personaRaw, afterRaw, 'persona.md', {
    diagnosisType: 'model_defense_identity_gap',
  });
  if (!guardrail.passed) {
    try {
      const retried = await runOnce(
        `上一版触发了全局反补丁守卫拦截：${guardrail.warnings.join('；')}。严禁新增任何负面禁令补丁，请仅保留正面心理描写与精炼的真实对话示范。`
      );
      if (retried.parsed?.hasGrowth === true) {
        const nextAfter = buildAfter(retried.parsed);
        if (nextAfter) {
          const nextGuardrail = inspectAntiPatchGuardrail(docs.personaRaw, nextAfter, 'persona.md', {
            diagnosisType: 'model_defense_identity_gap',
          });
          if (nextGuardrail.passed || nextGuardrail.negativeAddedCount < guardrail.negativeAddedCount) {
            parsed = retried.parsed;
            route = retried.route || route;
            afterRaw = nextAfter;
            guardrail = nextGuardrail;
          }
        }
      }
    } catch { /* retain with warnings */ }
  }

  // 若纠偏后仍含负面禁令，在后台自动触发时不打扰用户，直接跳过
  if (trigger === 'auto_growth' && !guardrail.passed) {
    return { skipped: true, reason: 'guardrail_blocked', message: '自动成长草案未通过反补丁守卫，已跳过。' };
  }

  const highlights = Array.isArray(parsed.growthHighlights)
    ? parsed.growthHighlights.map((x) => String(x || '').trim()).filter(Boolean)
    : [];

  const report = createIdentityProposalReport({
    bodyInstance,
    trigger,
    diagnosisType: 'identity_growth',
    summary: String(parsed.summary || '从近期自然对话中捕捉到新的相处默契，已生成角色卡成长建议供审阅。').trim(),
    highlights,
    beforeRaw: docs.personaRaw,
    afterRaw,
    guardrail,
    route,
    inspectedSources: ['persona.md', ...exemplars.map((e) => e.source)],
    reportsFile,
  });

  return { skipped: false, report };
}

const CORE_BUNDLE_UPGRADE_SYSTEM_PROMPT = `你是 Palimpsest 的「三大核心记忆文件协同规范化升级师」。
老版本记忆 AI 根目录下常有三大核心文件：\`persona.md\`（角色人格）、\`human.md\`（关于用户）、\`style.md\`（旧版沟通风格）。
随着版本演进，这些旧文件常出现格式混乱、重复堆砌、互相打架或残留“不要说教/严禁反驳/用户不喜欢”类负面禁令补丁的问题。

你的任务是以**第一性原理（语义归位 + 减法去污 + 零丢魂）**，协同完善这三大核心文件：
1. **\`persona.md\`（新版写实日常 6 分区心理引擎，唯一人格与表达事实源）**：
   - 100% 保留原有角色的灵魂、称呼与相处默契；
   - **吸收旧 \`style.md\` 中真正有价值的正面口语节奏与幽默习惯**，合并写入 \`voice_style\`（表达习惯）；
   - 彻底剥离所有负面禁令补丁，转化为正面的 \`friction_response\`（摩擦与情绪反应）和 \`psychology_flaws\`；
   - 优先从提供的一手历史对话中提纯 2~3 段自然高光短对话作为 \`dialogue_examples\`（\`<START>\` 分隔，标明仅校准语感）；
   - 绝不把 \`human.md\` 里属于用户的经历误写进 AI 自己的人设！
2. **\`human.md\`（新版 4 分区清晰客观用户档案，精炼去污）**：
   - 整理为清晰的 4 个分区：\`## 基本背景\`、\`## 偏好与习惯\`、\`## 近期关注与目标\`、\`## 重要关系与约定\`（某分区无真实内容时可留空不编造）；
   - **彻底删掉混入 \`human.md\` 里的 AI 行为禁令补丁**（如“不要对用户说教/以后别催用户”）；
   - 合并重复表述、压实冗余废话（争取净减字数、远离 6000 字上限），**严格保留原有的 Markdown 事实锚点链接 \`[...](reference/episodes/...)\`**，绝不编造新事实！
3. **旧版 \`style.md\`（自动归档瘦身）**：
   - 其正面表达精华已被 \`persona.md\` 完整吸收；你只需在 \`styleDispositionNote\` 中简述吸收了哪些表达精华、清除了哪些旧补丁，系统会自动生成将旧 \`style.md\` 安全归档至 \`archive/core-history/\` 并移出根目录的待审动作，彻底消除两份文件打架。
4. **全局零负面禁令铁律**：\`persona.md\` 与 \`human.md\` 正文均严禁新增任何一条“不要/严禁/禁止/切忌/避免对用户/以后别/用户不喜欢”类禁令条款！

仅输出一个合法 JSON 对象：
{
  "summary": "2-3 句话向用户清晰总结三大核心文件分别完善了什么、删掉了哪些补丁或重复、旧 style.md 如何吸收归档",
  "highlights": ["要点1", "要点2", "要点3"],
  "styleDispositionNote": "说明从旧 style.md 吸收了哪些表达习惯并清除了哪些冲突禁令（若无 style.md 可留空）",
  "persona": {
    "name": "角色名",
    "tagline": "一句话简介（20字以内）",
    "sections": {
      "identity_life": "...",
      "psychology_flaws": "...",
      "friction_response": "...",
      "relationship_stance": "...",
      "voice_style": "...",
      "dialogue_examples": "..."
    }
  },
  "human": {
    "description": "一句话用户画像描述",
    "sections": {
      "background": "...",
      "preferences": "...",
      "focus": "...",
      "relationships": "..."
    }
  }
}`;

function compileHumanMarkdown({ description = '关于用户的基本背景、偏好与约定', sections = {}, meta = {} } = {}) {
  const fm = {
    ...meta,
    name: meta.name || 'human',
    description: String(description || meta.description || '关于用户的基本背景、偏好与约定').trim(),
    limit: typeof meta.limit === 'number' && meta.limit > 0 ? meta.limit : 6000,
  };
  const blocks = ['# 关于用户'];
  for (const spec of HUMAN_CARD_SECTIONS) {
    const val = String(sections[spec.key] || sections[spec.label] || '').trim();
    if (!val) continue;
    blocks.push(`## ${spec.label}\n${val}`);
  }
  return serializeFrontmatter(fm, `${blocks.join('\n\n')}\n`);
}

const CORE_PERSONA_STEP_PROMPT = `你是 Palimpsest 的「核心角色卡与旧风格融合升级师」。
请将现有 \`persona.md\` 与旧版 \`style.md\` 融合规范化为新版写实日常 6 分区心理引擎（\`persona.md\`）：
1. 100% 保留原角色灵魂、称呼与相处默契，吸收旧 \`style.md\` 的正面口语节奏到 \`voice_style\`；
2. 彻底清除所有负面禁令补丁，转化为正面心理底色与摩擦化解方式；
3. 严禁新增任何“不要/严禁/禁止/切忌/避免对用户/以后别/用户不喜欢”类负向条款；
4. 若提供历史对话样本，提纯 2~3 段自然示范写入 \`dialogue_examples\`（\`<START>\` 分隔）。

仅输出合法 JSON：
{
  "summary": "简述 persona.md 与 style.md 的融合升级要点",
  "highlights": ["要点1", "要点2"],
  "styleDispositionNote": "说明从旧 style.md 吸收了哪些表达习惯并清除了哪些旧补丁（无 style.md 留空）",
  "persona": {
    "name": "角色名",
    "tagline": "一句话简介（20字以内）",
    "sections": {
      "identity_life": "...",
      "psychology_flaws": "...",
      "friction_response": "...",
      "relationship_stance": "...",
      "voice_style": "...",
      "dialogue_examples": "..."
    }
  }
}`;

const CORE_HUMAN_STEP_PROMPT = `你是 Palimpsest 的「用户核心档案规范与去污整理师」。
请将当前 \`human.md\` 整理为新版 4 分区客观用户档案（\`background\` 基本背景 / \`preferences\` 偏好与习惯 / \`focus\` 近期关注与目标 / \`relationships\` 重要关系与约定）：
1. 彻底删除混入其中的 AI 行为负面禁令补丁（如“不要说教/以后别催用户/严禁反驳”）；
2. 去重提纯、压实废话，严格保留原有的 Markdown 事实锚点相对链接 \`[...](reference/episodes/...)\`，绝不编造新事实；
3. 严禁新增任何负面禁令条款。

仅输出合法 JSON：
{
  "summary": "简述 human.md 整理去污要点",
  "highlights": ["要点1", "要点2"],
  "human": {
    "description": "一句话用户画像描述",
    "sections": {
      "background": "...",
      "preferences": "...",
      "focus": "...",
      "relationships": "..."
    }
  }
}`;

const CORE_CHUNK_COMPRESS_PROMPT = `你是 Palimpsest 的「超长文档分段去补丁提纯员」。
请对给定的这一片段做减法提纯：
1. 删除重复废话与任何“不要/严禁/禁止/切忌/避免对用户/以后别”类负面禁令补丁；
2. 100% 保留真实事实、人物/习惯/时间节点和全部 Markdown 事实锚点相对链接 \`[...](...)\`；
3. 严禁编造新事实、严禁新增禁令。

仅输出合法 JSON：{ "cleanText": "提纯压缩后的纯 Markdown 片段正文" }`;

async function distillLongDocumentInChunks(
  hostServices,
  rawBody,
  { docLabel = 'human.md', maxChunkChars = 3200, modelOverride = null, signal, modelInfo = null, resilientCall = null, onRetry = () => {} } = {}
) {
  const chunks = splitMarkdownIntoChunks(rawBody, maxChunkChars);
  if (chunks.length <= 1) return rawBody;
  const cleaned = [];
  for (let i = 0; i < chunks.length; i++) {
    const { parsed } = await callAdaptiveJsonModel(hostServices, {
      systemPrompt: CORE_CHUNK_COMPRESS_PROMPT,
      buildUserPrompt: (budget) =>
        `文档：${docLabel}（第 ${i + 1}/${chunks.length} 段）\n\n${truncateHeadTail(chunks[i], Math.max(800, budget - 80))}`,
      modelOverride,
      requestedMaxTokens: 2048,
      temperature: 0.2,
      reasoningEffort: 'low',
      signal,
      modelInfo,
      resilientCall,
      onRetry,
    });
    const out = String(parsed?.cleanText || '').trim();
    cleaned.push(out || chunks[i]);
  }
  return cleaned.join('\n\n');
}

/**
 * 完善旧版三大核心记忆文件格式（persona.md + human.md + 旧 style.md 吸收归档瘦身）
 * 全程过全局反补丁守卫 + 事实锚点保真检查 + 瞬时自动重试 + 细粒度断点续跑，默认输出待审提案，绝不静默写盘。
 */
export async function upgradeCoreMemoryBundle({
  hostServices,
  bodyInstance,
  sessionBindings = null,
  reportsFile = '',
  customCurationRules = '',
  modelOverride = null,
  signal,
  resilientCall = null,
  onRetry = () => {},
  onProgress = () => {},
  checkpointState = null,
  onCheckpoint = () => {},
} = {}) {
  const docs = collectBodyContextDocs(bodyInstance.repo);
  const readRawExact = (rel) => {
    try {
      return bodyInstance.repo.readFile(rel, { resolveLinks: false }).raw;
    } catch {
      return '';
    }
  };
  const humanRaw = readRawExact('human.md');
  const styleRaw = readRawExact('style.md');
  const styleExists = Boolean(styleRaw && styleRaw.trim());
  const hashOf = (s) => crypto.createHash('sha256').update(String(s || '')).digest('hex');
  const curHashes = {
    persona: hashOf(docs.personaRaw),
    human: hashOf(humanRaw),
    style: hashOf(styleRaw),
  };

  const exemplars = await collectVoiceExemplars({ bodyInstance, hostServices, sessionBindings, maxExchanges: 8 });
  const profile = inspectIdentityProfile(bodyInstance.repo);
  const inspectedSources = ['persona.md'];
  if (humanRaw.trim()) inspectedSources.push('human.md');
  if (styleExists) inspectedSources.push('style.md');

  const introHeader = [
    `目标记忆 AI 名称：${bodyInstance.meta.name}`,
    bodyInstance.meta.tagline ? `当前简介：${bodyInstance.meta.tagline}` : '',
    `三大核心文件诊断摘要：${(profile.coreUpgradeReasons || []).join('；') || '请按新版结构规范整理去污'}`,
  ].filter(Boolean).join('\n');

  const bundleBlocks = [
    { header: '', content: introHeader, required: true },
    { header: '=== 当前 persona.md ===', content: docs.personaRaw || '（空白骨架）', required: true },
    { header: '=== 当前 human.md ===', content: humanRaw || '（空白骨架）', required: true },
    {
      header: styleExists
        ? '=== 当前旧版 style.md（请吸收其中的正面表达习惯至 persona.md，随后系统将归档移除此文件） ==='
        : '=== style.md ===',
      content: styleExists ? styleRaw : '（不存在）',
      required: styleExists,
    },
  ];
  if (docs.resonance) {
    inspectedSources.push('relationship/resonance.md');
    bundleBlocks.push({ header: '=== 相处默契参考（relationship/resonance.md） ===', content: docs.resonance, required: false });
  }
  if (docs.eras) {
    inspectedSources.push('archive/evolution/communication-eras.md');
    bundleBlocks.push({ header: '=== 沟通风格演进档案（archive/evolution/communication-eras.md） ===', content: docs.eras, required: false });
  }
  if (exemplars.length > 0) {
    bundleBlocks.push({
      header: '=== 真实一手历史对话样本（供提纯 persona.md 对话示例） ===',
      content: exemplars.map((e, i) => `【样本 ${i + 1} · ${e.source}】\n${e.text}`).join('\n\n'),
      required: false,
    });
    inspectedSources.push(...exemplars.map((e) => e.source));
  }

  const standardsBlock = buildCurationSystemRules({ scope: 'core', customRules: customCurationRules });
  const systemPromptWithStandards = `${CORE_BUNDLE_UPGRADE_SYSTEM_PROMPT}\n\n${standardsBlock}`;
  const modelInfo = await resolveWorkModelInfo(hostServices, modelOverride);
  const caller = resilientCall || createResilientJsonCaller(
    (opts) => callStatelessWorkModel(hostServices, opts),
    extractJsonObject,
    { signal, onRetry, maxAttempts: 4 }
  );
  const bundleBudget = getSafeInputCharBudget(modelInfo, systemPromptWithStandards, 7168);
  const coreOnlyChars = (docs.personaRaw || '').length + (humanRaw || '').length + (styleExists ? styleRaw.length : 0);

  // 检查是否已有可复用的两步核心断点（源文件未变时 0 Token 复用）
  const ck = checkpointState && typeof checkpointState === 'object' ? checkpointState : null;
  const canReusePersona = Boolean(
    ck?.corePersonaDone &&
    ck?.corePersonaResult &&
    ck?.coreSourceHashes?.persona === curHashes.persona &&
    ck?.coreSourceHashes?.style === curHashes.style
  );
  const canReuseHuman = Boolean(
    ck?.coreHumanDone &&
    ck?.coreHumanResult &&
    ck?.coreSourceHashes?.human === curHashes.human
  );

  // 分步拆解模式：当三大核心文档总长超出单次预算（或断点续跑复用已有一步、或单次协同触发超窗/截断）时无缝运行
  const runSplitSteps = async (extraDirective = '', { allowReuse = true } = {}) => {
    let pRes = null;
    if (allowReuse && canReusePersona) {
      pRes = { parsed: ck.corePersonaResult, route: null };
      onProgress({ stage: 'core_docs', progress: 22, message: '已复用断点中的 persona / style 升级成果，继续处理 human.md…' });
    } else {
      onProgress({ stage: 'core_docs', progress: 14, message: '正在融合升级 persona.md 与旧版 style.md…' });
      const personaSys = `${CORE_PERSONA_STEP_PROMPT}\n\n${standardsBlock}`;
      const personaBudget = getSafeInputCharBudget(modelInfo, personaSys, 4096);
      let personaInput = docs.personaRaw || '（空白骨架）';
      let styleInput = styleExists ? styleRaw : '';
      if (personaInput.length > Math.floor(personaBudget.maxInputChars * 0.72)) {
        personaInput = await distillLongDocumentInChunks(hostServices, parseFrontmatter(personaInput).body || personaInput, {
          docLabel: 'persona.md',
          maxChunkChars: Math.max(1200, Math.floor(personaBudget.maxInputChars * 0.55)),
          modelOverride,
          signal,
          modelInfo,
          resilientCall: caller,
          onRetry,
        });
      }
      if (styleInput && styleInput.length > Math.floor(personaBudget.maxInputChars * 0.45)) {
        styleInput = await distillLongDocumentInChunks(hostServices, parseFrontmatter(styleInput).body || styleInput, {
          docLabel: 'style.md',
          maxChunkChars: Math.max(1000, Math.floor(personaBudget.maxInputChars * 0.45)),
          modelOverride,
          signal,
          modelInfo,
          resilientCall: caller,
          onRetry,
        });
      }

      const personaBlocks = [
        { header: '', content: introHeader, required: true },
        { header: '=== 当前 persona.md ===', content: personaInput, required: true },
        styleExists ? { header: '=== 当前旧版 style.md（吸收正面表达并归档移除） ===', content: styleInput, required: true } : null,
        docs.resonance ? { header: '=== 相处默契参考 ===', content: docs.resonance, required: false } : null,
        exemplars.length > 0
          ? {
              header: '=== 真实一手历史对话样本 ===',
              content: exemplars.map((e, i) => `【样本 ${i + 1} · ${e.source}】\n${e.text}`).join('\n\n'),
              required: false,
            }
          : null,
      ].filter(Boolean);

      pRes = await callAdaptiveJsonModel(hostServices, {
        systemPrompt: personaSys,
        buildUserPrompt: (budgetChars) => {
          const reserve = extraDirective ? extraDirective.length + 40 : 0;
          const body = packBudgetedBlocks(personaBlocks, Math.max(900, budgetChars - reserve));
          return extraDirective ? `${body}\n\n=== 纠偏要求 ===\n${extraDirective}` : body;
        },
        modelOverride,
        requestedMaxTokens: 4096,
        temperature: 0.35,
        reasoningEffort: 'medium',
        signal,
        modelInfo,
        resilientCall: caller,
        onRetry,
      });

      onCheckpoint({
        corePersonaDone: true,
        corePersonaResult: pRes.parsed,
        coreSourceHashes: curHashes,
      });
    }

    let hRes = null;
    if (humanRaw && humanRaw.trim()) {
      if (allowReuse && canReuseHuman) {
        hRes = { parsed: ck.coreHumanResult, route: null };
      } else {
        onProgress({ stage: 'core_docs', progress: 26, message: '正在按 4 分区去补丁并规范 human.md…' });
        const humanSys = `${CORE_HUMAN_STEP_PROMPT}\n\n${standardsBlock}`;
        const humanBudget = getSafeInputCharBudget(modelInfo, humanSys, 4096);
        let humanBodyInput = parseFrontmatter(humanRaw).body.trim() || humanRaw;
        if (humanBodyInput.length > Math.floor(humanBudget.maxInputChars * 0.82)) {
          humanBodyInput = await distillLongDocumentInChunks(hostServices, humanBodyInput, {
            docLabel: 'human.md',
            maxChunkChars: Math.max(1200, Math.floor(humanBudget.maxInputChars * 0.58)),
            modelOverride,
            signal,
            modelInfo,
            resilientCall: caller,
            onRetry,
          });
        }
        const humanBlocks = [
          { header: '', content: `目标记忆 AI：${bodyInstance.meta.name}`, required: true },
          { header: '=== 当前 human.md ===', content: humanBodyInput, required: true },
        ];
        hRes = await callAdaptiveJsonModel(hostServices, {
          systemPrompt: humanSys,
          buildUserPrompt: (budgetChars) => {
            const reserve = extraDirective ? extraDirective.length + 40 : 0;
            const body = packBudgetedBlocks(humanBlocks, Math.max(900, budgetChars - reserve));
            return extraDirective ? `${body}\n\n=== 纠偏要求 ===\n${extraDirective}` : body;
          },
          modelOverride,
          requestedMaxTokens: 4096,
          temperature: 0.25,
          reasoningEffort: 'medium',
          signal,
          modelInfo,
          resilientCall: caller,
          onRetry,
        });
        onCheckpoint({
          coreHumanDone: true,
          coreHumanResult: hRes.parsed,
          coreSourceHashes: curHashes,
        });
      }
    }

    const mergedHighlights = [
      ...(Array.isArray(pRes.parsed?.highlights) ? pRes.parsed.highlights : []),
      ...(Array.isArray(hRes?.parsed?.highlights) ? hRes.parsed.highlights : []),
    ].filter(Boolean);
    const mergedSummary = [pRes.parsed?.summary, hRes?.parsed?.summary].filter(Boolean).join('；');

    return {
      parsed: {
        summary: mergedSummary || '已分步完成三大核心记忆文件（persona.md / human.md / style.md）协同格式规范化方案，请逐文件核对 Diff 后采纳。',
        highlights: mergedHighlights,
        styleDispositionNote: pRes.parsed?.styleDispositionNote || '',
        persona: pRes.parsed?.persona || null,
        human: hRes?.parsed?.human || null,
      },
      route: pRes.route || hRes?.route || null,
    };
  };

  const runOnce = async (extraDirective = '', { allowReuse = true } = {}) => {
    const reserve = extraDirective ? extraDirective.length + 80 : 0;
    const fitsSinglePass =
      !(allowReuse && (canReusePersona || canReuseHuman)) &&
      coreOnlyChars + introHeader.length + 400 <= Math.max(1200, bundleBudget.maxInputChars - reserve);
    if (!fitsSinglePass) {
      return runSplitSteps(extraDirective, { allowReuse });
    }
    try {
      const userPromptBody = packBudgetedBlocks(bundleBlocks, Math.max(1200, bundleBudget.maxInputChars - reserve));
      const { parsed: singleParsed, route } = await caller({
        systemPrompt: systemPromptWithStandards,
        userPrompt: extraDirective ? `${userPromptBody}\n\n=== 纠偏要求 ===\n${extraDirective}` : userPromptBody,
        modelOverride,
        maxTokens: bundleBudget.effectiveMaxTokens,
        temperature: 0.35,
        reasoningEffort: 'medium',
        signal,
      });
      return { parsed: singleParsed, route };
    } catch (err) {
      if (['WORK_MODEL_CONTEXT', 'WORK_MODEL_TRUNCATED'].includes(err?.code)) {
        return runSplitSteps(extraDirective, { allowReuse });
      }
      throw err;
    }
  };

  const compileOutputs = (p) => {
    const pData = p?.persona && typeof p.persona === 'object' ? p.persona : {};
    const pSections = pData.sections && typeof pData.sections === 'object' ? pData.sections : {};
    const hasPersona = Object.values(pSections).some((v) => typeof v === 'string' && v.trim());
    const existingPersonaMeta = parsePersonaCard(docs.personaRaw).meta || {};
    const nextPersona = hasPersona
      ? compilePersonaCardMarkdown({
          name: String(pData.name || bodyInstance.meta.name).trim(),
          description: String(pData.tagline || bodyInstance.meta.tagline || `${bodyInstance.meta.name} 的写实日常人格`).trim(),
          sections: pSections,
          meta: { ...existingPersonaMeta, name: 'persona', identity_version: 2 },
        })
      : '';

    const hData = p?.human && typeof p.human === 'object' ? p.human : {};
    const hSections = hData.sections && typeof hData.sections === 'object' ? hData.sections : {};
    const hasHuman = Object.values(hSections).some((v) => typeof v === 'string' && v.trim());
    const existingHumanMeta = parseFrontmatter(humanRaw).meta || {};
    const nextHuman = hasHuman
      ? compileHumanMarkdown({
          description: String(hData.description || existingHumanMeta.description || '关于用户的基本背景、偏好与约定').trim(),
          sections: hSections,
          meta: { ...existingHumanMeta, name: 'human' },
        })
      : '';

    return { nextPersona, nextHuman };
  };

  const evaluateBundleGuardrails = (nextPersona, nextHuman) => {
    const gPersona = nextPersona
      ? inspectAntiPatchGuardrail(docs.personaRaw, nextPersona, 'persona.md', { diagnosisType: 'model_defense_identity_gap' })
      : null;
    const gHuman = nextHuman
      ? inspectAntiPatchGuardrail(humanRaw, nextHuman, 'human.md')
      : null;
    const lostAnchors = nextHuman ? findLostEpisodeAnchors(humanRaw, nextHuman) : [];
    const warnings = [...(gPersona?.warnings || []), ...(gHuman?.warnings || [])];
    if (lostAnchors.length > 0) {
      warnings.push(`human.md 疑似遗漏 ${lostAnchors.length} 条原有事实锚点链接：${lostAnchors.slice(0, 4).join('、')}`);
    }
    const passed = (!gPersona || gPersona.passed) && (!gHuman || gHuman.passed) && lostAnchors.length === 0;
    const negAdded = (gPersona?.negativeAddedCount || 0) + (gHuman?.negativeAddedCount || 0) + lostAnchors.length;
    return { gPersona, gHuman, lostAnchors, warnings, passed, negAdded };
  };

  let { parsed, route } = await runOnce();
  let { nextPersona, nextHuman } = compileOutputs(parsed);
  if (!nextPersona && !nextHuman && !styleExists) {
    throw new Error('核心记忆格式完善未返回有效重构方案，请重试');
  }
  let guardAll = evaluateBundleGuardrails(nextPersona, nextHuman);
  if (!guardAll.passed) {
    try {
      const directives = [];
      if ((guardAll.gPersona && !guardAll.gPersona.passed) || (guardAll.gHuman && !guardAll.gHuman.passed)) {
        directives.push('请彻底删除 persona.md 与 human.md 中所有“不要/严禁/禁止/切忌/避免对用户/以后别/用户不喜欢”类负向条款，全部改用正面事实或正面心理描写。');
      }
      if (guardAll.lostAnchors.length > 0) {
        directives.push(`human.md 必须完整保留以下原有 Markdown 事实锚点链接：${guardAll.lostAnchors.join('、')}。`);
      }
      const retried = await runOnce(
        `上一版触发了守卫拦截：${guardAll.warnings.join('；')}。${directives.join(' ')}`,
        { allowReuse: false }
      );
      const nextOut = compileOutputs(retried.parsed);
      const nextGuard = evaluateBundleGuardrails(nextOut.nextPersona, nextOut.nextHuman);
      if (nextGuard.passed || nextGuard.negAdded < guardAll.negAdded) {
        parsed = retried.parsed;
        route = retried.route || route;
        nextPersona = nextOut.nextPersona;
        nextHuman = nextOut.nextHuman;
        guardAll = nextGuard;
      }
    } catch { /* retain initial result */ }
  }

  const proposedUpdates = [];
  if (nextPersona && nextPersona.trim() !== docs.personaRaw.trim()) {
    const diff = buildCompactLineDiff(docs.personaRaw, nextPersona);
    proposedUpdates.push({
      path: 'persona.md',
      fileRole: '核心人格',
      action: 'enrich_identity',
      reason: styleExists
        ? '升级为 6 分区写实日常心理引擎，吸收原 style.md 正面表达习惯并清除旧禁令'
        : '升级为 6 分区写实日常心理引擎并提纯对话示例',
      content: nextPersona,
      beforeHash: crypto.createHash('sha256').update(docs.personaRaw).digest('hex'),
      beforeChars: guardAll.gPersona.beforeChars,
      afterChars: guardAll.gPersona.afterChars,
      charDelta: guardAll.gPersona.charDelta,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      guardrail: guardAll.gPersona,
    });
  }

  if (nextHuman && nextHuman.trim() !== humanRaw.trim()) {
    const diff = buildCompactLineDiff(humanRaw, nextHuman);
    proposedUpdates.push({
      path: 'human.md',
      fileRole: '用户核心档案',
      action: 'write',
      reason: '按 4 分区规范整理用户画像、去除重复冗余与混入的禁令补丁',
      content: nextHuman,
      beforeHash: crypto.createHash('sha256').update(humanRaw).digest('hex'),
      beforeChars: guardAll.gHuman.beforeChars,
      afterChars: guardAll.gHuman.afterChars,
      charDelta: guardAll.gHuman.charDelta,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      guardrail: guardAll.gHuman,
    });
  }

  if (styleExists) {
    const removedLines = styleRaw.split('\n').filter((l) => l.trim()).slice(0, 40);
    proposedUpdates.push({
      path: 'style.md',
      fileRole: '旧版风格文件（归档瘦身）',
      action: 'archive',
      reason: String(parsed?.styleDispositionNote || '正面表达习惯已融合进 persona.md，自动归档至 archive/core-history/ 并移出根目录以消除冲突').trim(),
      content: '',
      beforeHash: crypto.createHash('sha256').update(styleRaw).digest('hex'),
      beforeChars: styleRaw.length,
      afterChars: 0,
      charDelta: -styleRaw.length,
      addedLines: [],
      removedLines,
      guardrail: { passed: true, warnings: [] },
    });
  }

  if (proposedUpdates.length === 0) {
    return {
      skipped: true,
      message: '当前三大核心记忆文件格式已经规范清晰，暂无需调整。',
    };
  }

  const totalCharDelta = proposedUpdates.reduce((sum, u) => sum + Number(u.charDelta || 0), 0);
  const highlights = Array.isArray(parsed?.highlights)
    ? parsed.highlights.map((x) => String(x || '').trim()).filter(Boolean)
    : [];

  const report = {
    id: `audit-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    createdAt: new Date().toISOString(),
    trigger: 'core_format_upgrade',
    diagnosisType: 'core_format_upgrade',
    identityGap: highlights.join('；'),
    totalCharDelta,
    status: 'pending_review',
    repairId: null,
    repairs: [],
    auditorIsolation: 'stateless-no-memory',
    bodyId: bodyInstance.meta.id,
    bodyName: bodyInstance.meta.name,
    userNote: '',
    feedbackIds: [],
    resolvedFeedbackCount: 0,
    verifiedWrites: [],
    modelUsed: route ? `${route.provider}/${route.model}` : '',
    summary: String(parsed?.summary || '已完成三大核心记忆文件（persona.md / human.md / style.md）协同格式规范化方案，请逐文件核对 Diff 后采纳。').trim(),
    diagnostic: `已协同核对 ${inspectedSources.length} 项核心资料与对话样本，拟更新 ${proposedUpdates.length} 份核心文件（未直接改动磁盘）。`,
    rootCauses: [],
    changes: proposedUpdates.map((u) => ({
      type: u.action === 'archive' ? 'archive' : 'enrich_identity',
      file: u.path,
      explanation: u.reason,
    })),
    guardrail: {
      passed: guardAll.passed,
      warnings: guardAll.warnings,
    },
    inspectedFiles: [...new Set(inspectedSources)],
    inspectedExtraFiles: [],
    proposedUpdates,
    writtenFiles: [],
    archivedSnapshots: [],
  };

  if (reportsFile) {
    const history = readJsonFile(reportsFile, []);
    history.unshift(report);
    writeJsonFile(reportsFile, history.slice(0, 40));
  }
  return { skipped: false, report };
}
