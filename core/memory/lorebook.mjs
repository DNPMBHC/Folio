/**
 * Palimpsest 确定性世界书引擎（World Info / Lorebook）
 *
 * 设计原则（第一性原理 + KISS）：
 * 1. 0ms 确定性关键词触发：聊到特定人物、共同梗、背景设定或敏感默契时必然命中，不聊时 0 Token 占用。
 * 2. 常驻条目（constant）进入顶部稳定前缀（保持 KV Prefix Cache），按需命中条目进入近端动态层。
 * 3. 完整兼容 SillyTavern World Info JSON 与角色卡内嵌 character_book（含主/次关键词 AND、正则、大小写、优先级、预算）。
 * 4. 零外部运行时依赖，落盘为记忆仓根目录 `lorebook.json`，天然纳入 Git 版本回滚与备份包。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderIdentityMacros } from './persona-card.mjs';

export const LOREBOOK_PATH = 'lorebook.json';

export const DEFAULT_LOREBOOK = Object.freeze({
  version: 1,
  scanDepth: 4,
  tokenBudget: 1800,
  entries: [],
});

export function estimateLoreTokens(text = '') {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e80) cjk++;
  }
  const rest = s.length - cjk;
  return Math.ceil(cjk * 0.7 + rest * 0.3);
}

function normalizeKeyList(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((k) => String(k ?? '').trim()).filter(Boolean))];
  }
  if (typeof raw === 'string') {
    return [...new Set(raw.split(/[,，\n]/).map((k) => k.trim()).filter(Boolean))];
  }
  return [];
}

export function normalizeLoreEntry(raw = {}, fallbackIndex = 0) {
  const id = String(raw.id || '').trim() || `lore-${Date.now()}-${crypto.randomBytes(2).toString('hex')}-${fallbackIndex}`;
  const keys = normalizeKeyList(raw.keys ?? raw.key);
  const secondaryKeys = normalizeKeyList(raw.secondaryKeys ?? raw.secondary_keys ?? raw.keysecondary);
  const name = String(raw.name || raw.comment || keys[0] || `设定条目 ${fallbackIndex + 1}`).trim();
  const content = String(raw.content || '').replace(/\r\n/g, '\n').trim();
  const priorityNum = Number(raw.priority ?? raw.insertion_order ?? raw.order ?? 100);
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : raw.disable !== undefined ? !Boolean(raw.disable) : true;
  return {
    id,
    name,
    enabled,
    constant: Boolean(raw.constant),
    selective: Boolean(raw.selective) && secondaryKeys.length > 0,
    keys,
    secondaryKeys,
    caseSensitive: Boolean(raw.caseSensitive ?? raw.case_sensitive),
    useRegex: Boolean(raw.useRegex ?? raw.use_regex),
    priority: Number.isFinite(priorityNum) ? Math.max(0, Math.min(9999, Math.round(priorityNum))) : 100,
    content,
  };
}

export function normalizeLorebook(raw = {}) {
  const scanDepth = Number(raw?.scanDepth ?? raw?.scan_depth ?? DEFAULT_LOREBOOK.scanDepth);
  const tokenBudget = Number(raw?.tokenBudget ?? raw?.token_budget ?? DEFAULT_LOREBOOK.tokenBudget);
  const rawEntries = Array.isArray(raw?.entries)
    ? raw.entries
    : raw?.entries && typeof raw.entries === 'object'
      ? Object.values(raw.entries)
      : [];
  const entries = rawEntries
    .filter((e) => e && typeof e === 'object')
    .map((e, idx) => normalizeLoreEntry(e, idx));
  return {
    version: 1,
    scanDepth: Number.isFinite(scanDepth) ? Math.max(1, Math.min(20, Math.round(scanDepth))) : DEFAULT_LOREBOOK.scanDepth,
    tokenBudget: Number.isFinite(tokenBudget) ? Math.max(200, Math.min(12000, Math.round(tokenBudget))) : DEFAULT_LOREBOOK.tokenBudget,
    entries,
  };
}

export function readLorebook(repo) {
  if (!repo?.memoryDir) return normalizeLorebook(DEFAULT_LOREBOOK);
  const abs = path.join(repo.memoryDir, LOREBOOK_PATH);
  if (!fs.existsSync(abs)) return normalizeLorebook(DEFAULT_LOREBOOK);
  try {
    return normalizeLorebook(JSON.parse(fs.readFileSync(abs, 'utf8')));
  } catch {
    return normalizeLorebook(DEFAULT_LOREBOOK);
  }
}

export function writeLorebook(repo, book, { commitMessage = 'chore: 更新世界书配置' } = {}) {
  if (!repo?.memoryDir) throw new Error('无效的记忆仓库');
  const normalized = normalizeLorebook(book);
  const abs = path.join(repo.memoryDir, LOREBOOK_PATH);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  if (typeof repo.commitPath === 'function') {
    try {
      repo.commitPath(LOREBOOK_PATH, commitMessage);
    } catch {
      // ignore git commit edge cases in non-git tests
    }
  }
  return normalized;
}

export function upsertLoreEntry(repo, entryInput) {
  const book = readLorebook(repo);
  const entry = normalizeLoreEntry(entryInput, book.entries.length);
  if (!entry.content) {
    throw new Error('世界书条目内容不能为空');
  }
  if (!entry.constant && entry.keys.length === 0) {
    throw new Error('非常驻条目至少需要填写一个触发关键词');
  }
  const idx = book.entries.findIndex((e) => e.id === entry.id);
  if (idx >= 0) book.entries[idx] = entry;
  else book.entries.push(entry);
  return {
    entry,
    lorebook: writeLorebook(repo, book, { commitMessage: `feat(lorebook): 保存条目 ${entry.name}` }),
  };
}

export function deleteLoreEntry(repo, entryId) {
  const book = readLorebook(repo);
  const before = book.entries.length;
  book.entries = book.entries.filter((e) => e.id !== String(entryId || ''));
  if (book.entries.length === before) {
    return { deleted: false, lorebook: book };
  }
  return {
    deleted: true,
    lorebook: writeLorebook(repo, book, { commitMessage: `chore(lorebook): 删除条目 ${entryId}` }),
  };
}

function matchSingleKey(haystack, haystackLower, rawKey, { caseSensitive = false, useRegex = false } = {}) {
  const key = String(rawKey || '').trim();
  if (!key) return false;
  // 支持酒馆习惯的 /pattern/flags 写法，即使未勾选全局 useRegex 也能工作
  const slashRegex = key.match(/^\/(.+)\/([gimsuy]*)$/);
  if (useRegex || slashRegex) {
    try {
      const pattern = slashRegex ? slashRegex[1] : key;
      const flags = slashRegex
        ? slashRegex[2].replace(/g/g, '')
        : caseSensitive
          ? ''
          : 'i';
      return new RegExp(pattern, flags).test(haystack);
    } catch {
      return false;
    }
  }
  return caseSensitive ? haystack.includes(key) : haystackLower.includes(key.toLowerCase());
}

/**
 * 确定性扫描触发世界书：
 * - constantEntries：启用的常驻条目（进入顶部稳定前缀）
 * - matchedEntries：近 N 轮命中关键词的条目（按 priority 降序在 tokenBudget 内截断，进入动态层）
 */
