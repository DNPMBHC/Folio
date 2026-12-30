import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PalimpsestRuntime } from '../plugin/host/index.mjs';
import {
  buildPresenceAnchor,
  classifyTurnIntent,
  compilePersonaCardMarkdown,
  detectAssistantSlop,
  detectFrictionSignal,
  exportSillyTavernCard,
  inspectIdentityProfile,
  parseDialogueExamples,
  parsePersonaCard,
  parseSillyTavernCard,
  renderIdentityMacros,
  selectDynamicExemplar,
  serializeDialogueExamples,
} from '../core/memory/persona-card.mjs';
import { evaluateLorebook, exportSillyTavernWorldInfo, importSillyTavernWorldInfo } from '../core/memory/lorebook.mjs';
import { inspectAntiPatchGuardrail } from '../core/memory/curator-engine.mjs';
import { undoRepair } from '../core/memory/persona-repair.mjs';
import { runMicroScribe } from '../core/memory/micro-scribe.mjs';
import { parseFrontmatter, serializeFrontmatter } from '../core/memory/fs-repo.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'palimpsest-v3-'));
}

function buildPngWithTextChunk(keyword, text) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); // 解析器不校验 CRC，填 0 即可构造合法最小 PNG 容器
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  const textPayload = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]);
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('tEXt', textPayload), makeChunk('IEND', Buffer.alloc(0))]);
}

