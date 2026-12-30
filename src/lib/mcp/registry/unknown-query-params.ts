import { NextResponse } from 'next/server';
import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails';

function editDistance(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const next = [i];
    for (let j = 1; j <= right.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[right.length];
}

export function nearestKey(unknownKey: string, allowedKeys: readonly string[]): string | undefined {
  const canonical = unknownKey.slice(0, 64).toLowerCase();
  const [nearest] = allowedKeys
    .map((key) => ({ key, distance: editDistance(canonical, key.toLowerCase()) }))
    .sort((left, right) => left.distance - right.distance);
  return nearest && nearest.distance <= Math.max(1, Math.floor(canonical.length / 3)) ? nearest.key : undefined;
}

export function rejectUnknownQueryParams(
  searchParams: URLSearchParams,
  allowedKeys: readonly string[],
  request: Request,
  aliases: Readonly<Record<string, string>> = {},
): NextResponse | null {
  const unknownKey = [...searchParams.keys()].find((key) => !allowedKeys.includes(key));
  if (unknownKey === undefined) return null;
  const suggestion = new Map(Object.entries(aliases)).get(unknownKey) ?? nearestKey(unknownKey, allowedKeys);
  const choices = allowedKeys.length > 0 ? `Use one of: ${allowedKeys.join(', ')}.` : 'This route takes no query parameters.';
  const hint = suggestion ? `Did you mean "${suggestion}"?` : choices;
  const detail = `Unknown query parameter "${unknownKey}". ${hint}`;
  return NextResponse.json(
    {
      success: false,
      error: detail,
      code: 'unknown_query_parameter',
      field: unknownKey,
      ...problemFields(400, detail, request),
    },
    { status: 400, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } },
  );
}