export function evaluateLorebook(bookInput, recentTexts = [], { macros = null } = {}) {
  const book = normalizeLorebook(bookInput);
  const enabledEntries = book.entries.filter((e) => e.enabled && e.content);

  const renderContent = (text) => (macros ? renderIdentityMacros(text, macros) : text);

  const constantEntries = enabledEntries
    .filter((e) => e.constant)
    .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))
    .map((e) => {
      const rendered = renderContent(e.content);
      return {
        ...e,
        renderedContent: rendered,
        matchedKeys: ['常驻'],
        tokens: estimateLoreTokens(rendered),
      };
    });

  const windowTexts = (Array.isArray(recentTexts) ? recentTexts : [recentTexts])
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .slice(-book.scanDepth);
  const haystack = windowTexts.join('\n');
  const haystackLower = haystack.toLowerCase();

  const candidates = [];
  if (haystack) {
    for (const e of enabledEntries) {
      if (e.constant || e.keys.length === 0) continue;
      const hitPrimary = e.keys.filter((k) => matchSingleKey(haystack, haystackLower, k, e));
      if (hitPrimary.length === 0) continue;
      let hitSecondary = [];
      if (e.selective && e.secondaryKeys.length > 0) {
        hitSecondary = e.secondaryKeys.filter((k) => matchSingleKey(haystack, haystackLower, k, e));
        if (hitSecondary.length === 0) continue;
      }
      const rendered = renderContent(e.content);
      candidates.push({
        ...e,
        renderedContent: rendered,
        matchedKeys: [...hitPrimary, ...hitSecondary],
        tokens: estimateLoreTokens(rendered),
      });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));

  const matchedEntries = [];
  const droppedByBudget = [];
  let usedTokens = 0;
  for (const item of candidates) {
    if (matchedEntries.length > 0 && usedTokens + item.tokens > book.tokenBudget) {
      droppedByBudget.push(item);
      continue;
    }
    usedTokens += item.tokens;
    matchedEntries.push(item);
  }

  return {
    scanDepth: book.scanDepth,
    tokenBudget: book.tokenBudget,
    constantEntries,
    matchedEntries,
    droppedByBudget,
    totalDynamicTokens: usedTokens,
    totalConstantTokens: constantEntries.reduce((s, e) => s + e.tokens, 0),
    scannedTurns: windowTexts.length,
  };
}

