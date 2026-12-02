/**
 * The areas folded in the sidebar, as this browser keeps them: a JSON list of area ids. Anything
 * else reads as none folded.
 */
export function parseFolded(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Folds an area, or opens it again, keeping only areas you still have, so ids of deleted areas
 * don't pile up.
 */
export function toggleFolded(raw: string, areaId: string, areaIds: readonly string[]): string {
  const known = new Set(areaIds);
  const next = new Set(parseFolded(raw).filter((id) => known.has(id)));
  if (next.has(areaId)) next.delete(areaId);
  else next.add(areaId);
  return JSON.stringify([...next]);
}
