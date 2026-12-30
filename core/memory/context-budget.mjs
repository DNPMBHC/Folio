/** Conservative estimates until the host exposes a tokenizer. */
export function estimateTextTokens(text = '') {
  let tokens = 0;
  for (const ch of String(text)) tokens += ch.codePointAt(0) <= 0x7f ? 0.34 : 1.5;
  return Math.ceil(tokens);
}

function pickPositiveNumber(candidates = [], fallback) {
  for (const v of candidates) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return fallback;
}

export function resolveModelContextTokens(model = null) {
  return pickPositiveNumber([
    model?.contextWindow,
    model?.contextLength,
    model?.maxInputTokens,
    model?.context_window,
    model?.context_length,
    model?.max_context_tokens,
    model?.maxContextTokens,
    model?.limits?.context,
    model?.limits?.contextWindow,
    model?.limits?.contextLength,
    model?.limits?.maxInputTokens,
    model?.capabilities?.contextWindow,
    model?.capabilities?.contextLength,
    model?.capabilities?.maxInputTokens,
  ], 32768);
}

export function resolveModelOutputLimit(model = null) {
  return pickPositiveNumber([
    model?.maxOutputTokens,
    model?.maxTokens,
    model?.max_output_tokens,
    model?.limits?.output,
    model?.limits?.maxOutputTokens,
    model?.capabilities?.maxOutputTokens,
  ], 16384);
}

export function getWorkBudget(model = null, requestedOutput = 8192, inputText = '') {
  const contextTokens = resolveModelContextTokens(model);
  const outputLimit = resolveModelOutputLimit(model);
  const safetyTokens = Math.max(1024, Math.ceil(contextTokens * 0.05));
  const outputTokens = Math.min(Math.max(256, requestedOutput), outputLimit);
  const inputTokens = estimateTextTokens(inputText) + 128;
  const availableOutput = Math.floor(contextTokens - safetyTokens - inputTokens);
  return {
    contextTokens, safetyTokens, inputTokens,
    outputTokens: Math.max(0, Math.min(outputTokens, availableOutput)),
    inputBudget: Math.max(0, contextTokens - safetyTokens - outputTokens),
  };
}

/**
 * 结合当前工作模型真实窗口、系统提示词和预期输出，计算安全的用户提示词字符预算。
 * 按中文最保守估算（1.5 token/字）换算，确保常规中文输入不会撞上本地硬拦截。
 */
export function getSafeInputCharBudget(
  model = null,
  systemPrompt = '',
  requestedOutput = 6144,
  { reserveTokens = 640, minChars = 1200, maxChars = 60000 } = {}
) {
  const contextTokens = resolveModelContextTokens(model);
  // 防止小窗口模型（如 8K）被高 requestedOutput 吃掉全部输入预算
  const cappedOutput = Math.min(Math.max(512, requestedOutput), Math.max(512, Math.floor(contextTokens * 0.35)));
  const budget = getWorkBudget(model, cappedOutput);
  const sysTokens = estimateTextTokens(systemPrompt);
  const availableInputTokens = Math.max(0, budget.inputBudget - sysTokens - reserveTokens);
  const chars = Math.floor(availableInputTokens / 1.55);
  return {
    contextTokens,
    effectiveMaxTokens: Math.max(512, Math.min(requestedOutput, budget.outputTokens || cappedOutput)),
    availableInputTokens,
    maxInputChars: Math.max(minChars, Math.min(maxChars, chars)),
  };
}

/**
 * 将超长 Markdown 正文按二级/三级标题与段落无损切分为多段（每段 <= maxChunkChars），便于分页清洗再拼回。
 */
export function splitMarkdownIntoChunks(text = '', maxChunkChars = 4000) {
  const src = String(text || '').replace(/\r\n/g, '\n').trim();
  const limit = Math.max(600, Math.floor(Number(maxChunkChars) || 4000));
  if (!src || src.length <= limit) return src ? [src] : [];

  // 先按二级/三级标题切大块，保持语义完整
  const sections = src.split(/(?=^#{2,3}\s+)/m).map((s) => s.trim()).filter(Boolean);
  const atomicBlocks = [];
  for (const sec of sections) {
    if (sec.length <= limit) {
      atomicBlocks.push(sec);
      continue;
    }
    const paras = sec.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    for (const para of paras) {
      if (para.length <= limit) {
        atomicBlocks.push(para);
        continue;
      }
      const lines = para.split('\n');
      let buf = '';
      for (const line of lines) {
        if (line.length > limit) {
          if (buf) {
            atomicBlocks.push(buf);
            buf = '';
          }
          for (let i = 0; i < line.length; i += limit) {
            atomicBlocks.push(line.slice(i, i + limit));
          }
          continue;
        }
        if (buf && buf.length + 1 + line.length > limit) {
          atomicBlocks.push(buf);
          buf = line;
        } else {
          buf = buf ? `${buf}\n${line}` : line;
        }
      }
      if (buf) atomicBlocks.push(buf);
    }
  }

  const chunks = [];
  let current = '';
  for (const blk of atomicBlocks) {
    if (current && current.length + 2 + blk.length > limit) {
      chunks.push(current);
      current = blk;
    } else {
      current = current ? `${current}\n\n${blk}` : blk;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function getSegmentBudget(model = null) {
  const context = resolveModelContextTokens(model);
  const budget = getWorkBudget(model, Math.min(16384, Math.floor(context * 0.16)));
  // Include instructions, source labels and overlap; output also contains reasoning.
  const usable = Math.max(1200, budget.inputBudget - 3500);
  const hardMaxChars = Math.min(80000, Math.floor(usable / 1.5));
  const outputBound = Math.max(1600, budget.outputTokens * 4);
  return {
    targetChars: Math.floor(Math.min(hardMaxChars, outputBound) * 0.8),
    hardMaxChars: Math.min(hardMaxChars, outputBound),
    overlapMessages: 2,
  };
}
