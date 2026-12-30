/**
 * Palimpsest 核心库与记忆库「整理 AI 统一系统提示词标准」（Single Source of Truth）
 *
 * 所有无记忆整理 AI（旧版数据修复、记忆瘦身、L4 深度梦境、导入核心归并、三大核心完善）
 * 统一引用本模块的系统提示词规则，确保全链路口径一致、零冲突、零补丁污染。
 */

export const CORE_LIBRARY_RULES = [
  '【核心库整理标准（Core Library）】',
  '1. persona.md（唯一人格与表达事实源，YAML 保留 name: persona、limit: 6000）：',
  '   - 严格采用写实日常 6 分区心理引擎结构：`## 身份与日常`、`## 心理底色与缺陷`、`## 摩擦与情绪反应`、`## 关系与边界`、`## 表达习惯`、`## 对话示例`；',
  '   - 100% 采用正面性格描写与具体反应机制，保留原有角色灵魂与相处默契，绝不把用户的经历误写进 AI 自己的人设；',
  '   - 对话示例保持 3~6 组高自然度 `<START>` 短示范，保留 `{{user}}` 宏，标明仅用于校准语感。',
  '2. human.md（客观用户核心档案，YAML 保留 name: human、limit: 6000，总长精炼控在 5000 字内）：',
  '   - 严格采用清晰的 4 分区结构：`## 基本背景`、`## 偏好与习惯`、`## 近期关注与目标`、`## 重要关系与约定`（无真实信息的分区可省略，严禁编造）；',
  '   - 彻底剔除混入其中的 AI 行为禁令补丁（如“以后不要催用户/严禁说教/用户不喜欢”），压缩重复表述与过期碎屑；',
  '   - 完整保留原有的客观事实锚点相对链接（如 `[...](reference/episodes/YYYY-MM.md#evt-...)`）。',
  '3. 旧版 style.md（已并入 persona.md）：',
  '   - 将其中真正有价值的正面语言节奏与口语习惯吸收进 `persona.md` 的 `## 表达习惯`，清除旧禁令补丁，并将旧 `style.md` 归档瘦身至 `archive/core-history/`，消除双头冲突。',
].join('\n');

export const MEMORY_LIBRARY_RULES = [
  '【记忆库整理标准（Memory Library）】',
  '1. 目录职责清晰归位：',
  '   - `self/life.md`：角色近期写实生活切片（严格控量最新 12 条滚动窗口）；`self/thoughts.md`：角色独立观点与偏好；',
  '   - `relationship/moments.md` & `relationship/resonance.md`：共同经历的重要瞬间与相处默契；',
  '   - `reference/people/*.md`（人物）、`projects/*.md`（长期项目）、`reference/topics/*.md`（长期主题）。',
  '2. 原始账本只读保护红线：',
  '   - 严禁篡改、覆盖或删减 `reference/episodes/`（客观情景账本）、`reference/sources/`（原始聊天溯源）、`timeline/`（时间轴）与 `archive/`（历史归档）。',
  '3. 第一性原理减法与清补丁铁律：',
  '   - 以「删冗余、去重复、清过期、消冲突、彻底剔除混入各目录的旧版负面禁令补丁」为核心；',
  '   - 严禁向任何文档新增哪怕 1 条“不要/严禁/禁止/切忌/切勿/绝不能/避免对用户/以后别/用户不喜欢”类负向规则条款！',
  '4. MemFS v2 格式与链接完整性：',
  '   - 非 `MEMORY.md` 的普通 Markdown 必须包含简洁 YAML frontmatter（`name` / `description`），目录索引 `MEMORY.md` 不带 frontmatter；',
  '   - 精简、合并或归档时必须保留全部有效事实锚点链接 `#evt-...` 与相对引用路径，绝不制造死链。',
].join('\n');

/**
 * 为指定类型的整理 AI 生成统一系统提示词标准块
 * @param {{ scope?: 'all'|'core'|'memory'|'dream'|'import', customRules?: string }} opts
 */
export function buildCurationSystemRules({ scope = 'all', customRules = '' } = {}) {
  const sections = [];
  if (scope === 'all' || scope === 'core' || scope === 'dream' || scope === 'import') {
    sections.push(CORE_LIBRARY_RULES);
  }
  if (scope === 'all' || scope === 'memory' || scope === 'dream' || scope === 'import') {
    sections.push(MEMORY_LIBRARY_RULES);
  }
  const extra = String(customRules || '').trim().slice(0, 1500);
  if (extra) {
    sections.push(
      [
        '【用户补充整理标准（在不违背“零负面禁令补丁”与“不篡改原始事实账本”红线的前提下优先遵循）】',
        extra,
      ].join('\n')
    );
  }
  return sections.join('\n\n');
}

/**
 * 供前端透明展示当前生效的整理 AI 系统标准规则
 */
export function getCurationStandardsOverview(customRules = '') {
  return {
    coreRulesText: CORE_LIBRARY_RULES,
    memoryRulesText: MEMORY_LIBRARY_RULES,
    customRules: String(customRules || '').trim(),
    appliesTo: ['旧版数据修复 AI', '记忆瘦身与提纯 AI', 'L4 深度梦境整理 AI', '导入归并整理 AI', '三大核心完善 AI'],
  };
}
