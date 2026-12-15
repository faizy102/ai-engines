import type { z } from 'zod';

/**
 * Extracts a JSON value from model output. Constrained decoding usually yields clean JSON,
 * but providers without it may wrap it in prose or ```json fences, so be lenient in what we
 * read and strict in what we accept (the caller validates with a schema).
 */
export function extractJson(raw: string): unknown {
  const text = raw.trim();
  try {
    return JSON.parse(text);
  } catch {
    /* fall through */
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]!.trim());
    } catch {
      /* fall through */
    }
  }
  const start = text.search(/[[{]/);
  if (start === -1) throw new Error('No JSON found in the model output');
  const open = text[start]!;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
  }
  throw new Error('Unterminated JSON in the model output');
}

export function parseModelJson<T extends z.ZodType>(raw: string, schema: T): z.infer<T> {
  const parsed = schema.safeParse(extractJson(raw));
  if (!parsed.success) {
    throw new Error(`Model output did not match the expected structure: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  return parsed.data;
}
