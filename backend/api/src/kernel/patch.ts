/** Keeps only the fields the caller sent, mapped to column names and trimmed. */
export function patch<T extends object>(
  input: T,
  columns: Partial<Record<keyof T, string>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(columns) as Array<[keyof T, string]>) {
    const value = input[name];
    if (value === undefined) continue;
    result[column] = typeof value === 'string' ? value.trim() : value;
  }
  return result;
}

export const trimmed = (value: string | null | undefined): string | null => value?.trim() || null;