/**
 * 将命中世界书格式化为近端动态注入块
 */
export function formatMatchedLoreBlock(matchedEntries = []) {
  if (!Array.isArray(matchedEntries) || matchedEntries.length === 0) return '';
  const body = matchedEntries
    .map((e) => `### ${e.name}\n${e.renderedContent || e.content}`)
    .join('\n\n');
  return [
    '<world_info>',
    '以下是本轮话题自然触发的专属背景设定（已内化为你的认知常识，自然融入接话，不要生硬背诵）：',
    body,
    '</world_info>',
  ].join('\n');
}

/**
 * 导入独立 SillyTavern World Info JSON 或角色卡内嵌 character_book
 */
export function importSillyTavernWorldInfo(input, { existingBook = null, mode = 'merge' } = {}) {
  let obj = input;
  if (typeof input === 'string') {
    obj = JSON.parse(input.trim());
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('未能解析有效的 SillyTavern 世界书 JSON');
  }

  const sourceBook = obj.character_book || obj.data?.character_book || obj;
  const rawEntries = Array.isArray(sourceBook.entries)
    ? sourceBook.entries
    : sourceBook.entries && typeof sourceBook.entries === 'object'
      ? Object.values(sourceBook.entries)
      : Array.isArray(obj)
        ? obj
        : [];

  const parsedEntries = rawEntries
    .filter((e) => e && typeof e === 'object' && String(e.content || '').trim())
    .map((e, idx) => {
      const normalized = normalizeLoreEntry(
        {
          id: e.id || (e.uid !== undefined ? `st-${e.uid}` : ''),
          name: e.name || e.comment || '',
          enabled: e.enabled !== undefined ? e.enabled : e.disable !== undefined ? !e.disable : true,
          constant: Boolean(e.constant),
          selective: Boolean(e.selective),
          keys: e.keys ?? e.key,
          secondaryKeys: e.secondary_keys ?? e.keysecondary ?? e.secondaryKeys,
          caseSensitive: Boolean(e.case_sensitive ?? e.caseSensitive),
          useRegex: Boolean(e.use_regex ?? e.useRegex),
          priority: e.priority ?? e.insertion_order ?? e.order ?? 100,
          content: String(e.content || '')
            .replace(/<BOT>/gi, '{{char}}')
            .replace(/<USER>/gi, '{{user}}')
            .trim(),
        },
        idx
      );
      return normalized;
    });

  if (parsedEntries.length === 0) {
    throw new Error('该世界书文件中不包含任何有效内容条目');
  }

  const base = mode === 'replace' || !existingBook ? normalizeLorebook(DEFAULT_LOREBOOK) : normalizeLorebook(existingBook);
  const byNameAndKeys = new Map(base.entries.map((e, idx) => [`${e.name}::${e.keys.join('|')}`, idx]));
  let added = 0;
  let updated = 0;

  for (const item of parsedEntries) {
    const sig = `${item.name}::${item.keys.join('|')}`;
    if (byNameAndKeys.has(sig)) {
      const idx = byNameAndKeys.get(sig);
      base.entries[idx] = { ...item, id: base.entries[idx].id };
      updated += 1;
    } else {
      base.entries.push(item);
      byNameAndKeys.set(sig, base.entries.length - 1);
      added += 1;
    }
  }

  return {
    lorebook: base,
    importedCount: parsedEntries.length,
    added,
    updated,
  };
}

/**
 * 导出标准 SillyTavern World Info JSON（同时适用于独立导入与角色卡 character_book 内嵌）
 */
export function exportSillyTavernWorldInfo(bookInput, { name = 'Palimpsest World Info' } = {}) {
  const book = normalizeLorebook(bookInput);
  const entries = {};
  book.entries.forEach((e, idx) => {
    entries[String(idx)] = {
      uid: idx,
      key: e.keys,
      keys: e.keys,
      keysecondary: e.secondaryKeys,
      secondary_keys: e.secondaryKeys,
      comment: e.name,
      name: e.name,
      content: e.content,
      constant: e.constant,
      selective: e.selective,
      order: e.priority,
      insertion_order: e.priority,
      priority: e.priority,
      enabled: e.enabled,
      disable: !e.enabled,
      case_sensitive: e.caseSensitive,
      use_regex: e.useRegex,
      position: 0,
      extensions: { palimpsest_id: e.id },
    };
  });
  return {
    name,
    scan_depth: book.scanDepth,
    token_budget: book.tokenBudget,
    entries,
  };
}