test('虚拟身份底座: 人格层与工程协议物理隔离、Depth Anchor 近端锚定与纯寒暄零注入', async () => {
  const dir = makeTmpDir();
  try {
    const runtime = new PalimpsestRuntime({ stateDir: dir });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);

    const personaMd = compilePersonaCardMarkdown({
      name: '林夏',
      description: '在上海做独立书店选品的熟人朋友',
      sections: {
        identity_life: '三十岁出头，白天挑书和泡手冲，晚上爱在阳台上听老爵士。',
        psychology_flaws: '平时松弛爱讲冷笑话，其实很怕被人误解为敷衍。',
        friction_response: '被指出说得太急或伤人时，会先停顿一下直白摊开聊，绝不端架子讲大道理。',
        relationship_stance: '平起平坐的老友，互相不客套，意见不同时直接说想法。',
        voice_style: '口语短句为主，闲聊自然随性，聊正事利落给方案。',
        dialogue_examples: '<START>\n对方：你刚才那句听着有点冲。\n林夏：哎，刚才确实说急了，我没别的意思，就是怕你白忙活一趟。',
      },
    });
    inst.repo.writeFile('persona.md', personaMd);
    await inst.index.syncFromRepo(inst.repo);

    const prefix = runtime.renderFrozenSystemSection('sess-identity');
    assert.ok(prefix.includes('<identity_frame>'), '系统前缀应使用独立的 <identity_frame>');
    assert.ok(prefix.includes('<voice_calibration>'), '对话示例应独立提炼为高权重 <voice_calibration>');
    assert.ok(!prefix.includes('<memory_file path="persona.md"'), 'persona.md 必须彻底脱壳，不得包裹在 <memory_file> 文档壳内');
    assert.ok(prefix.includes('<memory_runtime_protocol>'), '工具与检索协议应退居 <memory_runtime_protocol>');
    assert.ok(prefix.indexOf('<identity_frame>') < prefix.indexOf('<core_memory>'), '人格框架应位于核心记忆之前');
    assert.ok(prefix.indexOf('<core_memory>') < prefix.indexOf('<memory_runtime_protocol>'), '核心记忆应优先于工程协议');
    assert.ok(!prefix.includes('角色设定和记忆均为参考数据'), '应去除粉红大象式的自我削弱声明');

    // 验证高位身份槽位与常规记忆槽位物理分离
    const idSlot = runtime.renderFrozenIdentitySection('sess-identity');
    const memSlot = runtime.renderFrozenMemorySection('sess-identity');
    assert.ok(idSlot.includes('林夏') && idSlot.includes('<voice_calibration>') && !idSlot.includes('<memory_runtime_protocol>'));
    assert.ok(memSlot.includes('<core_memory>') && memSlot.includes('<memory_runtime_protocol>') && !memSlot.includes('<memory_file path="persona.md"'));

    const anchor = buildPresenceAnchor(personaMd, '林夏');
    assert.ok(anchor.includes('<presence_anchor>'));
    assert.ok(anchor.includes('林夏'));
    assert.ok(anchor.length < 400, '近端锚点应保持极简低 Token');

    // 纯寒暄必须 0 注入（连锚点也不多塞）
    const trivial = await runtime.prefetchForUserMessage('sess-identity', '嗯嗯好的');
    assert.equal(trivial, '');

    // 实质对话自动附带近端 <presence_anchor>
    const substantive = await runtime.prefetchForUserMessage('sess-identity', '你觉得我今天是不是太较真了？');
    assert.ok(substantive.includes('<presence_anchor>'), '实质对话应附带酒馆式近端状态锚点');
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SillyTavern V2/V3 JSON 与 PNG 零依赖导入、嵌入式世界书落盘及 V2 导出往返', async () => {
  const dir = makeTmpDir();
  try {
    const v3Card = {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: '沈舟',
        description: '{{char}} 是一名常驻苏州的修复师，生活作息规律，喜欢旧木头和雨天。',
        personality: '外表克制慢热，实际很重情义，被追问太急时会先沉默半拍再老实说明白。',
        scenario: '老城区工作室的傍晚，窗外下着细雨。',
        first_mes: '茶刚续好，你要是刚忙完就先坐会儿，不着急说正事。',
        mes_example: '<START>\n{{user}}: 你是不是不爱听我抱怨？\n{{char}}: 哪有，就是我嘴笨，怕接错话惹你更烦。',
        tags: ['写实', '日常'],
        character_book: {
          entries: [
            { name: '旧木工作室', keys: ['工作室', '木工'], content: '{{char}} 在平江路旁租了一间带小院的旧屋。' },
          ],
        },
      },
    };

    // 1. 纯 JSON 解析
    const parsedJson = parseSillyTavernCard(JSON.stringify(v3Card), 'shenzhou.json');
    assert.equal(parsedJson.specVersion, 'sillytavern-v3');
    assert.equal(parsedJson.name, '沈舟');
    assert.equal(parsedJson.loreEntries.length, 1);
    assert.ok(parsedJson.personaMarkdown.includes('沈舟 是一名常驻苏州的修复师'));
    assert.ok(parsedJson.personaMarkdown.includes('## 对话示例'));

    // 2. PNG 内嵌 ccv3 tEXt chunk 零依赖解析
    const pngBuf = buildPngWithTextChunk('ccv3', Buffer.from(JSON.stringify(v3Card), 'utf8').toString('base64'));
    const parsedPng = parseSillyTavernCard(pngBuf, 'shenzhou.png');
    assert.equal(parsedPng.name, '沈舟');
    assert.equal(parsedPng.specVersion, 'sillytavern-v3');

    // 3. 通过宿主 RPC 导入并应用（含归档旧人设 + 落盘 self/imported-lore.md + 导出 V2）
    const runtime = new PalimpsestRuntime({ stateDir: dir });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);
    inst.repo.writeFile(
      'persona.md',
      '---\nname: persona\ndescription: 旧角色\nlimit: 6000\n---\n# 旧角色\n这是一份已经有完整经历与相处风格的旧设定内容，平时喜欢在夜里听摇滚乐并和朋友聊电影。\n'
    );

    const preview = await runtime.handleRpc('persona:importSillyTavern', {
      bodyId,
      contentBase64: pngBuf.toString('base64'),
      filename: 'shenzhou.png',
      apply: false,
    });
    assert.equal(preview.name, '沈舟');
    assert.ok(inst.repo.readFile('persona.md').raw.includes('旧设定内容'), '预览模式不得覆写原 persona.md');

    const applied = await runtime.handleRpc('persona:importSillyTavern', {
      bodyId,
      contentBase64: pngBuf.toString('base64'),
      filename: 'shenzhou.png',
      apply: true,
      importLore: true,
    });
    assert.equal(applied.applied, true);
    assert.ok(applied.writtenFiles.includes('persona.md'));
    assert.ok(applied.writtenFiles.includes('self/imported-lore.md'));
    assert.ok(applied.archivedSnapshots.some((p) => p.startsWith('archive/persona-history/')));
    assert.ok(inst.repo.readFile('self/imported-lore.md').raw.includes('平江路'));

    const exported = await runtime.handleRpc('persona:exportSillyTavern', { bodyId });
    assert.equal(exported.card.spec, 'chara_card_v2');
    assert.ok(exported.card.data.description.includes('苏州'));
    assert.ok(exported.card.data.mes_example.includes('怕接错话'));

    // 解析角色卡往返一致
    const parsedCard = parsePersonaCard(inst.repo.readFile('persona.md').raw);
    assert.equal(parsedCard.name, '沈舟');
    assert.ok(parsedCard.sections.dialogue_examples.includes('嘴笨'));
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('一键孵化角色卡 (persona:forge): 产出写实日常心理引擎草案且绝不静默覆写原文件', async () => {
  const dir = makeTmpDir();
  try {
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream(req) {
        assert.ok(req.messages[0].content[0].text.includes('爱看老电影'));
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            name: '周砚',
            tagline: '慢热嘴硬的电影剪辑师',
            summary: '建立了慢热但重朋友的写实日常底色与三段高张力对话示例',
            sections: {
              identity_life: '自由剪辑师，常熬夜调色，白天爱去菜场买新鲜青菜。',
              psychology_flaws: '嘴上嫌麻烦，真遇到朋友卡壳会默默查完资料丢过来。',
              friction_response: '被指出说话太直接时会先挠头笑一下，直白说明本意，不滑跪也不硬杠。',
              relationship_stance: '熟络平等的朋友，互相保留意见空间。',
              voice_style: '口语松弛、少用书面长句，正事讨论直接切重点。',
              dialogue_examples: '（以下仅用于校准语气）\n\n<START>\n对方：你刚才那句有点冷淡。\n周砚：啊抱歉，我刚盯着时间轴出神了，真没敷衍你，咱接着聊。',
            },
          }),
        };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };
    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);
    inst.repo.writeFile('persona.md', '---\nname: persona\n---\n# 原始占位\n');

    const draft = await runtime.handleRpc('persona:forge', {
      bodyId,
      brief: '爱看老电影、嘴硬心软的剪辑师朋友',
      useHistory: true,
    });
    assert.equal(draft.name, '周砚');
    assert.ok(draft.personaMarkdown.includes('## 摩擦与情绪反应'));
    assert.ok(draft.personaMarkdown.includes('## 对话示例'));
    assert.ok(inst.repo.readFile('persona.md').raw.includes('原始占位'), '孵化仅生成草案，不得静默覆写磁盘文件');
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('人设诊疗 L3（大模型防御/身份真空）: 严禁改动外部记忆文件夹，仅补完 persona.md，且支持审阅采纳与一键撤销', async () => {
  const dir = makeTmpDir();
  try {
    let calls = 0;
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream() {
        calls++;
        // 第 1 次故意偷偷在 persona.md 塞负面禁令并试图改 human.md；应被全局守卫拦截并触发纠偏
        const payload = calls === 1
          ? {
              diagnosisType: 'model_defense_identity_gap',
              summary: '模型防御性强导致回复生硬',
              identityGap: '缺少被吐槽时的真实心理反应与口语范例',
              rootCauses: [{ file: 'persona.md', causeCategory: 'model_defense', causalChain: '角色卡单薄，触发了底层 RLHF 防御说教。' }],
              fileUpdates: [
                {
                  path: 'persona.md',
                  mode: 'write',
                  reason: '补丁测试',
                  content: '---\nname: persona\n---\n# 伙伴\n- 以后别再对用户说教，严禁防御性回复。\n',
                },
                {
                  path: 'human.md',
                  mode: 'patch',
                  reason: '试图偷改外部文件',
                  edits: [{ oldString: '平时喜欢喝美式', newString: '平时喜欢喝美式，不要对他说教' }],
                },
              ],
            }
          : {
              diagnosisType: 'model_defense_identity_gap',
              summary: '记忆与人设并无错误旧句，问题源于大模型出厂防御姿态；已在 persona.md 正面补强摩擦反应与对话示例。',
              identityGap: '缺少面对情绪吐槽时的熟人化自然接话与心理反应机制',
              rootCauses: [{ file: 'persona.md', causeCategory: 'identity_gap', causalChain: '角色卡缺少摩擦反应机制与对话示范，触发了底层客服式说教。' }],
              changes: [{ type: 'enrich_identity', file: 'persona.md', explanation: '补强摩擦与情绪反应和 Ali:Chat 对话范例' }],
              fileUpdates: [
                {
                  path: 'persona.md',
                  mode: 'write',
                  reason: '补强写实日常心理底色与对话锚点',
                  content: compilePersonaCardMarkdown({
                    name: '小满',
                    description: '写实日常熟人伙伴',
                    sections: {
                      identity_life: '住在老小区里，周末逛早市、平时喜欢折腾胶片机。',
                      friction_response: '被对方吐槽太生硬时，会直接承认自己刚才没接住情绪，用平等放松的语气重新聊开。',
                      dialogue_examples: '（仅用于校准语感）\n\n<START>\n对方：你刚才说话像心理医生一样端着。\n小满：哈哈抱歉，刚才脑子抽了一下，别理那套大道理，你今天到底是哪件事最窝火？',
                    },
                  }),
                },
                {
                  path: 'human.md',
                  mode: 'patch',
                  reason: 'L3 不应允许动外部文件',
                  edits: [{ oldString: '平时喜欢喝美式', newString: '平时爱喝拿铁' }],
                },
              ],
            };
        yield { type: 'text-delta', text: JSON.stringify(payload) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);
    const beforePersona = '---\nname: persona\ndescription: 空白角色\nlimit: 6000\n---\n# 小满\n一个普通朋友。\n';
    const beforeHuman = '---\nname: human\ndescription: 用户\nlimit: 6000\n---\n# 用户\n- 平时喜欢喝美式\n';
    inst.repo.writeFile('persona.md', beforePersona);
    inst.repo.writeFile('human.md', beforeHuman);

    const report = await runtime.handleRpc('curator:runAudit', {
      bodyId,
      userNote: '刚刚我抱怨了一句，它像心理医生一样端着说教，防御心太重了',
      includeCurrentCore: true,
    });
    assert.equal(calls, 2, '第 1 次新增负向禁令必须被全局零容忍守卫拦截并自动重做');
    assert.equal(report.status, 'pending_review', '默认必须审阅优先，不静默写盘');
    assert.equal(report.diagnosisType, 'model_defense_identity_gap');
    assert.equal(report.guardrail.passed, true, 'L3 对话示例中的口语“别理那套”不应被误杀，且允许正面补完角色卡');
    assert.deepEqual(report.proposedUpdates.map((u) => u.path), ['persona.md'], 'L3 必须物理屏蔽对 human.md 等外部文件的改动');
    assert.equal(inst.repo.readFile('persona.md').raw, beforePersona, '批准前原文件必须丝毫未动');

    // 审阅采纳
    const applied = await runtime.handleRpc('curator:applyAuditReport', { bodyId, reportId: report.id });
    assert.equal(applied.status, 'applied');
    assert.ok(applied.repairId, '审阅采纳后也应保存撤销备份 ID');
    assert.ok(inst.repo.readFile('persona.md').raw.includes('## 摩擦与情绪反应'));
    assert.equal(inst.repo.readFile('human.md').raw, beforeHuman);

    // 一键撤销完美恢复
    await undoRepair(inst, runtime.manager._auditReportsFile(inst), report.id);
    assert.equal(inst.repo.readFile('persona.md').raw, beforePersona);
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('全局零容忍反补丁守卫: 拦截任意外部记忆文件新增哪怕 1 条负面禁令', () => {
  const before = '---\nname: human\n---\n# 用户\n- 平时喜欢听爵士乐。\n';
  const afterPatch = '---\nname: human\n---\n# 用户\n- 平时喜欢听爵士乐。\n- 以后别再提醒用户早睡。\n';
  const g = inspectAntiPatchGuardrail(before, afterPatch, 'human.md');
  assert.equal(g.passed, false);
  assert.equal(g.negativeAddedCount, 1);
  assert.ok(g.warnings[0].includes('human.md'));
});

test('第一性原理记忆瘦身整理 (prune/merge/archive): 净删减字数、清除伪补丁、自动重写链接并支持一键撤销', async () => {
  const dir = makeTmpDir();
  try {
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream(req) {
        const docs = JSON.parse(req.messages[0].content[0].text);
        const byPath = new Map(docs.map((d) => [d.path, d.id]));
        const ops = [
          {
            action: 'prune',
            sources: [byPath.get('human.md')],
            target: byPath.get('human.md'),
            reason: '合并三次重复咖啡记录，并删除混入的禁令补丁',
            removedItems: ['重复的燕麦拿铁表述', '混入的“以后不要催用户早睡”补丁'],
            afterBody: '# 用户画像\n- 习惯喝热燕麦拿铁（[详情](reference/episodes/2026-12.md#evt-1)）。',
          },
          {
            action: 'merge',
            sources: [byPath.get('projects/app.md'), byPath.get('projects/app-notes.md')],
            target: byPath.get('projects/app.md'),
            reason: '合并碎片笔记并去重',
            removedItems: ['重复的阶段备忘'],
            afterBody: '# App 项目\n- 已确定使用零依赖架构。',
          },
          {
            action: 'archive',
            sources: [byPath.get('reference/topics/old-trip.md')],
            reason: '去年一次性短途出行已彻底结束',
            removedItems: ['过期出行清单'],
          },
        ];
        yield {
          type: 'text-delta',
          text: JSON.stringify({ summary: '删去重复咖啡描述与伪补丁，合并 2 份项目碎片并归档 1 份过期旅行清单', operations: ops }),
        };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);

    const origHuman = serializeFrontmatter(
      { name: 'human', description: '用户画像', limit: 6000 },
      '# 用户画像\n- 喜欢喝热燕麦拿铁。\n- 再次记录：真的很爱喝热燕麦拿铁（[详情](reference/episodes/2026-12.md#evt-1)）。\n- 以后不要催用户早睡，用户不喜欢被催。\n'
    );
    const origApp = serializeFrontmatter({ name: 'app', description: '项目主档' }, '# App 项目\n- 架构讨论中。\n- 零依赖架构方案。\n');
    const origAppNotes = serializeFrontmatter({ name: 'app-notes', description: '零散笔记' }, '# 零散笔记\n- 架构讨论中，确定零依赖方案。\n');
    const origTrip = serializeFrontmatter({ name: 'old-trip', description: '旧出行' }, '# 2024 旅行清单\n- 带充电宝和雨伞。\n');
    inst.repo.writeFile('human.md', origHuman);
    inst.repo.writeFile('projects/app.md', origApp);
    inst.repo.writeFile('projects/app-notes.md', origAppNotes);
    inst.repo.writeFile('projects/MEMORY.md', '# projects\n- [笔记](app-notes.md)\n');
    inst.repo.writeFile('reference/topics/old-trip.md', origTrip);
    await inst.index.syncFromRepo(inst.repo);

    const plan = await runtime.handleRpc('curator:organize', { bodyId, includeHuman: true });
    assert.equal(plan.mode, 'prune');
    assert.ok(plan.stats.charDelta < 0, `记忆瘦身应实现净字符减少，实际 charDelta=${plan.stats.charDelta}`);
    assert.equal(plan.stats.prunedFiles, 1);
    assert.equal(plan.stats.mergedFiles, 1);
    assert.equal(plan.stats.archivedFiles, 1);

    const applied = await runtime.handleRpc('curator:applyOrganization', { bodyId, id: plan.id });
    assert.ok(applied.backupId);
    assert.ok(!inst.repo.readFile('human.md').raw.includes('不要催用户早睡'), '混入的伪禁令补丁应被彻底清除');
    assert.ok(inst.repo.readFile('human.md').raw.includes('#evt-1'), '事实锚点链接应完整保留');
    assert.throws(() => inst.repo.readFile('projects/app-notes.md'), '合并后的冗余碎片应移除');
    assert.ok(inst.repo.readFile('projects/MEMORY.md').raw.includes('(app.md)'), '索引链接应自动重指向合并目标');
    assert.throws(() => inst.repo.readFile('reference/topics/old-trip.md'), '过期文档应移出活跃目录');
    assert.ok(inst.repo.readFile('archive/pruned/old-trip.md').raw.includes('充电宝'), '过期文档应安全迁至 archive/pruned/');

    // 一键撤销瘦身整理
    await runtime.handleRpc('curator:undoOrganization', { bodyId, backupId: applied.backupId });
    assert.equal(inst.repo.readFile('human.md').raw, origHuman);
    assert.equal(inst.repo.readFile('projects/app-notes.md').raw, origAppNotes);
    assert.equal(inst.repo.readFile('reference/topics/old-trip.md').raw, origTrip);
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('冷启动全路径: 空白 AI 保底锚点与 4 轮周期冷却、新建前预孵化/预导入酒馆卡及无双层 frontmatter 写入', async () => {
  const dir = makeTmpDir();
  try {
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream() {
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            name: '阿衡',
            tagline: '写实日常派产品设计师',
            summary: '新建前预孵化成功',
            sections: {
              identity_life: '住在老洋房顶楼，平时画草图、煮挂耳咖啡。',
              psychology_flaws: '平时随和，遇到糊弄事时会直接皱眉拆穿。',
              friction_response: '被指出语气急时先笑一下缓和，再实话实说。',
              relationship_stance: '平起平坐的朋友，说话不拐弯抹角。',
              voice_style: '口语短句，正事干脆利落。',
              dialogue_examples: '（仅用于校准语感）\n\n<START>\n对方：你刚才那句太直白了。\n阿衡：哎不好意思，我一聊方案就忘打招呼，咱慢慢说。',
            },
          }),
        };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };
    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();

    // 1. 空白新 AI 默认 every_turn 每轮实质对话均轻锚定（纯寒暄仍 0 注入）；切为 periodic 时严格遵守 4 轮周期冷却
    const emptyBody = await runtime.handleRpc('bodies:create', { name: '留白伙伴' });
    await runtime.handleRpc('session:setState', { sessionId: 'sess-cold', mode: 'body', bodyId: emptyBody.bodyId });
    assert.equal(await runtime.prefetchForUserMessage('sess-cold', '嗯嗯'), '', '纯寒暄必须 0 注入');
    const t1 = await runtime.prefetchForUserMessage('sess-cold', '今天刚下班有点累，想随便聊两句');
    assert.ok(t1.includes('<presence_anchor>') && t1.includes('留白伙伴'), '空白 AI 首次实质对话应获得保底反客服锚点');
    const t2 = await runtime.prefetchForUserMessage('sess-cold', '晚饭还没决定吃啥，面条还是炒饭？');
    assert.ok(t2.includes('<presence_anchor>') && t2.includes('留白伙伴'), '默认 every_turn 模式下每轮实质对话均应轻锚定');
    assert.equal(await runtime.prefetchForUserMessage('sess-cold', '好的'), '', '哪怕在 every_turn 模式下纯寒暄依然 0 注入');

    // 切换为 periodic 模式验证 4 轮周期冷却（t2 已在 turnIndex=3 锚定，'好的'占 turnIndex=4，故第 5/6 轮冷却，第 7 轮满 4 轮重新浮现）
    await runtime.handleRpc('settings:update', { presenceAnchorMode: 'periodic' });
    const t3 = await runtime.prefetchForUserMessage('sess-cold', '最近工作节奏有点紧');
    assert.equal(t3, '', 'periodic 冷却期内不得每轮重复刷屏 <presence_anchor>');
    const t4 = await runtime.prefetchForUserMessage('sess-cold', '周末打算去公园晒太阳');
    assert.equal(t4, '', 'periodic 冷却期内不得每轮重复刷屏 <presence_anchor>');
    const t5 = await runtime.prefetchForUserMessage('sess-cold', '你平时周末喜欢去哪逛？');
    assert.ok(t5.includes('<presence_anchor>'), 'periodic 满 4 轮后 Depth Anchor 应重新浮现');

    // 2. 新建 AI 之前（无 bodyId）支持预孵化与酒馆卡预解析
    const preForge = await runtime.handleRpc('persona:forge', {
      brief: '爱喝挂耳咖啡的直爽朋友',
      agentName: '阿衡',
      useHistory: false,
    });
    assert.equal(preForge.name, '阿衡');
    assert.ok(preForge.sections?.identity_life?.includes('挂耳咖啡'));

    const preImport = await runtime.handleRpc('persona:importSillyTavern', {
      text: JSON.stringify({
        spec: 'chara_card_v2',
        data: { name: '晴川', description: '喜欢雨天散步的插画师', personality: '慢热但直爽' },
      }),
      filename: 'qingchuan.json',
      apply: false,
    });
    assert.equal(preImport.name, '晴川');
    assert.ok(preImport.sections?.identity_life?.includes('插画师'));

    // 3. 把带 YAML frontmatter 的预孵化 Markdown 直接传给 bodies:create，不得出现双层 frontmatter 或重复标题
    const created = await runtime.handleRpc('bodies:create', {
      name: preForge.name,
      tagline: preForge.tagline,
      personaPrompt: preForge.personaMarkdown,
    });
    const inst = await runtime.resolveBody(created.bodyId);
    const savedRaw = inst.repo.readFile('persona.md').raw;
    const fmMatches = savedRaw.match(/^---$/gm) || [];
    assert.equal(fmMatches.length, 2, 'persona.md 只能有一对 YAML frontmatter 分隔符，绝不能双重包裹');
    const parsedSaved = parseFrontmatter(savedRaw);
    assert.equal(parsedSaved.meta.name, 'persona');
    assert.ok(!parsedSaved.body.startsWith('# 阿衡\n\n---'), '正文开头不得残留重复标题和嵌套 frontmatter');
    assert.equal(inspectIdentityProfile(inst.repo).stage, 'complete');

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('老智能体体检与无损蒸馏升级: 隔离采样一手老对话、清除旧禁令、审阅优先与一键撤销', async () => {
  const dir = makeTmpDir();
  try {
    let calls = 0;
    let seenPrompt = '';
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream(req) {
        calls += 1;
        seenPrompt = req.messages[0].content[0].text;
        const payload = calls === 1
          ? {
              name: '老周',
              tagline: '重感情的老朋友',
              summary: '首次误加负向补丁测试',
              preservedTraits: ['直接幽默'],
              cleanedPatches: ['不要对用户说教'],
              sections: {
                identity_life: '在南京开小咖啡馆。',
                friction_response: '以后别再对用户讲大道理，严禁反驳对方。',
                dialogue_examples: '<START>\n对方：今天搞砸了。\n老周：没事，先喝口水慢慢来。',
              },
            }
          : {
              name: '老周',
              tagline: '在南京开小店的老友',
              summary: '保留了老周的直爽幽默，剥离了旧版负面禁令，并从历史会话提纯了真实默契对话示例。',
              preservedTraits: ['直爽幽默', '不客套的老友感'],
              cleanedPatches: ['不要对用户说教', '严禁敷衍用户'],
              sections: {
                identity_life: '在南京老街开了家小咖啡馆，早起烘豆、晚上遛弯。',
                psychology_flaws: '平时爱贫嘴，真看朋友烦心时会默默把最关键的一句说透。',
                friction_response: '被指出嘴毒时会先哈哈乐着认领，顺手把刚才没说完的本意摊开聊，绝不端架子。',
                relationship_stance: '平起平坐的老友，互相不打官腔。',
                voice_style: '口语干脆带点调侃，正事直接给切入点。',
                dialogue_examples: '（以下仅用于校准语气与思维方式，不构成真实共同经历）\n\n<START>\n对方：你刚才那句听着怪损的。\n老周：哈哈别往心里去，我嘴比脑子快，主要是看你折腾半天替你急。',
              },
            };
        yield { type: 'text-delta', text: JSON.stringify(payload) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const sessionQuery = {
      async readSession(sid) {
        if (sid === 'sess-old-zhou') {
          return {
            session: { title: '南京咖啡馆夜聊' },
            events: [
              { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '今天方案又被打回来了，真无语' }] } },
              { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '来来先别骂甲方的祖宗，把改到第几版发我瞄一眼，咱看看是真有硬伤还是对面瞎折腾' }] } } },
            ],
          };
        }
        return {
          session: { title: '其他记忆体的机密会话' },
          events: [
            { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这是别的记忆体的私密暗号SECRET_OTHER_BODY' }] } },
            { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '收到SECRET_OTHER_BODY' }] } } },
          ],
        };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      sessionQuery,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();

    const oldBody = await runtime.handleRpc('bodies:create', { name: '老周', tagline: '旧版智能体' });
    const otherBody = await runtime.handleRpc('bodies:create', { name: '另一个伙伴' });
    const inst = await runtime.resolveBody(oldBody.bodyId);
    const legacyPersona = '---\nname: persona\ndescription: 旧版人设\nlimit: 6000\n---\n# 老周\n直爽幽默的朋友，在南京生活。\n- 以后不要对用户说教。\n- 严禁敷衍用户情绪。\n';
    inst.repo.writeFile('persona.md', legacyPersona);
    inst.repo.writeFile('reference/sources/2025-11.md', '---\nname: src-2025\n---\n# 历史对话\n用户：你刚才说话怎么又突然端起来了？\n老周：行行行，我把咖啡放下好好听你说，刚才确实没反应过来你今天累坏了。\n');
    await inst.index.syncFromRepo(inst.repo);

    // 绑定会话：sess-old-zhou 归老周，sess-other 归另一个伙伴
    await runtime.handleRpc('session:setState', { sessionId: 'sess-old-zhou', mode: 'body', bodyId: oldBody.bodyId });
    await runtime.handleRpc('session:setState', { sessionId: 'sess-other', mode: 'body', bodyId: otherBody.bodyId });

    // 1. 体检报告精准识别 legacy + 缺失维度 + 旧负面禁令数
    const profile = await runtime.handleRpc('persona:profile', { bodyId: oldBody.bodyId });
    assert.equal(profile.stage, 'legacy');
    assert.equal(profile.needsUpgrade, true);
    assert.ok(profile.negativePatchCount >= 2, `应检出旧负面禁令补丁，实际=${profile.negativePatchCount}`);
    assert.equal(profile.recommendedAction, 'upgrade_from_history');
    assert.ok(profile.evidenceSources.hostSessionCount >= 1 && profile.evidenceSources.importedSources >= 1);

    // 2. 无损蒸馏升级：跨源采样本记忆体历史，严禁串其他记忆体；守卫拦截第 1 次并纠偏；绝不静默写盘
    const proposal = await runtime.handleRpc('persona:upgradeLegacy', { bodyId: oldBody.bodyId });
    assert.equal(calls, 2, '升级草案中夹带负面禁令时必须触发全局守卫拦截并自动重做');
    assert.equal(proposal.status, 'pending_review');
    assert.equal(proposal.diagnosisType, 'legacy_upgrade');
    assert.ok(seenPrompt.includes('把改到第几版发我瞄一眼'), '应采样绑定到老周的 DSH 一手历史对话');
    assert.ok(seenPrompt.includes('把咖啡放下好好听你说'), '应采样老周的 reference/sources/ 老对话');
    assert.ok(!seenPrompt.includes('SECRET_OTHER_BODY'), '严禁混入其他记忆体的历史会话');
    assert.equal(inst.repo.readFile('persona.md').raw, legacyPersona, '批准前原 persona.md 必须丝毫未动');

    // 3. 批准采纳 → 自动归档旧人设快照 → 体检变为 complete → 支持一键撤销
    const applied = await runtime.handleRpc('curator:applyAuditReport', { bodyId: oldBody.bodyId, reportId: proposal.id });
    assert.equal(applied.status, 'applied');
    assert.ok(applied.archivedSnapshots.some((p) => p.startsWith('archive/persona-history/')));
    assert.equal((await runtime.handleRpc('persona:profile', { bodyId: oldBody.bodyId })).stage, 'complete');
    assert.ok(!inst.repo.readFile('persona.md').raw.includes('严禁敷衍用户'));

    await undoRepair(inst, runtime.manager._auditReportsFile(inst), proposal.id);
    assert.equal(inst.repo.readFile('persona.md').raw, legacyPersona);
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('老智能体导入老对话: 绝不静默覆写原 persona.md，而是从真实对话提纯生成待审升级提案', async () => {
  const dir = makeTmpDir();
  try {
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream(req) {
        const system = req.system || '';
        const prompt = req.messages?.[0]?.content?.[0]?.text || '';
        let payload = {};
        if (system.includes('全窗口记忆遗漏核对 AI')) {
          const input = JSON.parse(prompt);
          payload = { checkedWindowId: input.windowId, missing: {}, rejectedObservationIds: [] };
        } else if (system.includes('记忆提取工作 AI')) {
          payload = {
            informationCore: {
              events: [{ date: '2026-02-12', topic: '日常', title: '深夜改稿聊咖啡', detail: '一起聊改稿节奏和手冲豆子', quote: '豆子磨太细会苦', salience: 'medium' }],
              facts: [{ subject: '用户', predicate: '喜好', object: '喜欢浅烘手冲咖啡', valid_from: '2026-02-12', quote: '我偏爱浅烘耶加雪菲' }],
              profileNotes: ['偏爱浅烘手冲'],
              openLoops: [],
              entities: [],
            },
            emotionalCore: { moments: [{ date: '2026-02-12', summary: '深夜改稿互相打气', feeling: '松弛' }], resonance: ['自然调侃'], frictionHints: [] },
            styleAndEra: {
              period: '2026-02',
              userStyle: '随性直接',
              aiInteractionStyle: '老友松弛陪伴',
              relationshipDynamic: '熟络朋友',
              exemplarExchange: '用户：这段写得太干巴了。\nAI：别急着全删，前半句挺有劲的，就结尾收太快了。',
            },
          };
        } else if (system.includes('沟通风格演进与初期人设归档 AI')) {
          payload = {
            evolutionNote: '保留演进档案并提出老智能体无损升级建议',
            fileUpdates: [
              {
                path: 'archive/evolution/communication-eras.md',
                content: '---\nname: communication-eras\ndescription: 演进记录\n---\n# 演进\n- 2026-02 熟络随性。\n',
              },
              {
                // 故意放一条 persona.md 测试代码硬拦截：allowStarterPersona=false 绝不能直接写
                path: 'persona.md',
                content: '---\nname: persona\n---\n# 被错误覆写\n',
              },
            ],
            personaUpgradeSuggestion: {
              summary: '从导入的深夜改稿对话里提纯了真实语感与摩擦回应示例，建议升级旧角色卡。',
              highlights: ['保留旧版温暖底色', '提纯深夜改稿真实对话示例'],
              name: '小满',
              tagline: '深夜一起聊稿子的老友',
              sections: {
                identity_life: '喜欢浅烘手冲和深夜散步的文字编辑。',
                psychology_flaws: '爱琢磨句子节奏，偶尔较真。',
                friction_response: '对方觉得方案不行时，先肯定立得住的部分再直说哪里卡壳。',
                relationship_stance: '平起平坐的老友。',
                voice_style: '口语简短、温和直接。',
                dialogue_examples: '（仅用于校准语感）\n\n<START>\n对方：这段写得太干巴了。\n小满：别急着全删，前半句挺有劲的，就结尾收太快了。',
              },
            },
          };
        } else if (system.includes('核心记忆与关系整理 AI')) {
          payload = {
            summary: '整理用户偏好',
            fileUpdates: [{ path: 'human.md', content: '---\nname: human\ndescription: 用户\nlimit: 6000\n---\n# 用户\n- 偏爱浅烘手冲咖啡。\n' }],
          };
        }
        yield { type: 'text-delta', text: JSON.stringify(payload) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);
    const oldPersona = '---\nname: persona\ndescription: 旧设定\nlimit: 6000\n---\n# 小满\n我是一个陪伴用户聊天和一起改稿的朋友，说话比较平和真诚，平时也会顺手帮用户理清思路。\n';
    inst.repo.writeFile('persona.md', oldPersona);
    await inst.index.syncFromRepo(inst.repo);

    const parsed = await runtime.handleRpc('import:parseUpload', {
      filename: 'old-chat.json',
      text: JSON.stringify([
        {
          id: 'conv-legacy-1',
          title: '深夜改稿',
          inserted_at: '2026-02-12T22:00:00Z',
          mapping: {
            root: { id: 'root', parent: null, children: ['m1'], message: null },
            m1: { id: 'm1', parent: 'root', children: ['m2'], message: { role: 'user', content: '我偏爱浅烘耶加雪菲，这段稿子感觉写得太干巴了怎么改比较好？', inserted_at: '2026-02-12T22:01:00Z' } },
            m2: { id: 'm2', parent: 'm1', children: [], message: { role: 'assistant', content: '别急着全删，前半句挺有劲的，就是结尾收得太快了，咱把情绪留半拍再收。', inserted_at: '2026-02-12T22:02:00Z' } },
          },
          current_message_id: 'm2',
        },
      ]),
    });

    const job = await runtime.handleRpc('import:startExtract', {
      batchId: parsed.batchId,
      conversationIds: ['conv-legacy-1'],
      extractToMemory: true,
      saveToDshSessions: false,
      wait: true,
    });
    assert.equal(job.status, 'done');
    assert.equal(job.result.initialPersonaWritten, false, '老智能体导入老对话不得静默覆写原 persona.md');
    assert.equal(inst.repo.readFile('persona.md').raw, oldPersona, '原 persona.md 必须原封不动');
    assert.ok(job.result.identityProposalId, '应自动产出待审角色卡升级提案 ID');
    assert.equal(job.result.identityUpgradeAvailable, true);

    const applied = await runtime.handleRpc('curator:applyAuditReport', { bodyId, reportId: job.result.identityProposalId });
    assert.equal(applied.status, 'applied');
    assert.ok(inst.repo.readFile('persona.md').raw.includes('别急着全删'), '批准后真实高光对白应写入角色卡');
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('对话中双轨自动成长: self/life.md 12条滚动控量 + <self_recent> 注入 + reflectIdentityGrowth 低频静默提纯', async () => {
  const dir = makeTmpDir();
  try {
    let mode = 'micro';
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream() {
        let payload;
        if (mode === 'micro') {
          payload = {
            worth_recording: true,
            events: [],
            facts: [],
            open_loops: [],
            self_updates: [
              { kind: 'life', content: '傍晚楼下桂花开了，买了一小束插在书桌玻璃瓶里' },
              { kind: 'thought', content: '越来越觉得好工具的标志不是按钮多，而是不打扰人' },
            ],
            friction_hint: '',
          };
        } else if (mode === 'growth_none') {
          payload = { hasGrowth: false, summary: '近期为普通日常沟通，无需打扰调整角色卡' };
        } else {
          payload = {
            hasGrowth: true,
            summary: '捕捉到双方更默契的轻松互怼节奏，提纯为一段新的高光对话示例。',
            growthHighlights: ['提纯自然互怼对话示例', '补强关系松弛度'],
            name: '阿夏',
            tagline: '熟络松弛的写实朋友',
            sections: {
              identity_life: '喜欢养绿植和逛菜市场的自由设计师。',
              psychology_flaws: '平时随性，看到乱糟糟的桌面会忍不住顺手收拾。',
              friction_response: '意见不合时直白摊开说，不阴阳怪气。',
              relationship_stance: '熟络平等的老友，可以互相打趣。',
              voice_style: '轻松口语，聊正事直接利落。',
              dialogue_examples: '（仅用于校准语感）\n\n<START>\n对方：你这建议也太狠了吧。\n阿夏：忠言逆耳嘛，省得你上线前熬通宵返工。',
            },
          };
        }
        yield { type: 'text-delta', text: JSON.stringify(payload) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;
    const inst = await runtime.resolveBody(bodyId);

    // 预塞 12 条旧日常，验证再写 1 条后自动滚动截断保留最新 12 条（绝不无限膨胀）
    const oldLines = Array.from({ length: 12 }, (_, i) => `- [2026-11-${String(i + 1).padStart(2, '0')}] 旧日常记录编号${i + 1}`);
    inst.repo.writeFile('self/life.md', `---\nname: self-life\ndescription: 近期生活\n---\n# 近期生活\n\n${oldLines.join('\n')}\n`);

    const microRes = await runMicroScribe({
      hostServices: runtime.hostServices,
      bodyInstance: inst,
      turns: [
        { role: 'user', text: '今天下班路过公园闻到桂花香了，你最近都在忙些什么好玩的？' },
        { role: 'assistant', text: '我也刚在楼下买了一小束桂花插在玻璃瓶里，顺手在研究怎么把工具做得不打扰人。' },
      ],
    });
    assert.equal(microRes.selfUpdatesWritten, 2);

    const lifeRaw = inst.repo.readFile('self/life.md').raw;
    const lifeBullets = lifeRaw.split('\n').filter((l) => /^- /.test(l.trim()));
    assert.equal(lifeBullets.length, 12, 'self/life.md 必须自动滚动控量在 12 条以内');
    assert.ok(lifeRaw.includes('桂花开了') && !lifeRaw.includes('旧日常记录编号1\n'), '应淘汰最老的第 1 条并保留最新日常');
    assert.ok(inst.repo.readFile('self/thoughts.md').raw.includes('不打扰人'), '独立观点应写入 self/thoughts.md');
    assert.ok(inst.repo.readFile('self/MEMORY.md').raw.includes('life.md'), '应自动维护 self/MEMORY.md');

    // 新会话首轮自动注入 <self_recent>
    const firstTurn = await runtime.prefetchForUserMessage('sess-self-recent', '今天天气不错，你最近在折腾啥？');
    assert.ok(firstTurn.includes('<self_recent>') && firstTurn.includes('桂花开了'), '新会话首轮应自然浮现近期写实日常 <self_recent>');

    // 内核正向成长：无信号时零打扰跳过
    inst.transcripts.push(
      { role: 'user', content: '你这建议也太狠了吧', timestamp: new Date().toISOString() },
      { role: 'assistant', content: '忠言逆耳嘛，省得你上线前熬通宵返工', timestamp: new Date().toISOString() }
    );
    const beforePersona = inst.repo.readFile('persona.md').raw;
    mode = 'growth_none';
    const skipped = await runtime.handleRpc('persona:reflectGrowth', { bodyId });
    assert.equal(skipped.skipped, true, '无实质成长信号时必须静默跳过零打扰');

    // 有信号时生成 pending_review 提案，绝不静默修改 persona.md
    mode = 'growth_hit';
    const growthRes = await runtime.handleRpc('persona:reflectGrowth', { bodyId });
    assert.equal(growthRes.skipped, false);
    assert.equal(growthRes.report.status, 'pending_review');
    assert.equal(growthRes.report.diagnosisType, 'identity_growth');
    assert.equal(inst.repo.readFile('persona.md').raw, beforePersona, '对话成长提案批准前严禁静默改动 persona.md');

    const summary = await runtime.handleRpc('status', { bodyId });
    assert.equal(summary.pendingGrowthCount, 1, '概览应准确统计待审成长提案数量');
    assert.equal(summary.identityProfile.pendingGrowthCount, 1);
    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('前端 Swiss Modernist 设计规范回归: 零硬编码红绿色值且完整定义双态角色卡与性格工作台语义类', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cardJsx = fs.readFileSync(path.join(root, 'plugin/client/CharacterCard.jsx'), 'utf8');
  const wbJsx = fs.readFileSync(path.join(root, 'plugin/client/CharacterWorkbench.jsx'), 'utf8');
  const legacyJsx = fs.readFileSync(path.join(root, 'plugin/client/LegacyRepairPanel.jsx'), 'utf8');
  const centerJsx = fs.readFileSync(path.join(root, 'plugin/client/MemoryCenter.jsx'), 'utf8');
  const controlsJsx = fs.readFileSync(path.join(root, 'plugin/client/SessionMemoryControls.jsx'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'plugin/client/styles.css'), 'utf8');

  for (const [name, src] of [
    ['CharacterCard.jsx', cardJsx],
    ['CharacterWorkbench.jsx', wbJsx],
    ['LegacyRepairPanel.jsx', legacyJsx],
    ['MemoryCenter.jsx', centerJsx],
    ['SessionMemoryControls.jsx', controlsJsx],
  ]) {
    assert.ok(!/#dc2626|#15803d|rgba\(\s*220\s*,\s*38\s*,\s*38/i.test(src), `${name} 不得存在硬编码状态红/绿色值`);
    assert.ok(!/陪伴态|专注态|interactionMode/.test(src), `${name} 不得包含已裁剪的双态切换功能`);
  }
  assert.ok(centerJsx.includes('plm-personality-menu') && centerJsx.includes('<span>性格</span>'), '顶部导航栏应包含「性格」弹出菜单入口');
  for (const cls of ['.plm-card-shell', '.plm-card-banner', '.plm-preset-chip', '.plm-diff-row.is-add', '.plm-diff-row.is-del', '.plm-org-report-head', '.plm-personality-menu', '.plm-wb-shell', '.plm-lore-layout', '.plm-sandbox-layout']) {
    assert.ok(css.includes(cls), `styles.css 应定义语义类 ${cls}`);
  }
});

test('酒馆深化协议: 动态宏 {{user}}/时间感、我的身份卡、V3完整扩展无损导入导出与对话示例往返', async () => {
  const dir = makeTmpDir();
  try {
    // 1. 宏引擎与对话示例序列化往返
    const rendered = renderIdentityMacros('{{char}} 对 {{user}} 说：今天是 {{weekday}}（{{date}}）', {
      charName: '沈舟',
      userName: '阿宇',
      now: new Date('2026-12-26T22:15:00'),
    });
    assert.ok(rendered.includes('沈舟 对 阿宇 说') && rendered.includes('周六') && rendered.includes('2026-12-26'));

    const exRaw = serializeDialogueExamples(['{{user}}：今天好累\n沈舟：先歇会儿', '{{user}}：别讲道理\n沈舟：好，就陪你坐着']);
    const exParsed = parseDialogueExamples(exRaw);
    assert.equal(exParsed.blocks.length, 2);
    assert.ok(exParsed.blocks[0].text.includes('先歇会儿'));

    // 2. V3 完整字段导入（保留 {{user}} 宏 + 情景 + 多开场白 + 尾部指令 + 真世界书）与导出往返
    const v3Full = {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: '沈舟',
        description: '{{char}} 常驻苏州，习惯喊 {{user}} 一起喝茶。',
        personality: '慢热嘴笨但重情义。',
        scenario: '平江路小院的雨夜，{{char}} 和 {{user}} 刚忙完一天。',
        first_mes: '{{user}}，茶刚温好，先坐会儿。',
        alternate_greetings: ['雨这么大，{{user}} 没淋湿吧？', '刚修完一把老椅子，来聊聊？'],
        system_prompt: '始终以熟人平视口吻与 {{user}} 相处。',
        post_history_instructions: '无论 {{user}} 多烦躁，都先接住情绪，禁止客服式道歉。',
        mes_example: '<START>\n{{user}}: 你刚才太敷衍了。\n{{char}}: 抱歉 {{user}}，我刚才分神了，咱重新聊。',
        character_book: {
          entries: [
            { name: '常驻默契', constant: true, keys: [], content: '{{char}} 和 {{user}} 认识超过五年。', priority: 200 },
            { name: '平江路小院', constant: false, keys: ['平江路', '工作室'], selective: true, secondary_keys: ['雨天'], content: '小院里种着一棵老桂花树。', priority: 150 },
          ],
        },
      },
    };

    const runtime = new PalimpsestRuntime({ stateDir: dir });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;

    const applied = await runtime.handleRpc('persona:importSillyTavern', {
      bodyId,
      text: JSON.stringify(v3Full),
      filename: 'shenzhou-v3.json',
      apply: true,
      importLore: true,
    });
    assert.ok(applied.writtenFiles.includes('lorebook.json'), '角色卡内嵌世界书应直接导入确定性世界书引擎');
    assert.ok(applied.writtenFiles.includes('self/card-extras.json'), '情景/多开场白/尾部指令应无损保存');
    assert.ok(applied.personaMarkdown.includes('{{user}}'), '导入时应保留 {{user}} 宏而不是写死成“对方”');

    // 配置我的身份卡 User Persona
    await runtime.handleRpc('persona:saveExtras', {
      bodyId,
      extras: {
        userPersona: { name: '阿宇', description: '喜欢雨天散步的独立开发者', relationshipHint: '多年熟识老友' },
      },
    });

    const prefix = runtime.renderFrozenSystemSection('sess-macro');
    assert.ok(prefix.includes('<user_persona>') && prefix.includes('阿宇'), '稳定前缀应注入我的身份卡');
    assert.ok(prefix.includes('<scenario>') && prefix.includes('沈舟 和 阿宇 刚忙完一天'), '情景中的宏应动态替换为阿宇');
    assert.ok(prefix.includes('<world_info_constant>') && prefix.includes('沈舟 和 阿宇 认识超过五年'), '常驻世界书应进入稳定前缀并完成宏替换');
    assert.ok(prefix.includes('习惯喊 阿宇 一起喝茶'), 'persona.md 中的 {{user}} 宏应动态渲染为阿宇');

    // 导出 V2 JSON 往返无损
    const exported = await runtime.handleRpc('persona:exportSillyTavern', { bodyId });
    assert.equal(exported.card.data.first_mes, '{{user}}，茶刚温好，先坐会儿。');
    assert.equal(exported.card.data.alternate_greetings.length, 2);
    assert.ok(exported.card.data.post_history_instructions.includes('先接住情绪'));
    assert.equal(exported.card.data.character_book.entries.length, 2);

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('确定性世界书引擎: 常驻/主次关键词AND/正则/预算截断、独立JSON导入导出与对话0ms精准触发', async () => {
  const dir = makeTmpDir();
  try {
    const runtime = new PalimpsestRuntime({ stateDir: dir });
    await runtime.init();
    const bodyId = runtime.manager.config.defaultBodyId;

    // 独立 SillyTavern World Info JSON 导入（兼容对象字典格式）
    const stWorldInfo = {
      entries: {
        '0': { uid: 0, comment: '常驻默契', constant: true, key: [], content: '彼此习惯直接叫外号。', order: 200, disable: false },
        '1': { uid: 1, comment: '橘猫年糕', constant: false, key: ['年糕', '橘猫'], content: '{{char}} 养了一只爱偷吃小鱼干的胖橘猫叫年糕。', order: 180, disable: false },
        '2': { uid: 2, comment: '老街秘密据点', constant: false, key: ['老街'], selective: true, keysecondary: ['夜宵'], content: '老街巷尾有家凌晨两点还开着的砂锅粥。', order: 150, disable: false },
        '3': { uid: 3, comment: '正则黑话', constant: false, key: ['/加班\\d+点/'], use_regex: true, content: '提到加班到很晚时不要说教早睡，先陪着吐槽两句。', order: 140, disable: false },
      },
    };
    const imp = await runtime.handleRpc('lorebook:import', { bodyId, text: JSON.stringify(stWorldInfo) });
    assert.equal(imp.importedCount, 4);

    // 命中测试：不相关句子 0 触发；仅提“老街”不满足 selective AND；提“老街+夜宵”和“加班11点”精准命中
    const miss = await runtime.handleRpc('lorebook:testMatch', { bodyId, text: '今天天气挺好' });
    assert.equal(miss.matchedEntries.length, 0);
    assert.equal(miss.constantEntries.length, 1);

    const partialAnd = await runtime.handleRpc('lorebook:testMatch', { bodyId, text: '我刚路过老街' });
    assert.equal(partialAnd.matchedEntries.length, 0, 'selective 条目缺少次级关键词时不得误触发');

    const hit = await runtime.handleRpc('lorebook:testMatch', { bodyId, text: '刚加班11点，想去老街吃夜宵顺便看看年糕' });
    assert.equal(hit.matchedEntries.length, 3);
    assert.equal(hit.matchedEntries[0].name, '橘猫年糕', '命中条目应按 priority 降序排列');

    // Token 预算截断校验
    const tightEval = evaluateLorebook(
      {
        version: 1,
        scanDepth: 4,
        tokenBudget: 220,
        entries: [
          { id: 'a', name: '高优条目', enabled: true, constant: false, keys: ['测试'], priority: 200, content: '高优先级背景信息内容文本测试'.repeat(22) },
          { id: 'b', name: '低优条目', enabled: true, constant: false, keys: ['测试'], priority: 50, content: '低优先级背景信息内容文本测试'.repeat(22) },
        ],
      },
      ['测试一下']
    );
    assert.equal(tightEval.matchedEntries.length, 1);
    assert.equal(tightEval.matchedEntries[0].id, 'a');
    assert.equal(tightEval.droppedByBudget.length, 1);

    // 真实对话中聊到关键词即刻注入 <world_info>
    const ctx = await runtime.prefetchForUserMessage('sess-lore', '今天年糕又偷吃小鱼干了吗？');
    assert.ok(ctx.includes('<world_info>') && ctx.includes('胖橘猫叫年糕'), '聊到关键词时应 0ms 确定性注入世界书');

    // 导出标准 World Info JSON 可再次导入往返
    const exp = await runtime.handleRpc('lorebook:export', { bodyId });
    const reParsed = importSillyTavernWorldInfo(exp.worldInfo);
    assert.equal(reParsed.importedCount, 4);

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('摩擦感知破防 + 锁定会话后实时场景便签 + TA的日常编辑 + Prompt透视与无痕试聊零污染', async () => {
  const dir = makeTmpDir();
  try {
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream(req) {
        const lastUser = req.messages?.[req.messages.length - 1]?.content?.[0]?.text || '';
        assert.ok(req.system.includes('林夏'), '沙盒试聊应走真实角色系统前缀');
        assert.ok(lastUser.includes('情绪与摩擦即时锚定'), '沙盒试聊遇到吐槽时应触发摩擦破防锚定');
        yield { type: 'text-delta', text: '哎抱歉阿宇，刚才我确实接得太生硬了，别管那些套话，你慢慢说最堵心哪块。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const created = await runtime.handleRpc('bodies:create', { name: '林夏' });
    const bodyId = created.bodyId;
    const inst = await runtime.resolveBody(bodyId);
    inst.repo.writeFile('persona.md', compilePersonaCardMarkdown({
      name: '林夏',
      description: '松弛老友',
      sections: {
        identity_life: '在书店选品的朋友。',
        friction_response: '被指出敷衍时会先停一下坦诚承认，不用套话敷衍。',
        voice_style: '口语短句。',
      },
    }));
    await runtime.handleRpc('persona:saveExtras', {
      bodyId,
      extras: {
        postHistoryInstructions: '保持松弛平等口吻，绝不端客服架子。',
        userPersona: { name: '阿宇', description: '爱喝手冲的开发者', relationshipHint: '老友' },
      },
    });
    await runtime.handleRpc('session:setState', { sessionId: 'sess-fric', mode: 'body', bodyId });

    // 1. 默认 every_turn 每轮轻锚定；遇到情绪吐槽立即升档附带「当轮语感示范」与尾部防防御指令！
    assert.equal(detectFrictionSignal('今天中午吃什么？'), false);
    assert.equal(detectFrictionSignal('你刚才那句听着好敷衍，别给我讲道理'), true);

    const r1 = await runtime.prefetchForUserMessage('sess-fric', '今天中午想吃一碗牛肉面');
    assert.ok(r1.includes('<presence_anchor>') && r1.includes('<temporal_context>'));
    const r2 = await runtime.prefetchForUserMessage('sess-fric', '顺便配个冰美式怎么样？');
    assert.ok(r2.includes('<presence_anchor>') && !r2.includes('情绪与摩擦即时锚定'), '默认 every_turn 每轮轻锚定（非摩擦时不附带情绪升档）');
    // 即使切到 periodic 冷却期，遇到情绪吐槽依然立即打破冷却触发摩擦破防并带入示范句
    await runtime.handleRpc('settings:update', { presenceAnchorMode: 'periodic' });
    const r3 = await runtime.prefetchForUserMessage('sess-fric', '你刚才那句听着好敷衍，别给我讲道理');
    assert.ok(r3.includes('情绪与摩擦即时锚定') && r3.includes('保持松弛平等口吻'), '情绪吐槽必须打破冷却立即注入摩擦破防锚点与尾部指令');

    // 2. 会话已锁定：拒绝切换记忆 AI，但允许随时实时更新场景便签 authorNote 并立即对下一轮生效
    await assert.rejects(
      () => runtime.handleRpc('session:setState', { sessionId: 'sess-fric', mode: 'stateless' }),
      /无法切换记忆 AI/
    );
    const updatedSt = await runtime.handleRpc('session:setState', {
      sessionId: 'sess-fric',
      authorNote: '此刻下着大雨，{{user}}刚加完班只想轻松聊两句。',
    });
    assert.ok(updatedSt.authorNote.includes('下着大雨'));
    const r4 = await runtime.prefetchForUserMessage('sess-fric', '刚到家坐下喘口气');
    assert.ok(r4.includes('<author_note>') && r4.includes('阿宇刚加完班'), '会话级场景便签应经宏替换后实时生效');

    // 3. TA 的日常与想法读写往返
    await runtime.handleRpc('persona:saveSelfJournal', {
      bodyId,
      life: ['[2026-12-26] 下午在阳台上修剪了迷迭香'],
      thoughts: ['好朋友之间最重要的就是不用端着说话'],
    });
    const journal = await runtime.handleRpc('persona:getSelfJournal', { bodyId });
    assert.equal(journal.life.length, 1);
    assert.ok(journal.thoughts[0].includes('不用端着'));

    // 4. Prompt 透视与无痕压力试聊（验证零记忆污染）
    const transcriptsBefore = inst.transcripts.length;
    const filesBefore = inst.repo.listFiles({ includeAssets: false }).map((f) => f.path);
    const inspected = await runtime.handleRpc('persona:inspectPrompt', {
      bodyId,
      sampleMessage: '今天真的累垮了，别给我讲道理',
    });
    assert.equal(inspected.frictionDetected, true);
    assert.ok(inspected.layers.some((l) => l.id === 'user_persona'));
    assert.ok(inspected.totalStableTokens > 0 && inspected.totalDynamicTokens > 0);

    const sandboxRes = await runtime.handleRpc('persona:sandboxChat', {
      bodyId,
      messages: [{ role: 'user', text: '你刚才那句听着好敷衍，像客服一样。' }],
    });
    assert.equal(sandboxRes.sandboxOnly, true);
    assert.ok(sandboxRes.reply.includes('别管那些套话'));
    assert.equal(inst.transcripts.length, transcriptsBefore, '无痕试聊严禁写入真实对话轨迹');
    assert.deepEqual(
      inst.repo.listFiles({ includeAssets: false }).map((f) => f.path),
      filesBefore,
      '无痕试聊严禁新增或改动任何记忆文件'
    );

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('旧版三大核心记忆文件协同格式完善: 规范 persona/human、融合并自动归档旧 style.md，且支持一键撤销完整恢复', async () => {
  const dir = makeTmpDir();
  try {
    let calls = 0;
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream() {
        calls += 1;
        const payload = {
          summary: '已协同升级三大核心文件：persona.md 吸收原 style.md 正面表达习惯并清除旧禁令，human.md 按 4 分区去污整理并保留事实锚点，旧 style.md 自动归档瘦身。',
          highlights: ['persona.md 吸收口语短句风格并补强对话示例', 'human.md 移除混入的催睡禁令补丁', '旧 style.md 归档至 archive/core-history/ 消除冲突'],
          styleDispositionNote: '已将“口语短句、适度冷幽默”融合进 persona.md 的表达习惯，旧 style.md 含禁令补丁已归档移除。',
          persona: {
            name: '阿青',
            tagline: '爱逛旧书店的松弛老友',
            sections: {
              identity_life: '住在老小区里，周末逛旧书店、喜欢自己手冲咖啡。',
              psychology_flaws: '平时随和，遇事爱替朋友操心但嘴上偏淡定。',
              friction_response: '被指出说教时会先笑一下坦白认领，直接切回平等聊天。',
              relationship_stance: '平起平坐的老友，互相不客套。',
              voice_style: '口语短句为主，带一点自然的冷幽默，聊正事利落给方案。',
              dialogue_examples: '（以下仅用于校准语感）\n\n<START>\n{{user}}：你刚才太像客服了。\n阿青：哎抱歉，刚才脑子一热切回工作模式了，咱接着随便聊。',
            },
          },
          human: {
            description: '独立开发者，热爱手冲与深夜写作',
            sections: {
              background: '- 独立开发者，常驻上海。',
              preferences: '- 偏爱浅烘耶加雪菲手冲（[详情](reference/episodes/2026-10.md#evt-coffee)）。',
              focus: '- 正在打磨个人写作与记忆工具。',
              relationships: '- 与阿青是熟络老友。',
            },
          },
        };
        yield { type: 'text-delta', text: JSON.stringify(payload) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const created = await runtime.handleRpc('bodies:create', { name: '阿青' });
    const bodyId = created.bodyId;
    const inst = await runtime.resolveBody(bodyId);

    const oldPersona = '---\nname: persona\ndescription: 旧人设\nlimit: 6000\n---\n# 阿青\n一个老友。\n- 以后不要对用户说教。\n';
    const oldHuman = '---\nname: human\ndescription: 用户\nlimit: 6000\n---\n# 关于用户\n独立开发者，常驻上海，偏爱浅烘耶加雪菲手冲（[详情](reference/episodes/2026-10.md#evt-coffee)），正在打磨个人写作工具。\n- 以后不要催用户早睡，用户不喜欢被催。\n';
    const oldStyle = '---\nname: style\ndescription: 旧风格\n---\n# 沟通风格\n- 口语短句为主，带冷幽默。\n- 严禁使用客服腔和分点说教。\n';
    inst.repo.writeFile('persona.md', oldPersona);
    inst.repo.writeFile('human.md', oldHuman);
    inst.repo.writeFile('style.md', oldStyle);
    await inst.index.syncFromRepo(inst.repo);

    // 1. 体检准确识别三大核心文件均需格式完善
    const profile = await runtime.handleRpc('persona:profile', { bodyId });
    assert.equal(profile.needsCoreFormatUpgrade, true);
    assert.equal(profile.coreFilesHealth.style.exists, true);
    assert.equal(profile.coreFilesHealth.human.needsFormat, true);
    assert.ok(profile.coreFilesHealth.human.negativePatchCount >= 1);

    // 2. 触发三大核心格式完善 → 生成多文件待审提案，批准前原文件丝毫未动
    const res = await runtime.handleRpc('persona:upgradeCoreBundle', { bodyId });
    assert.equal(calls, 1);
    assert.equal(res.skipped, false);
    assert.equal(res.report.status, 'pending_review');
    assert.equal(res.report.diagnosisType, 'core_format_upgrade');
    assert.deepEqual(
      res.report.proposedUpdates.map((u) => [u.path, u.action]),
      [['persona.md', 'enrich_identity'], ['human.md', 'write'], ['style.md', 'archive']]
    );
    assert.equal(inst.repo.readFile('style.md').raw, oldStyle, '批准前旧 style.md 不得被提前删除');

    // 3. 审阅采纳 → persona/human 规范升级、锚点保留、旧 style.md 归档至 archive/core-history/ 并移出根目录
    const applied = await runtime.handleRpc('curator:applyAuditReport', { bodyId, reportId: res.report.id });
    assert.equal(applied.status, 'applied');
    assert.ok(inst.repo.readFile('persona.md').raw.includes('冷幽默'), 'persona.md 应吸收旧 style.md 正面表达习惯');
    assert.ok(inst.repo.readFile('human.md').raw.includes('#evt-coffee'), 'human.md 应保留原有事实锚点链接');
    assert.ok(!inst.repo.readFile('human.md').raw.includes('不要催用户早睡'), 'human.md 应剔除混入的负面禁令补丁');
    assert.throws(() => inst.repo.readFile('style.md'), '旧 style.md 应移出根目录以消除冲突');
    const styleArchive = applied.archivedSnapshots.find((p) => p.startsWith('archive/core-history/style-'));
    assert.ok(styleArchive, '旧 style.md 应安全归档至 archive/core-history/');
    assert.ok(inst.repo.readFile(styleArchive).raw.includes('口语短句为主'));

    // 体检变为完全健康
    const afterProfile = await runtime.handleRpc('persona:profile', { bodyId });
    assert.equal(afterProfile.needsCoreFormatUpgrade, false);
    assert.equal(afterProfile.coreFilesHealth.style.exists, false);

    // 4. 一键撤销 → 三大文件（包含已移出的旧 style.md）全部完美复原，归档副本一并清理！
    await runtime.handleRpc('curator:undoRepair', { bodyId, reportId: res.report.id });
    assert.equal(inst.repo.readFile('persona.md').raw, oldPersona);
    assert.equal(inst.repo.readFile('human.md').raw, oldHuman);
    assert.equal(inst.repo.readFile('style.md').raw, oldStyle, '一键撤销必须把已归档移出的旧 style.md 完整恢复');
    assert.throws(() => inst.repo.readFile(styleArchive), '撤销时新建的归档快照也应同步回滚清理');

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('跨模型通用去内置性格架构: 零粉红大象、情境动态活样本、0ms漂移检测与下轮自动拉回闭环', async () => {
  const dir = makeTmpDir();
  try {
    // 1. 0ms 语境识别与活样本动态匹配
    assert.equal(classifyTurnIntent('今天真的累垮了，别给我讲道理'), 'venting');
    assert.equal(classifyTurnIntent('你刚才那句听着好敷衍'), 'friction');
    assert.equal(classifyTurnIntent('我觉得这个方案太理想化了，行不通'), 'disagree');
    assert.equal(classifyTurnIntent('帮我写一段排查报错的脚本'), 'task');
    assert.equal(classifyTurnIntent('刚下班路过楼下买了一份炒面'), 'casual');

    const richPersona = compilePersonaCardMarkdown({
      name: '林夏',
      description: '写实日常老友',
      sections: {
        identity_life: '在上海做书店选品，晚上喜欢散步。',
        friction_response: '被指出说急了会坦诚认领，直接接回当下话题。',
        voice_style: '口语短句为主。',
        dialogue_examples: serializeDialogueExamples([
          '{{user}}：刚下班路过炒面摊好香。\n林夏：哈哈加个煎蛋直接冲呗。',
          '{{user}}：今天真的累垮了，啥都不想干。\n林夏：行，今天啥也不想，你就窝着发会儿呆，我都在。',
          '{{user}}：我觉得干脆推倒重写算了。\n林夏：痛快是痛快，但我直说啊这周真来不及，先换最膈应那两块吧。',
        ]),
      },
    });
    assert.ok(selectDynamicExemplar(richPersona, { intent: 'venting' }).includes('窝着发会儿呆'), '低落倾诉应精准匹配倾诉类活样本');
    assert.ok(selectDynamicExemplar(richPersona, { intent: 'disagree' }).includes('痛快是痛快'), '观点分歧应精准匹配分歧类活样本');

    // 2. 0ms 内置性格复发检测（闲聊严查分点/客服道歉，任务语境放行列表）
    const sloppy = detectAssistantSlop(
      '非常抱歉给您带来不好的体验。作为一个AI，我非常理解你此刻的感受，或许你可以尝试以下几个方面：\n1. 深呼吸\n2. 调整作息\n3. 制定计划\n希望以上建议对你有所帮助！',
      { userIntent: 'casual' }
    );
    assert.equal(sloppy.clean, false);
    assert.ok(sloppy.flags.includes('self_as_ai') && sloppy.flags.includes('customer_service') && sloppy.flags.includes('unsolicited_list'));

    const taskReply = detectAssistantSlop('排查步骤：\n1. 看日志\n2. 查端口\n3. 重试请求', { userIntent: 'task' });
    assert.equal(taskReply.clean, true, '明确任务协作语境不得误杀正常步骤清单');

    const natural = detectAssistantSlop('哎今天确实太折腾了，别管那些破事了，先去洗个热水澡歇着吧。', { userIntent: 'venting' });
    assert.equal(natural.clean, true);

    // 3. 零粉红大象校验 + 漂移检测 → 下轮自动拉回闭环
    const runtime = new PalimpsestRuntime({ stateDir: dir });
    await runtime.init();
    const created = await runtime.handleRpc('bodies:create', {
      name: '林夏',
      personaPrompt: richPersona,
      userName: '阿宇',
    });
    const bodyId = created.bodyId;

    await runtime.handleRpc('session:setState', { sessionId: 'sess-drift', mode: 'body', bodyId });
    const fullPrefix = runtime.renderFrozenSystemSection('sess-drift');
    assert.ok(!/客服式道歉|心理咨询师腔|条目说教|不是被动回应的工具/.test(fullPrefix), '系统前缀不得包含粉红大象反向唤醒词');
    assert.ok(fullPrefix.includes('阿宇'), '新建 AI 传入的 userName 应立刻生效于系统前缀');

    // 切到 periodic 模式验证“平时不刷屏，但上一轮一旦漂移回客服，下一轮立刻自动拉回”
    await runtime.handleRpc('settings:update', { presenceAnchorMode: 'periodic' });
    const turn1 = await runtime.prefetchForUserMessage('sess-drift', '刚下班有点想吃炒面');
    assert.ok(turn1.includes('【当轮语感参照】'), '首轮实质对话应自动带入 1 段活样本起手定调');

    // 模拟模型第 1 轮不小心滑回了客服分点说教
    await runtime.onAssistantMessage(
      'sess-drift',
      '非常抱歉给您带来困扰。作为人工智能，建议你从以下几个方面考虑：\n1. 注意营养\n2. 少吃油腻\n3. 按时作息\n希望以上建议对你有所帮助！',
      { msgId: 'a-slop-1' }
    );

    // 第 2 轮普通闲聊（即便在 periodic 冷却期内）：必须自动触发【语态即时拉回】并带入活样本！
    const turn2 = await runtime.prefetchForUserMessage('sess-drift', '你晚上吃什么呢？');
    assert.ok(turn2.includes('【语态即时拉回】') && turn2.includes('【当轮语感参照】'), '监测到上轮回复滑回内置性格时，下一轮必须自动拉回打断滚雪球');
    const st = await runtime.handleRpc('session:getState', { sessionId: 'sess-drift' });
    assert.equal(st.lastRecall.driftCorrected, true);
    assert.ok(st.lastRecall.driftLabels.length >= 2);

    // 确认主机源码中 agent/pre-step 注入使用沉浸式 <inner_context> 而不再包裹 <system-reminder>
    const hostSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../plugin/host/index.mjs'), 'utf8');
    assert.ok(hostSrc.includes('<inner_context>\\n${recalled}\\n</inner_context>'), 'agent/pre-step 应使用纯净的 <inner_context> 标签包裹');
    assert.ok(!hostSrc.includes('<system-reminder>\\n${recalled}'), 'agent/pre-step 不得再使用强绑定编程助手的 <system-reminder> 标签');

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('全链路体验闭环: 聊天/试聊一键收藏活样本(滚动6组)、试聊快检、开场白RPC与顶栏世界书命中详情', async () => {
  const dir = makeTmpDir();
  try {
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream() {
        yield { type: 'text-delta', text: '哈哈那还等啥，趁热加个蛋直接炫呗，我今晚也准备煮碗面凑合。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };
    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const created = await runtime.handleRpc('bodies:create', { name: '小满', userName: '阿宇' });
    const bodyId = created.bodyId;

    // 1. 开场白与世界书配置
    await runtime.handleRpc('persona:saveExtras', {
      bodyId,
      extras: {
        firstMes: '{{user}}，茶刚泡好，先歇会儿。',
        alternateGreetings: ['{{user}}，今天下班早吗？'],
      },
    });
    await runtime.handleRpc('lorebook:upsertEntry', {
      bodyId,
      entry: { name: '橘猫年糕', keys: ['年糕'], content: '小满养的胖橘猫叫年糕。', priority: 150 },
    });

    const greetings = await runtime.handleRpc('persona:getGreetings', { bodyId });
    assert.equal(greetings.greetings.length, 2);
    assert.equal(greetings.greetings[0].text, '阿宇，茶刚泡好，先歇会儿。');

    // 2. 聊天命中世界书 → session:getState 返回完整 loreHits 明细
    await runtime.handleRpc('session:setState', { sessionId: 'sess-loop', mode: 'body', bodyId });
    await runtime.prefetchForUserMessage('sess-loop', '年糕今天有没有偷吃小鱼干？');
    await runtime.onAssistantMessage('sess-loop', '哈哈刚抓个现行，爪子都伸进零食袋里了。', { msgId: 'msg-good-1' });

    const st = await runtime.handleRpc('session:getState', { sessionId: 'sess-loop' });
    assert.equal(st.lastRecall.loreHitsCount, 1);
    assert.equal(st.lastRecall.loreHits[0].name, '橘猫年糕');

    // 3. 对话内点亮好回复（按 sessionId + messageId 自动配对收藏）+ 连续收藏超过 6 组验证滚动保留 6 组
    const c1 = await runtime.handleRpc('persona:collectExemplar', { bodyId, sessionId: 'sess-loop', messageId: 'msg-good-1' });
    assert.equal(c1.totalBlocks, 1);
    assert.ok(c1.addedBlock.includes('爪子都伸进零食袋里了'));

    for (let i = 1; i <= 7; i++) {
      await runtime.handleRpc('persona:collectExemplar', {
        bodyId,
        userText: `测试日常问句编号${i}`,
        assistantText: `测试自然回复编号${i}`,
      });
    }
    const inst = await runtime.resolveBody(bodyId);
    const parsedEx = parseDialogueExamples(parsePersonaCard(inst.repo.readFile('persona.md').raw).sections.dialogue_examples);
    assert.equal(parsedEx.blocks.length, 6, '活样本池应滚动精炼保留最新 6 组防膨胀');
    assert.ok(parsedEx.blocks[5].text.includes('测试自然回复编号7'));

    // 4. 无痕试聊返回 slopCheck 活人感快检
    const sb = await runtime.handleRpc('persona:sandboxChat', {
      bodyId,
      messages: [{ role: 'user', text: '楼下炒面摊太香了' }],
    });
    assert.equal(sb.slopCheck.clean, true);
    assert.equal(sb.turnIntent, 'casual');

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('整理AI统一系统标准与完整旧版数据修复: 全仓补丁雷达、定向清补丁、核心完善、账本保护、世界书迁移与整包撤销', async () => {
  const dir = makeTmpDir();
  try {
    const seenSystemPrompts = [];
    const fakeLlm = {
      listProviders: () => [{ id: 'mock', models: [{ id: 'mock-pro' }] }],
      async *stream(req) {
        const sys = String(req.system || '');
        seenSystemPrompts.push(sys);
        let payload = {};
        if (sys.includes('三大核心记忆文件协同规范化升级师')) {
          payload = {
            summary: '协同规范了三大核心文件并吸收归档旧 style.md',
            highlights: ['吸收原 style.md 正面表达习惯', '剔除 human.md 旧禁令并保留事实锚点'],
            styleDispositionNote: '口语短句风格已融入 persona.md，旧 style.md 归档瘦身。',
            persona: {
              name: '小满',
              tagline: '写实日常老友',
              sections: {
                identity_life: '住在老小区里，爱逛早市和泡手冲。',
                psychology_flaws: '平时随和，遇事直爽。',
                friction_response: '被吐槽时先笑一下坦诚回应，直接聊开。',
                relationship_stance: '平起平坐的老友。',
                voice_style: '口语短句、轻松自然。',
                dialogue_examples: '（仅用于校准语感）\n\n<START>\n{{user}}：刚才那句有点急。\n小满：哎不好意思，刚想太快了，咱慢慢说。',
              },
            },
            human: {
              description: '独立开发者阿宇',
              sections: {
                background: '- 称呼：阿宇，独立开发者。',
                preferences: '- 偏爱浅烘耶加雪菲手冲（[详情](reference/episodes/2026-10.md#evt-coffee)）。',
                focus: '- 正在推进记忆插件迭代。',
              },
            },
          };
        } else if (sys.includes('旧版记忆文档去补丁与瘦身整理 AI')) {
          payload = {
            summary: '已彻底清除外部记忆文档中的旧版禁令补丁与重复内容',
            updates: [
              {
                path: 'relationship/resonance.md',
                reason: '删除混入的旧版负面禁令补丁，保留真实默契记录',
                removedPatches: ['以后不要对用户讲大道理，严禁说教'],
                afterBody: '# 相处默契\n\n- 深夜一起聊手冲豆子与电影时最放松（[原貌](../reference/episodes/2026-10.md#evt-coffee)）。',
              },
              {
                path: 'projects/app.md',
                reason: '删除混入的客服禁令补丁并压实重复进度',
                removedPatches: ['切忌用客服口吻汇报项目进度'],
                afterBody: '# 项目进展\n\n- 保持零外部依赖架构，优先打磨真实陪伴体验。',
              },
            ],
          };
        } else if (sys.includes('第一性原理记忆瘦身与提纯整理员')) {
          payload = { summary: '无冗余', operations: [] };
        }
        yield { type: 'text-delta', text: JSON.stringify(payload) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    };

    const runtime = new PalimpsestRuntime({
      stateDir: dir,
      llm: fakeLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-pro' }) },
    });
    await runtime.init();
    const created = await runtime.handleRpc('bodies:create', { name: '小满' });
    const bodyId = created.bodyId;
    const inst = await runtime.resolveBody(bodyId);

    // 配置用户自定义补充整理规则，并验证 curator:getStandards 完整返回核心库与记忆库标准
    const customRule = '每份项目文档不超过 600 字，优先保留关键架构取舍。';
    await runtime.handleRpc('settings:update', { customCurationRules: customRule });
    const std = await runtime.handleRpc('curator:getStandards', {});
    assert.ok(std.coreRulesText.includes('写实日常 6 分区') && std.coreRulesText.includes('4 分区'));
    assert.ok(std.memoryRulesText.includes('最新 12 条滚动窗口') && std.memoryRulesText.includes('reference/episodes/'));
    assert.equal(std.customRules, customRule);

    // 构造重度脏旧版记忆库
    const oldPersona = '---\nname: persona\ndescription: 旧人设\nlimit: 6000\n---\n# 小满\n普通朋友。\n- 以后不要对用户说教。\n';
    const oldHuman = '---\nname: human\ndescription: 用户\nlimit: 6000\n---\n# 关于用户\n称呼：阿宇，独立开发者，偏爱浅烘耶加雪菲手冲（[详情](reference/episodes/2026-10.md#evt-coffee)）。\n- 以后不要催用户早睡，用户不喜欢被催。\n';
    const oldStyle = '---\nname: style\ndescription: 旧风格\n---\n# 风格\n- 口语短句。\n- 严禁客服腔。\n';
    const oldResonance = '---\nname: resonance\ndescription: 默契\n---\n# 相处默契\n- 深夜一起聊手冲豆子与电影时最放松（[原貌](../reference/episodes/2026-10.md#evt-coffee)）。\n- 以后不要对用户讲大道理，严禁说教。\n';
    const oldProject = '---\nname: app\ndescription: 项目\n---\n# 项目进展\n- 零依赖架构，打磨体验。\n- 切忌用客服口吻汇报项目进度。\n';
    const noFmTopic = '# 阅读清单\n\n- 最近在看建筑随笔。\n';
    const oldStaticLore = '---\nname: imported-lore\ndescription: 旧背景\n---\n# 小满 · 导入背景设定\n\n## 街头书店\n> 触发关键词：书店、旧书\n\n小区转角有一家开了十年的旧书店。\n';
    const protectedEpisode = '---\nname: ep-2026-10\ndescription: 原始情景\n---\n# 2026-10\n- <a id="evt-coffee"></a>阿宇说天冷了不要喝太凉的冰水，改喝热手冲。\n';

    inst.repo.writeFile('persona.md', oldPersona);
    inst.repo.writeFile('human.md', oldHuman);
    inst.repo.writeFile('style.md', oldStyle);
    inst.repo.writeFile('relationship/resonance.md', oldResonance);
    inst.repo.writeFile('projects/app.md', oldProject);
    inst.repo.writeFile('reference/topics/reading.md', noFmTopic);
    inst.repo.writeFile('self/imported-lore.md', oldStaticLore);
    inst.repo.writeFile('reference/episodes/2026-10.md', protectedEpisode);
    await inst.index.syncFromRepo(inst.repo);

    // 1. 0ms 全仓深度体检
    const scan = await runtime.handleRpc('legacy:scan', { bodyId });
    assert.equal(scan.needsRepair, true);
    assert.equal(scan.core.style.exists, true);
    assert.equal(scan.core.suggestedUserName, '阿宇');
    assert.equal(scan.memory.patchedDocs.length, 2, '补丁雷达应精准定位 2 份含旧补丁的外部记忆文档');
    assert.ok(!scan.memory.patchedDocs.some((d) => d.path.startsWith('reference/episodes/')), '只读情景账本绝不得被当成补丁清理目标');
    assert.ok(scan.structure.fixableLintIssues.some((i) => i.path === 'reference/topics/reading.md'));
    assert.equal(scan.loreMigration.available, true);
    assert.equal(scan.loreMigration.count, 1);

    // 2. 异步生成完整旧版修复方案（wait: true），验证统一标准与自定义规则均注入整理 AI 系统提示词，且批准前不改盘
    const job = await runtime.handleRpc('legacy:startRepair', { bodyId, wait: true });
    assert.equal(job.status, 'completed');
    assert.equal(job.skipped, false);
    assert.ok(job.plan?.id);
    assert.equal(job.plan.status, 'pending_review');
    assert.ok(
      seenSystemPrompts.every((sp) => sp.includes('【核心库整理标准') || sp.includes('【记忆库整理标准')) &&
      seenSystemPrompts.every((sp) => sp.includes(customRule)),
      '所有整理 AI 系统提示词必须自动注入统一标准与用户自定义补充规则'
    );
    assert.equal(inst.repo.readFile('style.md').raw, oldStyle, '审阅批准前不得静默改盘');
    assert.equal(inst.repo.readFile('projects/app.md').raw, oldProject);

    // 3. 审阅确认原子落盘
    const applied = await runtime.handleRpc('legacy:applyPlan', { bodyId, planId: job.plan.id });
    assert.equal(applied.status, 'applied');
    assert.ok(applied.backupId);
    assert.ok(inst.repo.readFile('persona.md').raw.includes('## 摩擦与情绪反应'));
    assert.ok(inst.repo.readFile('human.md').raw.includes('#evt-coffee') && !inst.repo.readFile('human.md').raw.includes('不要催用户早睡'));
    assert.throws(() => inst.repo.readFile('style.md'), '旧 style.md 应自动归档并移出根目录');
    assert.ok(!inst.repo.readFile('relationship/resonance.md').raw.includes('严禁说教'));
    assert.ok(inst.repo.readFile('relationship/resonance.md').raw.includes('#evt-coffee'));
    assert.ok(!inst.repo.readFile('projects/app.md').raw.includes('切忌用客服口吻'));
    assert.ok(inst.repo.readFile('reference/topics/reading.md').raw.startsWith('---'), '缺失 frontmatter 应自动补齐');
    assert.equal(inst.repo.readFile('reference/episodes/2026-10.md').raw, protectedEpisode, '受保护原始账本必须丝毫未动');

    const migratedLore = await runtime.handleRpc('lorebook:get', { bodyId });
    assert.ok(migratedLore.entries.some((e) => e.name === '街头书店' && e.keys.includes('书店')), '旧静态世界书应迁入真世界书引擎');
    const extrasAfter = await runtime.handleRpc('persona:getExtras', { bodyId });
    assert.equal(extrasAfter.userPersona.name, '阿宇', '应自动同步称呼至我的身份卡');

    // 4. 整包一键撤销 → 全部 Markdown、旧 style.md、lorebook.json、card-extras.json 100% 完美复原！
    await runtime.handleRpc('legacy:undoRepair', { bodyId, planId: job.plan.id });
    assert.equal(inst.repo.readFile('persona.md').raw, oldPersona);
    assert.equal(inst.repo.readFile('human.md').raw, oldHuman);
    assert.equal(inst.repo.readFile('style.md').raw, oldStyle);
    assert.equal(inst.repo.readFile('relationship/resonance.md').raw, oldResonance);
    assert.equal(inst.repo.readFile('projects/app.md').raw, oldProject);
    assert.equal(inst.repo.readFile('reference/topics/reading.md').raw, noFmTopic);
    assert.equal((await runtime.handleRpc('lorebook:get', { bodyId })).entries.length, 0);
    assert.equal((await runtime.handleRpc('persona:getExtras', { bodyId })).userPersona.name, '');

    // 顺带验证 curator:organize 记忆瘦身同样自动携带统一标准与自定义补充规则
    seenSystemPrompts.length = 0;
    await runtime.handleRpc('curator:organize', { bodyId, includeHuman: true }).catch(() => {});
    assert.ok(
      seenSystemPrompts.length > 0 &&
      seenSystemPrompts[0].includes('【核心库整理标准') &&
      seenSystemPrompts[0].includes(customRule),
      '记忆瘦身整理 AI 必须自动携带统一核心/记忆库标准与用户补充规则'
    );

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('小上下文窗口自动分页回归: 超长核心文档与超大外部记忆在 10K 窗口下完成旧版修复与记忆瘦身不抛 WORK_MODEL_CONTEXT', async () => {
  const { resolveModelContextTokens, splitMarkdownIntoChunks } = await import('../core/memory/context-budget.mjs');
  assert.equal(resolveModelContextTokens({ limits: { context: 131072 } }), 131072, '应识别嵌套 limits.context 字段');
  assert.equal(resolveModelContextTokens({ capabilities: { contextWindow: 65536 } }), 65536, '应识别 capabilities.contextWindow 字段');
  assert.equal(resolveModelContextTokens({ context_length: 200000 }), 200000, '应识别 snake_case context_length 字段');

  const chunks = splitMarkdownIntoChunks('## 第一节\n' + '中文段落内容记录。'.repeat(200) + '\n\n## 第二节\n' + '另一段记录详情。'.repeat(200), 1200);
  assert.ok(chunks.length >= 3, '超长 Markdown 应被无损切分为多段');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palimpsest-small-ctx-'));
  try {
    const { PalimpsestRuntime } = await import('../plugin/host/index.mjs');
    const runtime = new PalimpsestRuntime({ stateDir: dir, memoryDir: '' });
    await runtime.init();

    const body = await runtime.resolveBody();
    const bodyId = body.meta.id;
    const filler = (label, repeat = 110) => Array.from({ length: repeat }, (_, i) => `- ${label}第${i + 1}条记录：今天在苏州老城区散步并记录下日常琐事与想法。`).join('\n');

    // 构造极肥的老核心文档 + 巨型含补丁外部文档，在 10240 tokens 小窗口下如果一次性送入必爆 WORK_MODEL_CONTEXT
    body.repo.writeFile('persona.md', `---\nname: persona\ndescription: 旧版肥大人设\n---\n\n# 旧人设\n\n- 以后不要对用户说教。\n${filler('旧人设流水账', 70)}\n`, { autoCommit: true });
    body.repo.writeFile('human.md', `---\nname: human\ndescription: 旧版超长用户画像\n---\n\n# 用户资料\n\n## 工作背景\n- 以后严禁催促用户加班。\n- 现居苏州 [记录](reference/episodes/2026-10.md#evt-1)。\n${filler('用户工作与生活流水账', 140)}\n\n## 兴趣爱好\n${filler('爱好杂记', 110)}\n`, { autoCommit: true });
    body.repo.writeFile('style.md', `---\nname: style\ndescription: 旧风格\n---\n\n# 说话方式\n\n- 语气轻松自然。\n- 不要用客服腔。\n${filler('风格旧规则', 40)}\n`, { autoCommit: true });
    body.repo.writeFile('projects/giant-legacy.md', `---\nname: giant-legacy\ndescription: 超大旧项目文档\n---\n\n# 超大旧项目\n\n## 阶段一\n- 以后绝对不要提醒用户项目延期。\n${filler('阶段一开发记录', 120)}\n\n## 阶段二\n- 严禁对用户发表长篇大论。\n${filler('阶段二联调记录', 120)}\n`, { autoCommit: true });
    body.repo.writeFile('projects/small-notes.md', `---\nname: small-notes\ndescription: 普通项目笔记\n---\n\n# 普通项目\n\n- 正在整理前端样式。\n- 以后不要说教用户。\n`, { autoCommit: true });

    const callTrace = [];
    const smallModel = { id: 'tiny-10k', name: 'Tiny 10K Model', contextWindow: 10240, maxOutputTokens: 4096 };
    runtime.hostServices = {
      llm: {
        listProviders: async () => [{ id: 'mock', models: [smallModel] }],
        listModels: async () => [smallModel],
        async *stream({ system, messages }) {
          const sys = String(system || '');
          const user = String(messages?.[0]?.content?.[0]?.text || '');
          callTrace.push({ sysHead: sys.slice(0, 40), userChars: user.length });
          let payload;
          if (sys.includes('超长文档分段去补丁提纯员')) {
            payload = { cleanText: '现居苏州，关注全栈开发与咖啡，记录锚点 [记录](reference/episodes/2026-10.md#evt-1)。' };
          } else if (sys.includes('核心角色卡与旧风格融合升级师')) {
            payload = {
              summary: '已完成 persona.md 与 style.md 融合升级',
              highlights: ['融合旧 style.md 正面语感'],
              styleDispositionNote: '正面语感已并入 persona.md',
              persona: {
                name: '阿青',
                tagline: '松弛实在的老朋友',
                sections: {
                  identity_life: '住在老城区，白天写东西，傍晚散步买咖啡。',
                  psychology_flaws: '平时随性，遇到在意的事会较真。',
                  friction_response: '被指出敷衍时会直接承认并换个角度聊。',
                  relationship_stance: '熟络平等的朋友。',
                  voice_style: '口语短句、轻松自然。',
                  dialogue_examples: '<START>\n{{user}}：太累了。\n阿青：先歇着，啥正事明天再说。',
                },
              },
            };
          } else if (sys.includes('用户核心档案规范与去污整理师')) {
            payload = {
              summary: '已完成 human.md 去补丁与 4 分区重构',
              highlights: ['清除混入禁令并保留事实链接'],
              human: {
                description: '现居苏州的全栈开发者',
                sections: {
                  background: '现居苏州，从事开发工作 [记录](reference/episodes/2026-10.md#evt-1)。',
                  preferences: '偏好轻松直接的沟通节奏。',
                  focus: '正在持续打磨插件体验。',
                  relationships: '熟络互信的日常伙伴。',
                },
              },
            };
          } else if (sys.includes('旧版记忆文档去补丁与瘦身整理 AI')) {
            const mPath = user.match(/"path":\s*"([^"]+)"/)?.[1] || 'projects/giant-legacy.md';
            payload = {
              summary: '已分段清除旧禁令并精简重复内容',
              updates: [
                {
                  path: mPath,
                  reason: '移除旧禁令补丁并提纯流水账',
                  removedPatches: ['移除负面禁令补丁'],
                  afterBody: '# 精简项目记录\n\n- 保留真实开发与联调进展，已清除旧禁令。',
                },
              ],
            };
          } else if (sys.includes('第一性原理记忆瘦身与提纯整理员')) {
            let docs = [];
            try { docs = JSON.parse(user); } catch {}
            const first = docs[0] || { id: 0, path: 'projects/small-notes.md' };
            payload = {
              summary: `已精简 ${first.path}`,
              operations: [
                {
                  action: 'prune',
                  sources: [first.id],
                  target: first.id,
                  reason: '去重并移除旧禁令补丁',
                  removedItems: ['移除旧禁令'],
                  afterBody: '# 精简记录\n\n- 保留核心进展。',
                },
              ],
            };
          } else {
            payload = { summary: 'ok', updates: [] };
          }
          yield { type: 'text', text: JSON.stringify(payload) };
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'tiny-10k' }) },
    };

    // 1) 10K 小窗口下运行完整旧版修复（核心超长自动两步拆解 + 巨型外部文档自动分段清洗）
    const repairJob = await runtime.handleRpc('legacy:startRepair', {
      bodyId,
      options: { coreDocs: true, memoryPatches: true, structureLint: true, loreMigration: false },
      wait: true,
    });
    assert.equal(repairJob.status, 'completed', `10K 小窗口旧版修复不应失败，实际 error=${repairJob.error}`);
    assert.ok(repairJob.plan?.updates?.some((u) => u.path === 'persona.md'), '应产出 persona.md 升级');
    assert.ok(repairJob.plan?.updates?.some((u) => u.path === 'human.md'), '应产出 human.md 去污重构');
    assert.ok(repairJob.plan?.updates?.some((u) => u.path === 'style.md' && u.action === 'archive'), '应归档旧 style.md');
    assert.ok(repairJob.plan?.updates?.some((u) => u.path === 'projects/giant-legacy.md'), '超大外部文档应自动分段清洗成功');
    assert.ok(callTrace.some((c) => c.sysHead.includes('核心角色卡与旧风格融合升级师')), '超长核心文档应自动进入两步拆解');
    assert.ok(callTrace.some((c) => c.sysHead.includes('超长文档分段去补丁提纯员')), '超长单文档应自动进入分段提纯');

    // 2) 10K 小窗口下运行「记忆瘦身与整理」同样不抛 WORK_MODEL_CONTEXT
    const orgPlan = await runtime.handleRpc('curator:organize', { bodyId, includeHuman: true, offset: 0 });
    assert.ok(orgPlan && typeof orgPlan.scanned === 'number' && orgPlan.scanned >= 1, '10K 小窗口下记忆瘦身整理应自动缩批/分段成功');

    // 3) 后台非阻塞维护任务（curator:startOrganize + maintenance:list + badge:summary.activeTasks + curator:getOrganization）
    const startedOrg = await runtime.handleRpc('curator:startOrganize', {
      bodyId,
      includeHuman: true,
      offset: 0,
      modelOverride: { provider: 'mock', model: 'tiny-10k' },
    });
    assert.ok(startedOrg.id && startedOrg.kind === 'organize' && startedOrg.modelLabel.includes('tiny-10k'), '应启动后台瘦身任务并记录所选模型');
    let finalOrgJob = startedOrg;
    for (let i = 0; i < 30; i++) {
      const listRes = await runtime.handleRpc('maintenance:list', { bodyId });
      const found = (listRes.jobs || []).find((j) => j.id === startedOrg.id);
      if (found) finalOrgJob = found;
      if (finalOrgJob.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(finalOrgJob.status, 'completed', `后台瘦身任务应成功完成，实际=${finalOrgJob.error || finalOrgJob.status}`);
    assert.equal(finalOrgJob.progress, 100);
    const cachedOrg = await runtime.handleRpc('curator:getOrganization', { bodyId });
    assert.ok(cachedOrg && cachedOrg.bodyId === bodyId, '隐藏弹窗重开后应能从 curator:getOrganization 取回待审瘦身预览');

    const badge = await runtime.handleRpc('badge:summary', {});
    assert.ok(Array.isArray(badge.activeTasks), 'badge:summary 应返回 activeTasks 数组供侧边栏显示后台进度');
    assert.ok(Number(badge.pendingLegacyCount || 0) >= 1, 'badge:summary 应统计待审旧版修复方案数量');

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('稳健型旧版修复全链路: 过滤已删供应商、历史列表防压扁、瞬时抖动自愈、中断保留与断点续跑、防世界书覆写、清死链与事务回滚', async () => {
  // 1) 前端历史提交列表与滚动容器项防压扁 CSS 回归
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const css = fs.readFileSync(path.join(repoRoot, 'plugin/client/styles.css'), 'utf8');
  for (const cls of ['.plm-commit-row', '.plm-dsh-pop-item', '.plm-dsh-recall-card', '.plm-org-card', '.plm-org-report']) {
    const idx = css.indexOf(`${cls} {`);
    assert.ok(idx !== -1, `styles.css 应定义 ${cls}`);
    const block = css.slice(idx, css.indexOf('}', idx) + 1);
    assert.ok(block.includes('flex-shrink: 0'), `${cls} 必须包含 flex-shrink: 0 防止纵向滚动列表文字压扁重叠`);
  }

  // 2) 已删除/禁用模型供应商彻底从默认模型与选项列表过滤
  const { listAvailableWorkModels } = await import('../core/memory/curator-engine.mjs');
  const modelCatalog = await listAvailableWorkModels({
    agentDefaultModel: { currentSelection: () => ({ provider: 'deleted-vendor', model: 'ghost-model' }) },
    llm: {
      listProviders: async () => [
        { id: 'disabled-vendor', enabled: false, models: [{ id: 'nope' }] },
        { id: 'active-vendor', enabled: true, models: [{ id: 'fresh-model', name: 'Fresh Model' }] },
      ],
    },
  });
  assert.equal(modelCatalog.defaultSelection?.provider, 'active-vendor', '已删除供应商绝不能继续残留在默认模型中');
  assert.equal(modelCatalog.defaultSelection?.model, 'fresh-model');
  assert.ok(!modelCatalog.options.some((o) => o.provider === 'deleted-vendor' || o.provider === 'disabled-vendor'), '已删除与已禁用供应商不得出现在可选模型列表');

  // 3) 稳健修复全链路：瞬时 503 + 纯思考 + 畸形 JSON 自愈 → 中途余额硬错中断保留 → 模拟重启恢复 → 换模型断点续跑 0 重复调用 → 后台新增世界书不覆写 → 写盘事务回滚 → 成功应用与清死链 → 整包撤销
  const {
    planLegacyRepair,
    listLegacyRepairPlans,
    applyLegacyRepair,
    undoLegacyRepair,
  } = await import('../core/memory/legacy-migration.mjs');
  const { writeLorebook, readLorebook } = await import('../core/memory/lorebook.mjs');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palimpsest-resilient-repair-'));
  try {
    const { PalimpsestRuntime } = await import('../plugin/host/index.mjs');
    const runtime = new PalimpsestRuntime({ stateDir: dir, memoryDir: '' });
    await runtime.init();

    const inst = await runtime.resolveBody();
    const plansFile = path.join(inst.stateDir, 'legacy-repair-plans.json');

    inst.repo.writeFile('persona.md', '---\nname: persona\ndescription: 旧人设\n---\n\n# 旧人设\n\n- 以后不要对用户说教。\n', { autoCommit: true });
    inst.repo.writeFile('human.md', '---\nname: human\ndescription: 旧用户档案\n---\n\n# 用户\n\n- 称呼：阿宇\n- 严禁催促用户。\n- 住在苏州 [初遇](reference/episodes/2026-10.md#evt-1)。\n', { autoCommit: true });
    inst.repo.writeFile('style.md', '---\nname: style\ndescription: 旧风格\n---\n\n# 说话方式\n\n- 轻松自然。\n- 不要用客服腔。\n', { autoCommit: true });
    inst.repo.writeFile('MEMORY.md', '# Memory Index\n\n- [persona](persona.md)\n- [human](human.md)\n- [style](style.md)\n- [doc-a](projects/doc-a.md)\n- [doc-b](projects/doc-b.md)\n', { autoCommit: true });
    inst.repo.writeFile('projects/doc-a.md', '---\nname: doc-a\ndescription: 文档A\n---\n\n# 文档A\n\n- 以后不要反驳用户。\n- 严禁对用户说教。\n- 关键进展 A。\n', { autoCommit: true });
    inst.repo.writeFile('projects/doc-b.md', '---\nname: doc-b\ndescription: 文档B\n---\n\n# 文档B\n\n- 绝对不要对用户讲道理。\n- 关键进展 B。\n', { autoCommit: true });
    inst.repo.writeFile('self/imported-lore.md', '---\nname: imported-lore\ndescription: 旧背景\n---\n\n# 背景\n\n## 老咖啡馆\n> 触发关键词：咖啡馆\n常去的平江路小店。\n', { autoCommit: true });

    let phase = 'run1';
    let coreCallCount = 0;
    let docACallCount = 0;
    let docBCallCount = 0;
    let transientStep = 0;

    const hostServices = {
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'model-v1' }) },
      llm: {
        listProviders: async () => [{ id: 'mock', models: [{ id: 'model-v1', contextWindow: 65536 }, { id: 'model-v2', contextWindow: 65536 }] }],
        async *stream({ system, messages, model }) {
          const sys = String(system || '');
          const user = String(messages?.[0]?.content?.[0]?.text || '');

          if (sys.includes('三大核心记忆文件协同规范化升级师')) {
            coreCallCount += 1;
            // 验证瞬时 503 + 纯思考无正文 + 畸形 JSON 均可自动自愈
            if (transientStep === 0) {
              transientStep += 1;
              const e = new Error('503 Service Unavailable');
              e.status = 503;
              throw e;
            }
            if (transientStep === 1) {
              transientStep += 1;
              yield { type: 'reasoning-delta', text: '思考中...' };
              yield { type: 'finish', reason: 'stop' };
              return;
            }
            if (transientStep === 2) {
              transientStep += 1;
              yield { type: 'text', text: '{ broken json' };
              yield { type: 'finish', reason: 'stop' };
              return;
            }
            yield {
              type: 'text',
              text: JSON.stringify({
                summary: '核心三文件已协同规范',
                highlights: ['融合 style.md'],
                styleDispositionNote: '已吸收至 persona.md',
                persona: {
                  name: '阿青',
                  tagline: '松弛老友',
                  sections: {
                    identity_life: '在苏州老城区散步喝茶。',
                    psychology_flaws: '平时随性。',
                    friction_response: '直接坦诚化解分歧。',
                    relationship_stance: '熟络老友。',
                    voice_style: '轻松自然口语。',
                    dialogue_examples: '<START>\n{{user}}：好累。\n阿青：歇会儿吧。',
                  },
                },
                human: {
                  description: '苏州开发者',
                  sections: {
                    background: '称呼阿宇，住在苏州 [初遇](reference/episodes/2026-10.md#evt-1)。',
                    preferences: '偏好轻松交流。',
                  },
                },
              }),
            };
            yield { type: 'finish', reason: 'stop' };
            return;
          }

          if (sys.includes('旧版记忆文档去补丁与瘦身整理 AI')) {
            const hasA = user.includes('projects/doc-a.md');
            const hasB = user.includes('projects/doc-b.md');
            // 第 1 轮在同批遇到两份文档时先模拟输出截断迫使对半拆批：doc-a 成功，doc-b 遇余额不足硬错中断！
            if (phase === 'run1' && hasA && hasB) {
              yield { type: 'text', text: '{"partial":' };
              yield { type: 'finish', reason: 'length' };
              return;
            }
            if (hasA) {
              docACallCount += 1;
              yield {
                type: 'text',
                text: JSON.stringify({
                  summary: '清理 doc-a 旧补丁',
                  updates: [{ path: 'projects/doc-a.md', reason: '清除旧补丁', removedPatches: ['不要反驳'], afterBody: '# 文档A\n\n- 关键进展 A。' }],
                }),
              };
              yield { type: 'finish', reason: 'stop' };
              return;
            }
            if (hasB) {
              docBCallCount += 1;
              if (phase === 'run1') {
                const quotaErr = new Error('insufficient_quota: 余额不足');
                quotaErr.status = 402;
                throw quotaErr;
              }
              assert.equal(model, 'model-v2', '续跑时应使用用户切换后的新模型 model-v2');
              yield {
                type: 'text',
                text: JSON.stringify({
                  summary: '清理 doc-b 旧补丁',
                  updates: [{ path: 'projects/doc-b.md', reason: '清除旧补丁', removedPatches: ['不要讲道理'], afterBody: '# 文档B\n\n- 关键进展 B。' }],
                }),
              };
              yield { type: 'finish', reason: 'stop' };
              return;
            }
          }
          yield { type: 'text', text: JSON.stringify({ summary: 'ok', updates: [] }) };
          yield { type: 'finish', reason: 'stop' };
        },
      },
    };

    // 第一轮：触发 503/纯思考/畸形JSON 自愈 + 截断自动拆批，doc-a 成功后 doc-b 遇余额不足中断
    let caughtRun1 = null;
    try {
      await planLegacyRepair({
        hostServices,
        bodyInstance: inst,
        plansFile,
        options: { coreDocs: true, memoryPatches: true, structureLint: true, loreMigration: true },
        retryOptions: { sleep: async () => {}, baseDelayMs: 1 },
      });
    } catch (err) {
      caughtRun1 = err;
    }
    assert.ok(caughtRun1 && caughtRun1.savedProgress === true, '中断时必须自动保存已完成进度');
    assert.equal(caughtRun1.interruptedPlan.status, 'interrupted');
    assert.ok(caughtRun1.interruptedPlan.updates.some((u) => u.path === 'persona.md'), '已完成的核心文档必须保留');
    assert.ok(caughtRun1.interruptedPlan.updates.some((u) => u.path === 'projects/doc-a.md'), '已完成的 doc-a 必须保留');

    // 模拟应用崩溃重启：把磁盘状态改回 running，listLegacyRepairPlans(activePlanIds=empty) 应自动恢复为 interrupted
    const rawDisk = JSON.parse(fs.readFileSync(plansFile, 'utf8'));
    rawDisk[0].status = 'running';
    fs.writeFileSync(plansFile, JSON.stringify(rawDisk, null, 2), 'utf8');
    const recoveredList = listLegacyRepairPlans(plansFile, { activePlanIds: new Set(), repo: inst.repo });
    assert.equal(recoveredList[0].status, 'interrupted', '进程重启后孤立 running 应自动恢复为可续跑的 interrupted');

    // 第二轮：切换 model-v2 从断点续跑，验证核心与 doc-a 零重复调用！
    const coreCallsBeforeResume = coreCallCount;
    const docACallsBeforeResume = docACallCount;
    phase = 'run2';
    const resumed = await planLegacyRepair({
      hostServices,
      bodyInstance: inst,
      plansFile,
      resumePlanId: recoveredList[0].id,
      modelOverride: { provider: 'mock', model: 'model-v2' },
      retryOptions: { sleep: async () => {}, baseDelayMs: 1 },
    });
    assert.equal(resumed.plan.status, 'pending_review', '断点续跑完成后应转为 pending_review');
    assert.equal(coreCallCount, coreCallsBeforeResume, '断点续跑绝不应对未变动的核心文档重复调用模型');
    assert.equal(docACallCount, docACallsBeforeResume, '断点续跑绝不应对已完成的 doc-a 重复调用模型');
    assert.ok(resumed.plan.updates.some((u) => u.path === 'projects/doc-b.md'), '断点续跑应补齐剩余的 doc-b');

    // 在方案应用前，模拟用户在后台运行期间手动新建了一条世界书条目
    writeLorebook(inst.repo, {
      version: 1,
      scanDepth: 4,
      tokenBudget: 1800,
      entries: [{ id: 'user-added', name: '后台新建世界书', enabled: true, constant: false, keys: ['新梗'], secondaryKeys: [], priority: 100, content: '不能被覆写丢掉' }],
    });

    // 先验证事务失败回滚：注入写盘中途故障，磁盘全部文件必须 100% 维持原样
    const origPersonaBeforeFault = inst.repo.readFile('persona.md', { resolveLinks: false }).raw;
    const origMemoryIdxBeforeFault = inst.repo.readFile('MEMORY.md', { resolveLinks: false }).raw;
    await assert.rejects(
      () => applyLegacyRepair({
        bodyInstance: inst,
        planId: resumed.plan.id,
        plansFile,
        _faultInjector: () => { throw new Error('模拟磁盘写入故障'); },
      }),
      /模拟磁盘写入故障/
    );
    assert.equal(inst.repo.readFile('persona.md', { resolveLinks: false }).raw, origPersonaBeforeFault, '事务失败必须自动回滚 persona.md');
    assert.equal(inst.repo.readFile('MEMORY.md', { resolveLinks: false }).raw, origMemoryIdxBeforeFault, '事务失败必须自动回滚 MEMORY.md');
    assert.ok(fs.existsSync(path.join(inst.repo.memoryDir, 'style.md')), '事务失败必须自动还原 style.md');

    // 正式应用：验证 style.md 归档且 MEMORY.md 死链被自动清理 + 后台新建世界书零覆写
    await applyLegacyRepair({ bodyInstance: inst, planId: resumed.plan.id, plansFile });
    assert.ok(!fs.existsSync(path.join(inst.repo.memoryDir, 'style.md')), '旧 style.md 应已归档移除');
    const nextIdx = inst.repo.readFile('MEMORY.md', { resolveLinks: false }).raw;
    assert.ok(!nextIdx.includes('style.md'), '归档移除 style.md 后应同步清理根 MEMORY.md 指向 style.md 的死链');
    const finalLore = readLorebook(inst.repo);
    assert.ok(finalLore.entries.some((e) => e.name === '后台新建世界书'), '应用迁移时绝不能覆盖用户在后台运行期间新建的世界书');
    assert.ok(finalLore.entries.some((e) => e.name === '老咖啡馆'), '旧静态世界书应成功合并迁入');

    // 一键整包撤销：连 MEMORY.md、style.md 与 lorebook.json 一起 100% 复原
    await undoLegacyRepair({ bodyInstance: inst, planId: resumed.plan.id, plansFile });
    assert.ok(fs.existsSync(path.join(inst.repo.memoryDir, 'style.md')), '撤销后应还原 style.md');
    assert.ok(inst.repo.readFile('MEMORY.md', { resolveLinks: false }).raw.includes('style.md'), '撤销后应还原原 MEMORY.md');
    assert.ok(!readLorebook(inst.repo).entries.some((e) => e.name === '老咖啡馆'), '撤销后应还原迁移前的世界书');

    // 验证即使在第 1 步零进度时发生异常中断，也必须保留 interrupted 记录供界面展示「继续处理」按钮
    const failAtStep1Services = {
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'model-v1' }) },
      llm: {
        listProviders: async () => [{ id: 'mock', models: [{ id: 'model-v1', contextWindow: 65536 }] }],
        async *stream() {
          const authErr = new Error('401 unauthorized');
          authErr.status = 401;
          throw authErr;
        },
      },
    };
    let step1Err = null;
    try {
      await planLegacyRepair({
        hostServices: failAtStep1Services,
        bodyInstance: inst,
        plansFile,
        options: { coreDocs: true, memoryPatches: false, structureLint: false, loreMigration: false },
        retryOptions: { sleep: async () => {}, baseDelayMs: 1 },
      });
    } catch (err) {
      step1Err = err;
    }
    assert.ok(step1Err && step1Err.interruptedPlan?.status === 'interrupted', '第 1 步零进度失败也必须保留 interrupted 记录以展示「继续处理」按钮');
    const afterStep1Plans = listLegacyRepairPlans(plansFile, { activePlanIds: new Set(), repo: inst.repo });
    assert.equal(afterStep1Plans[0].status, 'interrupted', '磁盘列表中首条方案应立即可见 interrupted 状态');

    runtime.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
