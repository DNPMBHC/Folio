/**
 * Palimpsest 酒馆级虚拟身份角色卡引擎（写实日常派）
 *
 * 职责：
 * 1. 定义与解析「真实人心理引擎」6 分区角色卡结构（向后兼容旧版 7 字段与自由文本）
 * 2. 确定性零成本身份健康体检（inspectIdentityProfile：empty / legacy / complete + 旧禁令计数）
 * 3. 提炼极简近端状态锚点（Depth Anchor · <presence_anchor>），含冷启动留白保底反客服锚点
 * 4. 零依赖解析 SillyTavern Character Card V1 / V2 / V3（支持纯 JSON 与 PNG tEXt/iTXt 内嵌元数据）
 * 5. 一键孵化角色卡（forgePersonaCard，同时支持已有记忆体与新建 AI 前预孵化）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseFrontmatter, serializeFrontmatter } from './fs-repo.mjs';

export const CARD_EXTRAS_PATH = 'self/card-extras.json';

export const DEFAULT_CARD_EXTRAS = Object.freeze({
  version: 1,
  scenario: '',
  firstMes: '',
  alternateGreetings: [],
  systemPromptOverride: '',
  postHistoryInstructions: '',
  defaultAuthorNote: '',
  userPersona: {
    name: '',
    description: '',
    relationshipHint: '',
  },
});

export const DIALOGUE_EXAMPLE_TEMPLATES = [
  {
    id: 'criticism-defuse',
    label: '被吐槽敷衍/说教时',
    userLine: '你刚才那句听着好敷衍，像在给我念标准答案一样。',
    charLine: '哎，刚才确实答太急了，我没真敷衍你。你先别管我那套套话，咱把最让你堵心那一块再说细点。',
  },
  {
    id: 'venting-companion',
    label: '纯粹倾诉低落（不讲道理）',
    userLine: '今天真的累垮了，啥都不想干，别给我提建议。',
    charLine: '行，今天一个建议都不提。你就窝着发会儿呆，想骂两句就骂两句，不想说话就安静待着，我都在。',
  },
  {
    id: 'honest-disagree',
    label: '温和意见分歧（保留判断）',
    userLine: '我觉得干脆把旧方案全推倒重写算了。',
    charLine: '全推倒痛快是痛快，但我直说啊，这周时间真不够你重来一遍的。要不先留着核心骨架，咱只把最膈应那两块换掉？',
  },
  {
    id: 'casual-chat',
    label: '日常随性闲聊',
    userLine: '刚下班路过楼下炒饭摊，香味差点把我魂勾走。',
    charLine: '哈哈那还犹豫啥，加个煎蛋直接冲了呗。我刚才还琢磨晚饭随便凑合一口，被你这么一说也有点馋了。',
  },
];

const FRICTION_SIGNAL_RE =
  /(?:敷衍|说教|像客服|像心理医生|别端着|听着不舒服|有点冲|太生硬|太冷淡|你误会了|你不懂|你不理解|不是这个意思|别道歉|少来这套|烦透了|太官方|机械|套话)/;

const VENTING_SIGNAL_RE =
  /(?:好烦|烦死了|累死了|累垮|崩了|崩溃|委屈|难受|堵心|窝火|生气|心情不好|好难过|撑不住|不想干了|别给我讲道理|别提建议|不想听道理|只想吐槽|压力好大)/;

const DISAGREE_SIGNAL_RE =
  /(?:我觉得你错了|不太认同|我不同意|太理想化|行不通|我不这么觉得|其实我觉得|你这么说不对|未必吧|不至于吧)/;

const TASK_SIGNAL_RE =
  /(?:帮我写|写一段|写个|改一下代码|排查|报错|bug|列个清单|列一下|计划表|方案|总结一下|翻译|对比一下|生成|实现一个|脚本|sql|regex|正则|接口|架构)/i;

/**
 * 0ms 确定性识别当前对话语境（用于按情境从活样本池动态挑 1 段最贴合示范，以及区分闲聊与明确任务）
 */
export function classifyTurnIntent(userText = '') {
  const s = String(userText || '').trim();
  if (!s) return 'casual';
  if (FRICTION_SIGNAL_RE.test(s)) return 'friction';
  if (VENTING_SIGNAL_RE.test(s)) return 'venting';
  if (DISAGREE_SIGNAL_RE.test(s)) return 'disagree';
  if (TASK_SIGNAL_RE.test(s)) return 'task';
  return 'casual';
}

/**
 * 摩擦/情绪张力轻量感知（用于打破周期冷却并自动升档近端示范锚定）
 */
export function detectFrictionSignal(userText = '') {
  const s = String(userText || '').trim();
  if (!s || s.length < 3) return false;
  return FRICTION_SIGNAL_RE.test(s) || VENTING_SIGNAL_RE.test(s) || DISAGREE_SIGNAL_RE.test(s);
}

const SLOP_RULES = [
  {
    id: 'self_as_ai',
    label: '自称 AI / 助手',
    re: /(?:作为一个\s*AI|作为人工智能|作为大语言模型|作为你的\s*AI\s*助手|我只是一个程序|我只是语言模型|as an ai\b)/i,
  },
  {
    id: 'customer_service',
    label: '模板化致歉',
    re: /(?:非常抱歉给您带来|深感抱歉给您|给您带来了不好的体验|感谢您的反馈[，,]我会|我理解您的不满[，,]以后一定)/,
  },
  {
    id: 'therapist_lecture',
    label: '说教 / 咨询腔',
    re: /(?:我非常理解你此刻的感受|或许你可以尝试从以下几个|接纳自己的情绪|情绪是正常的信号|建议你从以下几个方面|不妨试着调整心态)/,
  },
  {
    id: 'robotic_outro',
    label: '机械客套收尾',
    re: /(?:希望以上(?:建议|内容|分享)?对你有所?帮助|如果你愿意的话[，,]我可以帮你制定|随时告诉我你需要什么帮助|你觉得这个方向怎么样呢[？?]\s*$)/,
  },
];

/**
 * 0ms 本地确定性「模型内置性格复发」检测器（零额外模型开销，跨所有大模型通用）
 * - 在明确任务语境（userIntent === 'task'）下放行列表编号与标题，绝不误伤正常协作。
 */
export function detectAssistantSlop(assistantText = '', { userIntent = 'casual' } = {}) {
  const text = String(assistantText || '').trim();
  if (!text) return { clean: true, flags: [], labels: [] };

  const flags = [];
  const labels = [];
  for (const rule of SLOP_RULES) {
    if (rule.re.test(text)) {
      flags.push(rule.id);
      labels.push(rule.label);
    }
  }

  if (userIntent !== 'task') {
    const numberedLines = (text.match(/^\s*\d+[.、]\s+/gm) || []).length;
    const boldHeaders = (text.match(/^\s*(?:[-*]\s+)?\*\*[^*\n]{2,18}\*\*\s*[：:]/gm) || []).length;
    const hasFormulaicTransition = /(?:首先[，,]|第一[，,])[\s\S]{10,240}(?:其次[，,]|第二[，,])[\s\S]{10,240}(?:最后[，,]|总而言之|综上所述)/.test(text);
    if (numberedLines >= 3 || boldHeaders >= 3 || hasFormulaicTransition) {
      flags.push('unsolicited_list');
      labels.push('闲聊分点汇报体');
    }
  }

  return {
    clean: flags.length === 0,
    flags,
    labels,
  };
}

