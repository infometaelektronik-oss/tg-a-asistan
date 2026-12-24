/**
 * Utilities for enforcing Turkish responses and stripping leaked model
 * reasoning/thinking traces (`<think>...</think>`, `"Here's a thinking process..."`)
 * across both Google Colab GPU and local WebGPU/WASM runtimes.
 */

export type ResponseLanguageMode = 'tr' | 'auto';

const REASONING_MODEL_RE = /(?:^|[-_./\s])(?:r1|qwq|thinking|reasoning|think|qwen3|gemma-4|deepseek-r1)(?:$|[-_./\s])/i;

export function isReasoningModelId(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  return REASONING_MODEL_RE.test(modelId);
}

export const TURKISH_SYSTEM_RULE =
  'ÖNEMLİ KURAL: Yalnızca doğal, anlaşılır ve akıcı Türkçe yanıt ver. İngilizce açıklama, iç monolog veya "Here\'s a thinking process" gibi düşünme adımları yazma; doğrudan kullanıcıya yönelik net Türkçe cevabı ver.';

export function buildEffectiveSystemPrompt(
  rawSystemPrompt: string,
  responseLanguage: ResponseLanguageMode = 'tr',
): string {
  const base = rawSystemPrompt.trim();
  if (responseLanguage !== 'tr') return base;
  if (!base) {
    return `Sen TG AI kişisel yapay zekâ asistanısın. ${TURKISH_SYSTEM_RULE}`;
  }
  const hasStrictRule =
    base.includes('Here\'s a thinking process') ||
    (base.toLocaleLowerCase('tr-TR').includes('yalnızca') &&
      base.toLocaleLowerCase('tr-TR').includes('türkçe'));
  if (hasStrictRule) return base;
  return `${base}\n\n${TURKISH_SYSTEM_RULE}`;
}

export interface SanitizedOutput {
  text: string;
  suppressedThinking: boolean;
}

const THINK_BLOCK_RE = /<(?:think|thought|reasoning)>[\s\S]*?<\/(?:think|thought|reasoning)>/gi;
const OPEN_THINK_RE = /<(?:think|thought|reasoning)>[\s\S]*$/i;

const ENGLISH_REASONING_PREFIX_RE =
  /^\s*(?:here(?:'s| is)\s+(?:a|my|the)\s+thinking process|thinking process\s*:|thought process\s*:|let(?:'s| me)\s+think\s+(?:through|about|step by step)|analyze the context\s*:)/i;

const FINAL_ANSWER_MARKERS = [
  /(?:^|\n)\s*(?:\*\*|#+\s*)?(?:final\s+(?:response|answer)|suggested\s+response|response|son\s+yan[ıi]t|yan[ıi]t)\s*:?\s*(?:\*\*)?\s*\n+/i,
  /(?:^|\n)\s*---\s*\n+/,
];

/**
 * Removes leaked XML thinking tags (`<think>`, `<thought>`) and untagged
 * English reasoning preambles (such as Gemma/Qwen/DeepSeek chain-of-thought leaks).
 */
export function stripThinkingOutput(raw: string, hideThinking = true): SanitizedOutput {
  if (!raw || !hideThinking) {
    return { text: raw, suppressedThinking: false };
  }

  let suppressedThinking = false;
  let cleaned = raw;

  if (THINK_BLOCK_RE.test(cleaned)) {
    suppressedThinking = true;
    THINK_BLOCK_RE.lastIndex = 0;
    cleaned = cleaned.replace(THINK_BLOCK_RE, '');
  }

  if (OPEN_THINK_RE.test(cleaned)) {
    suppressedThinking = true;
    cleaned = cleaned.replace(OPEN_THINK_RE, '');
  }

  if (ENGLISH_REASONING_PREFIX_RE.test(cleaned)) {
    suppressedThinking = true;
    let extracted = '';
    for (const marker of FINAL_ANSWER_MARKERS) {
      const matches = [...cleaned.matchAll(new RegExp(marker.source, marker.flags + (marker.flags.includes('g') ? '' : 'g')))];
      if (matches.length > 0) {
        const last = matches[matches.length - 1];
        const idx = (last.index ?? 0) + last[0].length;
        const candidate = cleaned.slice(idx).trim();
        if (candidate && !ENGLISH_REASONING_PREFIX_RE.test(candidate)) {
          extracted = candidate;
          break;
        }
      }
    }
    cleaned = extracted;
  }

  return {
    text: cleaned.trimStart(),
    suppressedThinking,
  };
}
