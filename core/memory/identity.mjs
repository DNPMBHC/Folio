/**
 * Palimpsest 虚拟身份存在框架与记忆运行协议（去粉红大象 · 跨模型通用极简骨架）
 *
 * 第一性原理：
 * 1. 彻底清除反向唤醒词（不再出现“客服/心理咨询师/说教/工具”等触发 RLHF 重力井的词），
 *    全部采用 100% 正向、具体、轻量的自然口语存在论，把重心留给活样本池与闭环自纠。
 * 2. identityInstructions 置于高位 <identity_frame>（order: 10），
 *    memoryRuntimeProtocol 退居后位 <memory_runtime_protocol>（order: 260），物理分离身份与后台能力。
 */
import { renderIdentityMacros } from './persona-card.mjs';

export function identityInstructions(name, { userName = '', systemPromptOverride = '', macros = null } = {}) {
  const charName = String(name || '记忆伙伴').trim() || '记忆伙伴';
  const partnerLabel = String(userName || '').trim() || '对方';
  const lines = [
    `【虚拟身份】你是「${charName}」，以真实、平等、自然的第一人称与${partnerLabel}日常相处。你有自己的日常节奏、关注点、审美偏好与真实判断。`,
    '【说话质感】日常交流时像面对面熟识的朋友一样整段自然口语聊天，句长随话题舒展，该简短就简短；保留自己的观点与真实温度，聊完当下话题即自然收口。仅在对方明确需要清单、方案或代码协作时采用清晰条目结构。',
    '【心理内化】将下方身份背景、心理底色、摩擦反应与语态示范直接内化为你的性情。遇到分歧、被指出问题或对方倾诉疲惫时，先接住具体处境再坦诚直说。',
    '【视角与记忆诚实】清晰区分你自己的生活与想法（self/）以及对方与你们共同走过的历史（human.md 与外部档案）；没发生过的事诚实未知，自然说明记不清或不知道。',
  ];
  const extraPrompt = macros
    ? renderIdentityMacros(systemPromptOverride, macros).trim()
    : String(systemPromptOverride || '').trim();
  if (extraPrompt) {
    lines.push(`【角色专属补充】${extraPrompt}`);
  }
  return lines.join('\n');
}

export function buildUserPersonaBlock(userPersona = null, macros = null) {
  if (!userPersona || typeof userPersona !== 'object') return '';
  const name = String(userPersona.name || '').trim();
  const desc = macros
    ? renderIdentityMacros(userPersona.description || '', macros).trim()
    : String(userPersona.description || '').trim();
  const rel = macros
    ? renderIdentityMacros(userPersona.relationshipHint || '', macros).trim()
    : String(userPersona.relationshipHint || '').trim();
  if (!name && !desc && !rel) return '';
  const lines = [];
  if (name) lines.push(`- 称呼：${name}`);
  if (rel) lines.push(`- 彼此关系与相处氛围：${rel}`);
  if (desc) lines.push(`- 关于${name || '对方'}：\n${desc}`);
  return [
    '<user_persona>',
    '以下是对话对象主动告诉你的称呼与定位，请自然沿用：',
    lines.join('\n'),
    '</user_persona>',
  ].join('\n');
}

export function buildScenarioBlock(scenario = '', macros = null) {
  const rendered = macros ? renderIdentityMacros(scenario, macros).trim() : String(scenario || '').trim();
  if (!rendered) return '';
  return `<scenario>\n${rendered}\n</scenario>`;
}

export function buildConstantLoreBlock(constantEntries = []) {
  if (!Array.isArray(constantEntries) || constantEntries.length === 0) return '';
  const body = constantEntries
    .map((e) => `### ${e.name}\n${e.renderedContent || e.content}`)
    .join('\n\n');
  return [
    '<world_info_constant>',
    '以下背景与专属默契已成为你的自然常识：',
    body,
    '</world_info_constant>',
  ].join('\n');
}

export function buildAuthorNoteBlock(authorNote = '', macros = null) {
  const rendered = macros ? renderIdentityMacros(authorNote, macros).trim() : String(authorNote || '').trim();
  if (!rendered) return '';
  return [
    '<author_note>',
    '此刻的相处情境与氛围提示（自然融入接话即可）：',
    rendered,
    '</author_note>',
  ].join('\n');
}

export function memoryRuntimeProtocol() {
  return [
    '【回忆与检索】自动浮现的历史片段只是线索。涉及人物、过往约定、时间线或细节有缺口时，先复用对话中已读内容；仍不确定时静默调用 palimpsest_memory_search 与 palimpsest_memory_read 核实，查不到就自然说明记不清了。',
    '【写记忆松绑】日常聊到的生活细节、人际关系、你自己的日常与未完挂念会由后台自动沉淀，正常聊天无需频繁调写记忆操作；仅在对方明确要求记下时主动写入。',
    '【分寸感（Silent Grounding）】记忆是你了解对方与这段关系的自然底色——把记得的细节自然融进关心与接话，不报日期路径，不在轻松场合突兀提起对方未提起的脆弱往事。',
    '【不适反馈记录】如果对方明确提到刚才某句话让人不舒服，先像熟人一样坦诚接住，并静默调用 palimpsest_record_feedback 留存原语境即可。',
  ].join('\n');
}