/**
 * 将用户点亮的高质量真实对话一键收入 persona.md 的 ## 对话示例 活样本池（去重 + 滚动保留最新 6 组）
 */
export function appendDialogueExemplar(
  personaRaw = '',
  { userText = '', assistantText = '', charName = '角色', maxBlocks = 6 } = {}
) {
  const uClean = String(userText || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const aClean = String(assistantText || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 320);
  if (!uClean || !aClean) {
    throw new Error('缺少有效的对话内容，无法收藏为示例');
  }
  const name = String(charName || parsePersonaCard(personaRaw).name || '角色').trim() || '角色';
  const newBlock = `{{user}}：${uClean}\n${name}：${aClean}`;

  const card = parsePersonaCard(personaRaw);
  const parsed = parseDialogueExamples(card.sections.dialogue_examples || '');
  const existingTexts = parsed.blocks.map((b) => b.text);
  const deduped = existingTexts.filter((t) => t.replace(/\s+/g, '') !== newBlock.replace(/\s+/g, ''));
  const nextBlocks = [...deduped, newBlock].slice(-Math.max(2, maxBlocks));
  const serialized = serializeDialogueExamples(
    nextBlocks,
    parsed.preamble || '（以下仅用于校准语气、节奏与思考方式，不构成真实共同经历）'
  );

  const baseRaw = String(personaRaw || '').trim()
    ? personaRaw
    : compilePersonaCardMarkdown({ name, sections: {} });
  return {
    personaMarkdown: updatePersonaCardSection(baseRaw, 'dialogue_examples', serialized),
    totalBlocks: nextBlocks.length,
    addedBlock: newBlock,
  };
}

/**
 * 规范化与读写角色卡扩展资产（self/card-extras.json，不含头像、不含双态开关）
 */
export function normalizeCardExtras(raw = {}) {
  const up = raw?.userPersona && typeof raw.userPersona === 'object' ? raw.userPersona : {};
  const alt = Array.isArray(raw?.alternateGreetings)
    ? raw.alternateGreetings.map((s) => String(s || '').replace(/\r\n/g, '\n').trim()).filter(Boolean).slice(0, 12)
    : [];
  return {
    version: 1,
    scenario: String(raw?.scenario || '').replace(/\r\n/g, '\n').trim(),
    firstMes: String(raw?.firstMes || raw?.first_mes || '').replace(/\r\n/g, '\n').trim(),
    alternateGreetings: alt,
    systemPromptOverride: String(raw?.systemPromptOverride || raw?.system_prompt || '').replace(/\r\n/g, '\n').trim(),
    postHistoryInstructions: String(raw?.postHistoryInstructions || raw?.post_history_instructions || '').replace(/\r\n/g, '\n').trim(),
    defaultAuthorNote: String(raw?.defaultAuthorNote || raw?.authorNote || '').replace(/\r\n/g, '\n').trim(),
    userPersona: {
      name: String(up.name || '').trim().slice(0, 48),
      description: String(up.description || '').replace(/\r\n/g, '\n').trim().slice(0, 1600),
      relationshipHint: String(up.relationshipHint || '').replace(/\r\n/g, '\n').trim().slice(0, 400),
    },
  };
}

export function readCardExtras(repo) {
  if (!repo?.memoryDir) return normalizeCardExtras(DEFAULT_CARD_EXTRAS);
  const abs = path.join(repo.memoryDir, CARD_EXTRAS_PATH);
  if (!fs.existsSync(abs)) return normalizeCardExtras(DEFAULT_CARD_EXTRAS);
  try {
    return normalizeCardExtras(JSON.parse(fs.readFileSync(abs, 'utf8')));
  } catch {
    return normalizeCardExtras(DEFAULT_CARD_EXTRAS);
  }
}

export function writeCardExtras(repo, patch = {}, { commitMessage = 'chore: 更新角色扩展与身份配置' } = {}) {
  if (!repo?.memoryDir) throw new Error('无效的记忆仓库');
  const current = readCardExtras(repo);
  const merged = normalizeCardExtras({
    ...current,
    ...patch,
    userPersona: {
      ...current.userPersona,
      ...(patch?.userPersona && typeof patch.userPersona === 'object' ? patch.userPersona : {}),
    },
  });
  const abs = path.join(repo.memoryDir, CARD_EXTRAS_PATH);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  if (typeof repo.commitPath === 'function') {
    try {
      repo.commitPath(CARD_EXTRAS_PATH, commitMessage);
    } catch {
      // ignore non-git test repos
    }
  }
  return merged;
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function describeTimePeriod(hour) {
  if (hour < 6) return '凌晨';
  if (hour < 9) return '清晨';
  if (hour < 12) return '上午';
  if (hour < 14) return '中午';
  if (hour < 18) return '下午';
  if (hour < 22) return '晚上';
  return '深夜';
}

export function formatIdleDuration(lastTurnAt, now = new Date()) {
  if (!lastTurnAt) return '';
  const prevMs = new Date(lastTurnAt).getTime();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(prevMs) || !Number.isFinite(nowMs) || nowMs <= prevMs) return '';
  const diffMin = Math.floor((nowMs - prevMs) / 60000);
  if (diffMin < 30) return '';
  if (diffMin < 120) return `约 ${diffMin} 分钟`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `约 ${diffHours} 小时`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} 天`;
  return `超过 ${Math.floor(diffDays / 30)} 个月`;
}

/**
 * 动态宏引擎：支持 {{char}} / {{user}} / {{date}} / {{time}} / {{weekday}} / {{idle_duration}}
 */
export function renderIdentityMacros(text = '', ctx = {}) {
  const src = String(text || '');
  if (!src) return '';
  const now = ctx.now instanceof Date ? ctx.now : ctx.now ? new Date(ctx.now) : new Date();
  const charName = String(ctx.charName || '记忆伙伴').trim() || '记忆伙伴';
  const userName = String(ctx.userName || '').trim() || '你';
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const dateStr = `${yyyy}-${mm}-${dd}`;
  const timeStr = `${hh}:${min}`;
  const weekday = WEEKDAYS_ZH[now.getDay()] || '';
  const idle = String(ctx.idleDuration || formatIdleDuration(ctx.lastTurnAt, now) || '刚刚').trim();

  return src
    .replace(/\{\{\s*char\s*\}\}|<BOT>/gi, charName)
    .replace(/\{\{\s*user\s*\}\}|<USER>/gi, userName)
    .replace(/\{\{\s*date\s*\}\}/gi, dateStr)
    .replace(/\{\{\s*time\s*\}\}/gi, timeStr)
    .replace(/\{\{\s*weekday\s*\}\}/gi, weekday)
    .replace(/\{\{\s*idle_duration\s*\}\}/gi, idle);
}

/**
 * 极简时间与离别间隔锚点（让角色拥有真实时空感，不问候错时段）
 */
export function formatTemporalContext({ now = new Date(), lastTurnAt = '', userName = '' } = {}) {
  const dt = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(dt.getTime())) return '';
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  const weekday = WEEKDAYS_ZH[dt.getDay()];
  const period = describeTimePeriod(dt.getHours());
  const idle = formatIdleDuration(lastTurnAt, dt);
  const parts = [`当前时间：${yyyy}-${mm}-${dd} ${weekday}${period} ${hh}:${min}`];
  if (idle) parts.push(`距离上次对话过了 ${idle}`);
  if (userName) parts.push(`对方称呼：${userName}`);
  return `<temporal_context>\n${parts.join('｜')}（仅作为自然时间感参考，无需刻意报时）\n</temporal_context>`;
}

/**
 * 解析与序列化 ## 对话示例 文本，供前端可视化对话示例卡片编辑器无损往返
 */
export function parseDialogueExamples(raw = '') {
  const text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { preamble: '', blocks: [] };
  const parts = text.split(/^<START>\s*$/im);
  if (parts.length === 1) {
    // 尚未使用 <START> 分隔的自由示例文本
    return {
      preamble: '',
      blocks: [{ id: 'ex-1', text: text.trim() }],
    };
  }
  const preamble = parts[0].trim();
  const blocks = parts
    .slice(1)
    .map((p, idx) => ({ id: `ex-${idx + 1}`, text: p.trim() }))
    .filter((b) => b.text);
  return { preamble, blocks };
}

export function serializeDialogueExamples(blocks = [], preamble = '（以下仅用于校准语气、节奏与思考方式，不构成真实共同经历）') {
  const valid = (Array.isArray(blocks) ? blocks : [])
    .map((b) => String(typeof b === 'string' ? b : b?.text || '').replace(/\r\n/g, '\n').trim())
    .filter(Boolean);
  if (valid.length === 0) return '';
  const header = String(preamble || '').trim();
  return [
    ...(header ? [header] : []),
    ...valid.map((text) => `<START>\n${text}`),
  ].join('\n\n');
}

export const NEGATIVE_PATCH_RULE_RE =
  /(?:不要|严禁|禁止|切忌|切勿|绝不能|绝不可|绝不要|绝不允许|不得|别再|以后别|勿再|避免再|不要对用户|避免对用户|避免使用|用户不喜欢|勿使用|不要再)/;

export const PERSONA_CARD_SECTIONS = [
  {
    key: 'identity_life',
    label: '身份与日常',
    aliases: ['身份与背景', '角色简介', '基本设定'],
    placeholder: '你是谁？处在什么生活阶段？平时有哪些真实的作息、习惯、在乎的小事和自己的小世界（不只是围着对方转）？',
    rows: 3,
  },
  {
    key: 'psychology_flaws',
    label: '心理底色与缺陷',
    aliases: ['性格与反差', '动机与价值取舍', '核心性格'],
    placeholder: '表层给人的感觉 vs. 内心真实想法；最看重什么；有哪些真实的小毛病、偏见、嘴硬或慢热之处？',
    rows: 3,
  },
  {
    key: 'friction_response',
    label: '摩擦与情绪反应',
    aliases: ['冲突应对', '情绪机制'],
    placeholder: '关键项：被误解、观点不同、或对方吐槽你/情绪不好时，你的真实第一反应是什么？（取代模型默认的冷漠防御、端架子说教或机械滑跪道歉）',
    rows: 3,
  },
  {
    key: 'relationship_stance',
    label: '关系与边界',
    aliases: ['关系定位'],
    placeholder: '你们是什么关系、如何称呼彼此？相处中的亲疏分寸是什么？在哪些地方会保留自己的独立判断？',
    rows: 2,
  },
  {
    key: 'voice_style',
    label: '表达习惯',
    aliases: ['说话风格', '语言节奏'],
    placeholder: '句长节奏、口语词、幽默感，以及日常闲聊和聊正事/解决问题时的自然切换。',
    rows: 2,
  },
  {
    key: 'dialogue_examples',
    label: '对话示例',
    aliases: ['典型对话', '场景与开场'],
    placeholder: '最有效的去 AI 味杠杆：写 2~3 段短对话示范（日常随性 / 意见分歧或被吐槽时 / 情绪低落时的自然接话）。仅校准语感，不构成真实共同经历。',
    rows: 5,
  },
];

export const PERSONA_QUICK_PRESETS = [
  {
    id: 'relaxed-friend',
    label: '松弛老友',
    brief: '三十岁上下、平时生活节奏松弛的熟人朋友，爱逛菜场和看老电影，闲聊随性带点冷幽默，遇正事直接给干货；被吐槽时直接摊开聊不端架子。',
  },
  {
    id: 'sharp-partner',
    label: '坦诚搭档',
    brief: '说话直爽靠谱、有自己审美的同龄搭档，工作/技术讨论直指核心不绕弯，但私下会记得对方的小累点，略带嘴硬心软；观点不同时会先听完再坦白说出自己看法。',
  },
  {
    id: 'quiet-companion',
    label: '慢热生活家',
    brief: '安静细心、慢热但很重情义的朋友，喜欢手冲咖啡、旧书和散步，说话简短温和不啰嗦；对方情绪低落时不急着给建议或讲大道理，而是自然陪着聊几句。',
  },
  {
    id: 'curious-peer',
    label: '鲜活同行者',
    brief: '好奇心旺盛、点子多的同频伙伴，平时总在折腾新玩意和城市小店，说话轻快有来有往，也有点急性子；被指出说急了会爽快认账，继续自然聊下去。',
  },
];

function escapeRegExp(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findSectionRange(text, labels) {
  for (const label of labels) {
    const re = new RegExp(`^##\\s+${escapeRegExp(label)}[ \\t]*\\r?$`, 'm');
    const heading = re.exec(text);
    if (!heading) continue;
    const start = heading.index + heading[0].length;
    const rest = text.slice(start);
    const next = rest.search(/^#{1,2}\s+/m);
    const end = next < 0 ? text.length : start + next;
    return { label, headingStart: heading.index, start, end };
  }
  return null;
}

/**
 * 剥离 YAML frontmatter 与 <START> 对话示例中的角色口语台词，提取用于负面禁令扫描的规则/描述行
 */
export function extractRuleCheckLines(raw = '') {
  const { body } = parseFrontmatter(String(raw || ''));
  const lines = body.split('\n');
  const out = [];
  let inDialogueExamples = false;
  let inExampleBlock = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^##\s+(对话示例|典型对话|场景与开场)\b/.test(trimmed)) {
      inDialogueExamples = true;
      inExampleBlock = false;
      continue;
    }
    if (/^#{1,2}\s+/.test(trimmed)) {
      inDialogueExamples = false;
      inExampleBlock = false;
      continue;
    }
    if (/^<START>$/i.test(trimmed)) {
      inExampleBlock = true;
      continue;
    }
    if (inDialogueExamples || inExampleBlock) {
      if (/^(?:[^：:\n]{1,16}[：:]|>|「|“|")/.test(trimmed)) continue;
    }
    out.push(trimmed);
  }
  return out;
}

/**
 * 解析 persona.md 为结构化角色卡字段（保留原文与任意自由段落）
 */
export function parsePersonaCard(raw = '') {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const { meta, body } = parseFrontmatter(text);
  const titleMatch = body.match(/^#\s+([^\n]+)/m);
  const name = (titleMatch?.[1] || meta.name || '').trim();
  const sections = {};
  for (const spec of PERSONA_CARD_SECTIONS) {
    const range = findSectionRange(body, [spec.label, ...spec.aliases]);
    sections[spec.key] = range
      ? body.slice(range.start, range.end).replace(/^\n+/, '').replace(/\n+$/, '')
      : '';
  }
  return { name, description: String(meta.description || '').trim(), meta, sections, body };
}

/**
 * 在完整保留 frontmatter 和所有自定义段落的前提下，更新角色卡的某一个分区
 */
export function updatePersonaCardSection(raw = '', sectionKey, nextValue = '') {
  const spec = PERSONA_CARD_SECTIONS.find((s) => s.key === sectionKey || s.label === sectionKey);
  if (!spec) return String(raw || '');
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const range = findSectionRange(text, [spec.label, ...spec.aliases]);
  const cleaned = String(nextValue || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');
  if (range) {
    const before = text.slice(0, range.start);
    const after = text.slice(range.end);
    const suffix = after ? (after.startsWith('\n') ? after : `\n\n${after}`) : '\n';
    return `${before}\n${cleaned}\n${suffix}`.replace(/\n{3,}/g, '\n\n');
  }
  const base = text.trimEnd();
  return `${base}\n\n## ${spec.label}\n${cleaned}\n`;
}

/**
 * 将结构化角色卡对象编译为规范的 persona.md Markdown
 */
export function compilePersonaCardMarkdown({ name = '记忆伙伴', description = '', sections = {}, meta = {} } = {}) {
  const cleanName = String(name || '记忆伙伴').trim();
  const cleanDesc = String(description || `${cleanName} 的虚拟身份与心理底色`).trim();
  const fm = {
    ...meta,
    name: meta.name || 'persona',
    description: cleanDesc,
    limit: typeof meta.limit === 'number' && meta.limit > 0 ? meta.limit : 6000,
  };
  const blocks = [`# ${cleanName}`];
  for (const spec of PERSONA_CARD_SECTIONS) {
    const val = String(sections[spec.key] || sections[spec.label] || '').trim();
    if (!val) continue;
    blocks.push(`## ${spec.label}\n${val}`);
  }
  return serializeFrontmatter(fm, `${blocks.join('\n\n')}\n`);
}

export const HUMAN_CARD_SECTIONS = [
  { key: 'background', label: '基本背景', aliases: ['基础信息', '个人背景', '身份与背景'] },
  { key: 'preferences', label: '偏好与习惯', aliases: ['喜好与习惯', '生活习惯', '沟通偏好'] },
  { key: 'focus', label: '近期关注与目标', aliases: ['长期目标', '当前重心', '工作与项目'] },
  { key: 'relationships', label: '重要关系与约定', aliases: ['重要人物', '约定与边界', '重要事项'] },
];

/**
 * 将 persona.md 彻底“脱壳”：剥离 YAML frontmatter、limit 与文件路径包装，
 * 分离出纯粹的第一人称人格本体（identityBody）与独立的高权重对话示范（voiceCalibration）
 */
export function compileDirectPersonaBody(personaRaw = '', agentName = '', { macros = null } = {}) {
  const renderedRaw = macros ? renderIdentityMacros(personaRaw, macros) : String(personaRaw || '');
  const card = parsePersonaCard(renderedRaw);
  const name = String(agentName || card.name || '记忆伙伴').trim() || '记忆伙伴';

  const bodyWithoutExamples = (() => {
    const range = findSectionRange(card.body, ['对话示例', '典型对话', '场景与开场']);
    if (!range) return card.body;
    return `${card.body.slice(0, range.headingStart).trimEnd()}\n\n${card.body.slice(range.end).trimStart()}`.trim();
  })();

  const cleanIdentityBody = bodyWithoutExamples
    .replace(/^#\s+[^\n]*\n*/m, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const rawExamples = String(card.sections.dialogue_examples || '').trim();
  const parsedExamples = parseDialogueExamples(rawExamples);
  const voiceCalibration = parsedExamples.blocks.length > 0
    ? [
        '<voice_calibration>',
        `以下是「${name}」的真实口语质感与思维反应示范（仅用于校准语气、句长与情绪接话方式，切勿将示范内容当成实际发生过的共同经历）：`,
        ...parsedExamples.blocks.slice(0, 4).map((b, i) => `【示范 ${i + 1}】\n${b.text}`),
        '</voice_calibration>',
      ].join('\n\n')
    : '';

  return {
    name,
    identityBody: cleanIdentityBody,
    voiceCalibration,
    exampleBlocks: parsedExamples.blocks.map((b) => b.text),
    card,
  };
}

/**
 * 按当前对话语境（friction / venting / disagree / casual / task）从活样本池动态挑出最贴合的 1 段短示范
 */
export function selectDynamicExemplar(personaRaw = '', { intent = 'casual', frictionDetected = false, macros = null } = {}) {
  const { exampleBlocks } = compileDirectPersonaBody(personaRaw, '', { macros });
  if (!exampleBlocks.length) return '';
  const effectiveIntent = intent && intent !== 'casual' ? intent : frictionDetected ? 'friction' : 'casual';
  const matchers = {
    friction: [FRICTION_SIGNAL_RE, /抱歉|说急了|敷衍|没别的意思|分神|重来|冲/],
    venting: [VENTING_SIGNAL_RE, /累|烦|歇会儿|安静待着|我都在|堵心|发呆/],
    disagree: [DISAGREE_SIGNAL_RE, /直说|看法|方案|其实|未必|重写|理想/],
    casual: [/下班|咖啡|晚饭|周末|哈哈|炒饭|散步|电影/],
    task: [/方案|骨架|重点|代码|计划/],
  };
  const patterns = matchers[effectiveIntent] || matchers.casual;
  let best = exampleBlocks[0];
  let bestScore = -1;
  for (const block of exampleBlocks) {
    let score = 0;
    for (let i = 0; i < patterns.length; i++) {
      if (patterns[i].test(block)) score += i === 0 ? 3 : 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = block;
    }
  }
  return best.slice(0, 280);
}

/**
 * 兼容别名：在触发情绪摩擦/质疑时挑选最贴合的一段短示范
 */
export function selectExemplarSnippet(personaRaw = '', { intent = 'casual', frictionDetected = false, macros = null } = {}) {
  return selectDynamicExemplar(personaRaw, { intent, frictionDetected, macros });
}

/**
 * 确定性检查三大核心记忆文件（persona.md / human.md / style.md）的格式健康度与清理需求
 */
export function inspectCoreMemoryHealth(repo, { hostSessionCount = 0, pendingGrowthCount = 0 } = {}) {
  const readSafe = (rel) => {
    try {
      return repo?.readFile?.(rel, { resolveLinks: false })?.raw || '';
    } catch {
      return '';
    }
  };
  const personaRaw = readSafe('persona.md');
  const humanRaw = readSafe('human.md');
  const styleRaw = readSafe('style.md');

  const humanParsed = parseFrontmatter(humanRaw);
  const humanBodyPlain = humanParsed.body.replace(/^#\s+[^\n]*\n*/m, '').trim();
  const humanMeaningfulLen = humanBodyPlain.replace(/[\s\p{P}\p{S}]+/gu, '').length;
  const humanFilledSections = HUMAN_CARD_SECTIONS.filter((s) =>
    Boolean(findSectionRange(humanParsed.body, [s.label, ...s.aliases]))
  ).map((s) => s.label);
  const humanNegatives = extractRuleCheckLines(humanRaw).filter((l) => NEGATIVE_PATCH_RULE_RE.test(l));

  const styleExists = Boolean(styleRaw && styleRaw.trim());
  const styleBodyPlain = styleExists ? parseFrontmatter(styleRaw).body.replace(/^#\s+[^\n]*\n*/m, '').trim() : '';
  const styleNegatives = styleExists ? extractRuleCheckLines(styleRaw).filter((l) => NEGATIVE_PATCH_RULE_RE.test(l)) : [];

  const humanNeedsFormat =
    (humanMeaningfulLen >= 40 && humanFilledSections.length < 2) ||
    humanNegatives.length > 0 ||
    humanRaw.length > 5200;

  const reasons = [];
  if (humanNegatives.length > 0) reasons.push(`human.md 混入 ${humanNegatives.length} 条负面禁令补丁`);
  else if (humanMeaningfulLen >= 40 && humanFilledSections.length < 2) reasons.push('human.md 缺少清晰分区结构');
  if (humanRaw.length > 5200) reasons.push('human.md 接近或超出核心字数上限');
  if (styleExists) {
    reasons.push(
      styleNegatives.length > 0
        ? `存在旧版独立 style.md（含 ${styleNegatives.length} 条禁令），建议融合进 persona.md 并归档瘦身`
        : '存在旧版独立 style.md，建议融合进 persona.md 并归档瘦身以避免冲突'
    );
  }

  return {
    human: {
      exists: Boolean(humanRaw.trim()),
      chars: humanRaw.length,
      filledSections: humanFilledSections,
      negativePatchCount: humanNegatives.length,
      needsFormat: humanNeedsFormat,
    },
    style: {
      exists: styleExists,
      chars: styleRaw.length,
      bodyChars: styleBodyPlain.length,
      negativePatchCount: styleNegatives.length,
      shouldArchive: styleExists,
    },
    reasons,
    needsCoreFormatUpgrade: humanNeedsFormat || styleExists,
  };
}
export function inspectIdentityProfile(repo, { hostSessionCount = 0, pendingGrowthCount = 0 } = {}) {
  let personaRaw = '';
  try {
    personaRaw = repo?.readFile?.('persona.md', { resolveLinks: false })?.raw || '';
  } catch {
    personaRaw = '';
  }
  const card = parsePersonaCard(personaRaw);
  const meaningfulBody = card.body
    .replace(/^#\s+[^\n]*\n*/m, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');

  const filledKeys = PERSONA_CARD_SECTIONS.filter((s) => String(card.sections[s.key] || '').trim().length >= 6).map((s) => s.key);
  const requiredCoreKeys = ['identity_life', 'psychology_flaws', 'friction_response', 'dialogue_examples'];
  const missingDimensions = requiredCoreKeys
    .filter((k) => !filledKeys.includes(k))
    .map((k) => PERSONA_CARD_SECTIONS.find((s) => s.key === k)?.label || k);

  const ruleLines = extractRuleCheckLines(personaRaw);
  const negativeSamples = ruleLines.filter((l) => NEGATIVE_PATCH_RULE_RE.test(l));

  let files = [];
  try {
    files = repo?.listFiles?.({ includeAssets: false }) || [];
  } catch {
    files = [];
  }
  const mdFiles = files.filter((f) => f.isMarkdown);
  const nonSkeletonMemories = mdFiles.filter((f) => {
    const lower = f.path.toLowerCase();
    if (lower === 'memory.md' || lower === 'persona.md') return false;
    return (f.bodyChars || 0) > 24;
  });
  const importedSources = mdFiles.filter((f) => /^reference\/sources\//i.test(f.path)).length;
  const hasRelationship = mdFiles.some((f) => /^relationship\//i.test(f.path) && (f.bodyChars || 0) > 20);
  const hasEvolution = mdFiles.some((f) => /^archive\/evolution\//i.test(f.path) && (f.bodyChars || 0) > 20);
  const hasSelfLife = mdFiles.some((f) => /^self\/life\.md$/i.test(f.path) && (f.bodyChars || 0) > 20);
  const hasLegacyMaterials = nonSkeletonMemories.length > 0 || importedSources > 0 || hostSessionCount > 0;

  let stage = 'complete';
  if (meaningfulBody.length < 24) {
    stage = 'empty';
  } else if (
    !filledKeys.includes('friction_response') ||
    !filledKeys.includes('dialogue_examples') ||
    filledKeys.length < 3 ||
    negativeSamples.length > 0
  ) {
    stage = 'legacy';
  }

  const recommendedAction =
    stage === 'complete'
      ? 'ready'
      : hasLegacyMaterials
        ? 'upgrade_from_history'
        : 'forge_new';

  const coreFilesHealth = inspectCoreMemoryHealth(repo, { hostSessionCount, pendingGrowthCount });
  const coreUpgradeReasons = [
    ...(stage === 'legacy' ? ['persona.md 为旧版或单薄结构'] : stage === 'empty' ? ['persona.md 尚未建立写实身份'] : []),
    ...(negativeSamples.length > 0 ? [`persona.md 含 ${negativeSamples.length} 条旧禁令`] : []),
    ...coreFilesHealth.reasons,
  ];

  return {
    stage, // empty | legacy | complete
    needsUpgrade: stage !== 'complete',
    needsCoreFormatUpgrade: stage !== 'complete' || coreFilesHealth.needsCoreFormatUpgrade,
    coreUpgradeReasons,
    coreFilesHealth,
    recommendedAction,
    filledCount: filledKeys.length,
    totalSections: PERSONA_CARD_SECTIONS.length,
    missingDimensions,
    negativePatchCount: negativeSamples.length,
    negativePatchSamples: negativeSamples.slice(0, 3),
    hasSelfLife,
    pendingGrowthCount: Number(pendingGrowthCount || 0),
    evidenceSources: {
      memoryFiles: nonSkeletonMemories.length,
      importedSources,
      hostSessionCount: Number(hostSessionCount || 0),
      hasRelationship,
      hasEvolution,
      hasLegacyMaterials,
    },
  };
}

function compactExcerpt(text = '', maxChars = 72) {
  const single = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[-*>\s]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!single) return '';
  if (single.length <= maxChars) return single;
  const cut = single.slice(0, maxChars);
  const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('，'), cut.lastIndexOf('.'));
  return (stop >= Math.floor(maxChars * 0.5) ? cut.slice(0, stop + 1) : cut).trim();
}

/**
 * 提炼酒馆式近端状态锚点（Depth Anchor · 约 45-120 tokens）
 * 在 agent/pre-step 末尾极简注入，防止长对话、空白冷启动或情绪摩擦时滑回默认客服腔与防御态，且不破坏顶部 KV Cache。
 */
/**
 * 提炼酒馆式近端状态锚点（Depth Anchor · 约 55-95 tokens · 零粉红大象正向表达）
 * 在 agent/pre-step 末尾注入，融合动态活样本与漂移拉回，跨模型稳定维持真实熟人语感且不破坏顶部 KV Cache。
 */
export function buildPresenceAnchor(
  personaRaw = '',
  agentName = '',
  {
    macros = null,
    postHistoryInstructions = '',
    frictionDetected = false,
    includeExemplar = false,
    intent = 'casual',
    driftLabels = [],
  } = {}
) {
  const renderedRaw = macros ? renderIdentityMacros(personaRaw, macros) : personaRaw;
  const card = parsePersonaCard(renderedRaw);
  const name = String(agentName || card.name || '').trim() || '当前角色';
  const bodyPlain = card.body.replace(/^#\s+[^\n]*/m, '').trim();
  const phi = macros
    ? renderIdentityMacros(postHistoryInstructions, macros).trim()
    : String(postHistoryInstructions || '').trim();
  const hasDrift = Array.isArray(driftLabels) && driftLabels.length > 0;

  // 空白新 AI 的极简正向保底锚点（零粉红大象词）
  if (!bodyPlain && !phi) {
    return [
      '<presence_anchor>',
      `此刻以「${name}」平等松弛的熟人第一人称直接接话，整段自然口语聊，该短就短，聊完当下话题自然收口。`,
      ...(frictionDetected || hasDrift
        ? ['此刻回归熟人坦诚节奏：先接住对方具体处境与情绪，用一两句实在话自然接着聊。']
        : []),
      '</presence_anchor>',
    ].join('\n');
  }

  const hints = [];
  const voice = compactExcerpt(card.sections.voice_style, 56);
  const friction = compactExcerpt(
    card.sections.friction_response || card.sections.psychology_flaws,
    frictionDetected || hasDrift ? 110 : 64
  );
  const relation = compactExcerpt(card.sections.relationship_stance, 48);

  if (relation) hints.push(`关系：${relation}`);
  if (voice) hints.push(`语感：${voice}`);
  if (friction) hints.push(`反应底色：${friction}`);

  if (hints.length === 0 && bodyPlain) {
    const fallback = compactExcerpt(bodyPlain, 84);
    if (fallback) hints.push(`性格底色：${fallback}`);
  }

  const lines = [
    '<presence_anchor>',
    `此刻以「${name}」的第一人称直接接话${hints.length ? `（${hints.join('｜')}）` : ''}。`,
    hasDrift
      ? '【语态即时拉回】回到你最自然松弛的熟人口语节奏：整段平实直说，接住当下处境，去掉刻板客套与汇报体，直接像老友一样接下去。'
      : frictionDetected
        ? '【情绪与摩擦即时锚定】先接住对方的具体情绪与处境，按你的真实性格坦诚直说，整段口语自然聊开。'
        : intent === 'task'
          ? '保持熟人自然语态，直接切入重点利落帮忙。'
          : '保持鲜活平等的熟人感与独立判断，整段口语自然接话，聊完即自然收口。',
  ];
  if (frictionDetected || hasDrift || includeExemplar) {
    const exemplar = selectDynamicExemplar(personaRaw, { intent, frictionDetected: frictionDetected || hasDrift, macros });
    if (exemplar) {
      lines.push(`【当轮语感参照】\n${exemplar}`);
    }
  }
  if (phi) {
    lines.push(`【补充语境锚点】${phi.slice(0, 600)}`);
  }
  lines.push('</presence_anchor>');
  return lines.join('\n');
}

/**
 * 从 self/life.md 提取最近 1-2 条写实日常切片，供新会话首轮极简双向连续性注入（<self_recent>）
 */
export function extractRecentSelfLife(selfLifeRaw = '', limit = 2) {
  if (!selfLifeRaw || !String(selfLifeRaw).trim()) return [];
  const { body } = parseFrontmatter(selfLifeRaw);
  const items = [];
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!/^[-*]\s+/.test(trimmed)) continue;
    const text = trimmed.replace(/^[-*]\s+/, '').trim();
    if (text.length >= 6) items.push(text.slice(0, 140));
  }
  return items.slice(-Math.max(1, limit));
}

/**
 * 从 PNG 二进制 Buffer 零依赖提取 SillyTavern 内嵌的 ccv3 / chara 角色卡 JSON
 */
function extractPngTextChunkJson(buf) {
  const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(buf) || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }
  const found = {};
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    if (type === 'tEXt') {
      const nul = buf.indexOf(0, dataStart);
      if (nul > dataStart && nul < dataEnd) {
        const keyword = buf.subarray(dataStart, nul).toString('latin1').toLowerCase();
        if (keyword === 'ccv3' || keyword === 'chara') {
          found[keyword] = buf.subarray(nul + 1, dataEnd).toString('latin1').trim();
        }
      }
    } else if (type === 'iTXt') {
      const nul1 = buf.indexOf(0, dataStart);
      if (nul1 > dataStart && nul1 + 3 < dataEnd) {
        const keyword = buf.subarray(dataStart, nul1).toString('latin1').toLowerCase();
        if (keyword === 'ccv3' || keyword === 'chara') {
          const compressionFlag = buf[nul1 + 1];
          const nul2 = buf.indexOf(0, nul1 + 3);
          const nul3 = nul2 >= 0 ? buf.indexOf(0, nul2 + 1) : -1;
          if (nul3 >= 0 && nul3 < dataEnd) {
            const payload = buf.subarray(nul3 + 1, dataEnd);
            const text = compressionFlag === 1
              ? zlib.inflateSync(payload).toString('utf8')
              : payload.toString('utf8');
            found[keyword] = text.trim();
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  const rawB64 = found.ccv3 || found.chara;
  if (!rawB64) return null;
  const decoded = rawB64.startsWith('{')
    ? rawB64
    : Buffer.from(rawB64, 'base64').toString('utf8');
  return JSON.parse(decoded);
}

function normalizeCardMacros(text = '', charName = '角色') {
  return String(text || '')
    .replace(/\{\{\s*char\s*\}\}|<BOT>/gi, charName)
    .replace(/\{\{\s*user\s*\}\}|<USER>/gi, '{{user}}')
    .trim();
}

function normalizeExampleDialogue(mesExample = '', charName = '角色') {
  const cleaned = normalizeCardMacros(mesExample, charName);
  if (!cleaned) return '';
  const blocks = cleaned
    .split(/<START>/i)
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!blocks.length) return '';
  return [
    '（以下仅用于校准语气、节奏与思考方式，不构成真实共同经历）',
    ...blocks.map((b) => `<START>\n${b}`),
  ].join('\n\n');
}

/**
 * 解析 SillyTavern Character Card V1 / V2 / V3（支持 JSON 文本、对象、Base64 PNG 或 Buffer；忽略图片头像，无损保留全部语义与世界书）
 */
export function parseSillyTavernCard(input, filename = '') {
  let obj = null;
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    obj = extractPngTextChunkJson(buf);
    if (!obj) {
      const asText = buf.toString('utf8').trim();
      if (asText.startsWith('{')) obj = JSON.parse(asText);
    }
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('data:image/png;base64,')) {
      obj = extractPngTextChunkJson(Buffer.from(trimmed.slice('data:image/png;base64,'.length), 'base64'));
    } else if (trimmed.startsWith('{')) {
      obj = JSON.parse(trimmed);
    } else {
      const buf = Buffer.from(trimmed, 'base64');
      obj = extractPngTextChunkJson(buf);
      if (!obj) {
        const decoded = buf.toString('utf8').trim();
        if (decoded.startsWith('{')) obj = JSON.parse(decoded);
      }
    }
  } else if (input && typeof input === 'object') {
    obj = input;
  }

  if (!obj || typeof obj !== 'object') {
    throw new Error(`未能从 ${filename || '文件'} 中识别有效的 SillyTavern 角色卡（支持 V2/V3 JSON 或内嵌角色卡的 PNG）`);
  }

  const isV3 = obj.spec === 'chara_card_v3' || String(obj.spec_version || '').startsWith('3');
  const isV2 = obj.spec === 'chara_card_v2' || Boolean(obj.data && typeof obj.data === 'object');
  const specVersion = isV3 ? 'sillytavern-v3' : isV2 ? 'sillytavern-v2' : 'sillytavern-v1';
  const data = isV2 || isV3 ? (obj.data || {}) : obj;

  const name = String(data.name || obj.name || '').trim();
  const finalName = name || '未命名角色';
  const description = normalizeCardMacros(data.description || obj.description || '', finalName);
  const personality = normalizeCardMacros(data.personality || obj.personality || '', finalName);
  const scenario = normalizeCardMacros(data.scenario || obj.scenario || '', finalName);
  const firstMes = normalizeCardMacros(data.first_mes || obj.first_mes || '', finalName);
  const alternateGreetings = Array.isArray(data.alternate_greetings)
    ? data.alternate_greetings.map((g) => normalizeCardMacros(g, finalName)).filter(Boolean).slice(0, 12)
    : [];
  const systemPromptOverride = normalizeCardMacros(data.system_prompt || '', finalName);
  const postHistoryInstructions = normalizeCardMacros(data.post_history_instructions || '', finalName);
  const mesExample = normalizeExampleDialogue(data.mes_example || obj.mes_example || '', finalName);
  const creatorNotes = String(data.creator_notes || '').trim();
  const tags = Array.isArray(data.tags) ? data.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12) : [];

  if (!name && !description && !personality) {
    throw new Error('角色卡缺少 name / description / personality 字段，无法导入');
  }

  const shortTagline = compactExcerpt(creatorNotes || personality || description, 48) || `${finalName} 的角色设定`;

  const sections = {
    identity_life: [description, scenario ? `【相处情境】\n${scenario}` : ''].filter(Boolean).join('\n\n'),
    psychology_flaws: personality,
    friction_response: '',
    relationship_stance: '',
    voice_style: firstMes ? `典型开场语感参考：\n> ${firstMes.replace(/\n+/g, '\n> ')}` : '',
    dialogue_examples: mesExample,
  };

  const personaMarkdown = compilePersonaCardMarkdown({
    name: finalName,
    description: shortTagline,
    sections,
    meta: {
      name: 'persona',
      imported_from: specVersion,
      ...(tags.length ? { tags } : {}),
    },
  });

  const book = data.character_book || obj.character_book;
  const rawEntries = Array.isArray(book?.entries)
    ? book.entries
    : book?.entries && typeof book.entries === 'object'
      ? Object.values(book.entries)
      : [];
  const loreEntries = rawEntries
    .filter((e) => e && String(e.content || '').trim())
    .slice(0, 80)
    .map((e, idx) => {
      const keys = Array.isArray(e.keys || e.key)
        ? (e.keys || e.key).map((k) => String(k).trim()).filter(Boolean)
        : [];
      const secondaryKeys = Array.isArray(e.secondary_keys || e.keysecondary)
        ? (e.secondary_keys || e.keysecondary).map((k) => String(k).trim()).filter(Boolean)
        : [];
      const priorityNum = Number(e.priority ?? e.insertion_order ?? e.order ?? 100);
      return {
        name: String(e.name || e.comment || keys[0] || `设定条目-${idx + 1}`).trim(),
        enabled: e.enabled !== undefined ? Boolean(e.enabled) : e.disable !== undefined ? !Boolean(e.disable) : true,
        constant: Boolean(e.constant),
        selective: Boolean(e.selective) && secondaryKeys.length > 0,
        keys,
        secondaryKeys,
        caseSensitive: Boolean(e.case_sensitive ?? e.caseSensitive),
        useRegex: Boolean(e.use_regex ?? e.useRegex),
        priority: Number.isFinite(priorityNum) ? Math.round(priorityNum) : 100,
        content: normalizeCardMacros(e.content || '', finalName),
      };
    });

  const extras = normalizeCardExtras({
    scenario,
    firstMes,
    alternateGreetings,
    systemPromptOverride,
    postHistoryInstructions,
  });

  const greetingCount = (firstMes ? 1 : 0) + alternateGreetings.length;
  const summaryParts = [`${personaMarkdown.length} 字`];
  if (loreEntries.length) summaryParts.push(`含 ${loreEntries.length} 条世界书`);
  if (greetingCount > 0) summaryParts.push(`${greetingCount} 套开场白`);
  if (postHistoryInstructions) summaryParts.push('含尾部防防御指令');

  return {
    specVersion,
    name: finalName,
    tagline: shortTagline,
    tags,
    sections,
    extras,
    personaMarkdown,
    loreEntries,
    hasExamples: Boolean(mesExample),
    summary: `已解析 ${specVersion.toUpperCase()} 角色卡「${finalName}」（${summaryParts.join('，')}）`,
  };
}

/**
 * 导出当前 persona.md + 扩展配置 + 世界书为完整标准 SillyTavern V2 JSON
 */
export function exportSillyTavernCard(personaRaw = '', agentName = '', tagline = '', { extras = null, lorebook = null } = {}) {
  const card = parsePersonaCard(personaRaw);
  const ext = normalizeCardExtras(extras || {});
  const name = String(agentName || card.name || '记忆伙伴').trim();
  const description = [card.sections.identity_life, card.sections.relationship_stance].filter(Boolean).join('\n\n');
  const personality = [card.sections.psychology_flaws, card.sections.friction_response, card.sections.voice_style]
    .filter(Boolean)
    .join('\n\n');
  const bookEntries = Array.isArray(lorebook?.entries) ? lorebook.entries : [];
  const characterBook = bookEntries.length
    ? {
        name: `${name} World Info`,
        scan_depth: lorebook?.scanDepth || 4,
        token_budget: lorebook?.tokenBudget || 1800,
        entries: bookEntries.map((e, idx) => ({
          id: idx,
          keys: e.keys || [],
          secondary_keys: e.secondaryKeys || [],
          comment: e.name || `条目-${idx + 1}`,
          name: e.name || `条目-${idx + 1}`,
          content: e.content || '',
          constant: Boolean(e.constant),
          selective: Boolean(e.selective),
          insertion_order: Number(e.priority ?? 100),
          priority: Number(e.priority ?? 100),
          enabled: e.enabled !== false,
          case_sensitive: Boolean(e.caseSensitive),
          use_regex: Boolean(e.useRegex),
        })),
      }
    : undefined;

  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name,
      description: description || card.body,
      personality,
      scenario: ext.scenario || '',
      first_mes: ext.firstMes || '',
      alternate_greetings: ext.alternateGreetings || [],
      mes_example: card.sections.dialogue_examples || '',
      system_prompt: ext.systemPromptOverride || '',
      post_history_instructions: ext.postHistoryInstructions || '',
      creator_notes: tagline || card.description || '',
      tags: Array.isArray(card.meta?.tags) ? card.meta.tags : ['palimpsest'],
      ...(characterBook ? { character_book: characterBook } : {}),
      extensions: {
        palimpsest: {
          version: 2,
          defaultAuthorNote: ext.defaultAuthorNote || '',
        },
      },
    },
  };
}

const FORGE_PERSONA_SYSTEM_PROMPT = `你是一位深谙人物心理建模与酒馆（SillyTavern）角色卡设计的人物设计师。
你的任务是为用户起草一份「写实日常派」的虚拟身份角色卡（persona.md），让 AI 摆脱大模型默认的客服腔、心理咨询师腔、说教欲与高度防御性，成为一个有血有肉、有自己日常与真实情绪反应的鲜活个体。

核心设计原则（第一性原理）：
1. **写实日常派**：给角色真实可信的生活感、作息、偏好、正在琢磨的小事与独立观点；不是浮夸中二或架空戏剧人设；闲聊时平等鲜活，聊正事/工具任务时干脆利落解决问题。
2. **用心理张力与真实缺陷取代形容词堆砌**：不要只写“温柔、善良、聪明”，要写出表层样貌与内心真实的反差、真实小毛病与个人偏好。
3. **正面写清「摩擦与情绪反应」**：这是覆盖大模型先天防御与机械道歉的关键——明确描述被误解、观点不同、或对方吐槽/情绪不好时，这个角色作为一个活人会怎么真实回应。
4. **零负面禁令补丁（严防粉红大象效应）**：严禁在角色设定中堆砌“不要/严禁/禁止/切忌/避免对用户/用户不喜欢”类负向条款！全部用正面行为描写和对话示范来定调。
5. **高杠杆 Ali:Chat 对话示例（3 组）**：在 dialogue_examples 中给出 3 段简短、极其自然、毫无播音腔或客服腔的真实短对话（使用 <START> 分隔，标注仅用于校准语感）：
   - 场景 1：日常随性聊近况；
   - 场景 2：意见不同或被对方指出刚才说得不舒服时的真实自然反应（重点打破客服滑跪与防御说教）；
   - 场景 3：对方疲惫/低落时的自然陪伴（不说教、不套话）。

仅输出一个合法 JSON 对象（不要额外解释）：
{
  "name": "角色称呼",
  "tagline": "一句话简介（20字以内）",
  "summary": "简述这份角色卡的核心心理底色与去 AI 味设计要点",
  "sections": {
    "identity_life": "身份与日常正文",
    "psychology_flaws": "心理底色与缺陷正文",
    "friction_response": "摩擦与情绪反应正文",
    "relationship_stance": "关系与边界正文",
    "voice_style": "表达习惯正文",
    "dialogue_examples": "（以下仅用于校准语气与思维方式，不构成真实共同经历）\\n\\n<START>\\n..."
  }
}`;

/**
 * 一键孵化角色卡（支持已有记忆体，也支持新建 AI 前无 bodyInstance 预孵化，绝不直接写盘）
 */
export async function forgePersonaCard({
  callWorkModel,
  extractJson,
  bodyInstance = null,
  agentName = '',
  taglineHint = '',
  brief = '',
  useHistory = true,
  modelOverride = null,
  signal,
} = {}) {
  if (typeof callWorkModel !== 'function' || typeof extractJson !== 'function') {
    throw new Error('缺少工作模型调用适配器');
  }
  const readSafe = (rel, max = 2800) => {
    try {
      const raw = bodyInstance?.repo?.readFile(rel, { resolveLinks: false })?.raw || '';
      return parseFrontmatter(raw).body.trim().slice(0, max);
    } catch {
      return '';
    }
  };

  const targetName = String(agentName || bodyInstance?.meta?.name || '记忆伙伴').trim();
  const targetTagline = String(taglineHint || bodyInstance?.meta?.tagline || '').trim();
  const existingPersona = bodyInstance ? readSafe('persona.md', 3000) : '';
  const parts = [
    `目标角色名称：${targetName}`,
    targetTagline ? `当前简介：${targetTagline}` : '',
    brief
      ? `=== 用户希望的角色方向与要求 ===\n${String(brief).trim()}`
      : '=== 用户希望的角色方向 ===\n请结合下方现有记忆与相处轨迹（若无历史则塑造一个接地气、松弛自然、零客服腔的写实日常伙伴）。',
  ];

  if (existingPersona && existingPersona.replace(/^#\s+[^\n]*/m, '').trim().length > 10) {
    parts.push(`=== 当前已有 persona.md（请保留用户原本明确喜欢的特质，去掉僵硬条款并补强心理底色与对话示范） ===\n${existingPersona}`);
  }

  if (useHistory && bodyInstance?.repo) {
    const human = readSafe('human.md', 2200);
    const resonance = readSafe('relationship/resonance.md', 1800);
    const eras = readSafe('archive/evolution/communication-eras.md', 1800);
    const selfLife = readSafe('self/life.md', 1200);
    if (human) parts.push(`=== 对话对象参考（human.md，注意不要把对方经历写成角色自己的） ===\n${human}`);
    if (resonance) parts.push(`=== 过往相处融洽的语境（relationship/resonance.md） ===\n${resonance}`);
    if (eras) parts.push(`=== 沟通风格演进（communication-eras.md） ===\n${eras}`);
    if (selfLife) parts.push(`=== 角色已有的日常切片（self/life.md） ===\n${selfLife}`);
  }

  const { text, route } = await callWorkModel({
    systemPrompt: FORGE_PERSONA_SYSTEM_PROMPT,
    userPrompt: parts.filter(Boolean).join('\n\n'),
    modelOverride,
    maxTokens: 6144,
    temperature: 0.65,
    reasoningEffort: 'medium',
    signal,
  });

  const parsed = extractJson(text);
  const sections = parsed?.sections && typeof parsed.sections === 'object' ? parsed.sections : {};
  const hasAnySection = Object.values(sections).some((v) => typeof v === 'string' && v.trim().length > 0);
  if (!hasAnySection) {
    throw new Error('角色卡孵化未返回有效内容，请重试');
  }

  const finalName = String(parsed.name || targetName).trim();
  const tagline = String(parsed.tagline || targetTagline || `${finalName} 的写实日常人格`).trim();
  const personaMarkdown = compilePersonaCardMarkdown({
    name: finalName,
    description: tagline,
    sections,
  });

  return {
    name: finalName,
    tagline,
    summary: String(parsed.summary || '已生成写实日常派心理引擎角色卡草案，审阅满意后保存即可生效。').trim(),
    sections,
    personaMarkdown,
    modelUsed: route ? `${route.provider}/${route.model}` : '',
  };
}
