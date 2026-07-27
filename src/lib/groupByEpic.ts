import type { Ticket } from "../types";

// Sentinel key for the "no epic" group. Must not collide with a real
// epic id (real ids come from `${Date.now()}-${base36}` or
// `team_${...}_${...}` — no `__` prefix + `__` suffix).
export const NO_EPIC_KEY = "__none__";

export interface EpicGroup {
  key: string;
  epic: Ticket | null;
  tickets: Ticket[];
}

// Splits a flat ticket list into per-epic groups. Only groups with at
// least one ticket are returned. Order: epics sorted alphabetically by
// title (stable + predictable), then the "no epic" group last.
export function groupTicketsByEpic(
  tickets: Ticket[],
  epicsById: Map<string, Ticket>,
): EpicGroup[] {
  const byEpic = new Map<string, Ticket[]>();
  const noEpic: Ticket[] = [];
  for (const t of tickets) {
    if (t.epicId && epicsById.has(t.epicId)) {
      const arr = byEpic.get(t.epicId);
      if (arr) arr.push(t);
      else byEpic.set(t.epicId, [t]);
    } else {
      noEpic.push(t);
    }
  }
  const groups: EpicGroup[] = Array.from(byEpic.entries())
    .map(([id, arr]) => ({ key: id, epic: epicsById.get(id) ?? null, tickets: arr }))
    .sort((a, b) => (a.epic?.title ?? "").localeCompare(b.epic?.title ?? ""));
  if (noEpic.length > 0) {
    groups.push({ key: NO_EPIC_KEY, epic: null, tickets: noEpic });
  }
  return groups;
}

// Encodes a swimlane droppable id — used in the sprint Kanban when a
// single column is duplicated across epic swimlanes. Format uses `::`
// as separator; ticket / column / epic ids never contain that string.
export const SWIMLANE_SEPARATOR = "::";

export function encodeSwimlaneDroppableId(epicKey: string, columnId: string): string {
  return `${epicKey}${SWIMLANE_SEPARATOR}${columnId}`;
}

export function decodeSwimlaneDroppableId(
  droppableId: string,
): { epicKey: string; columnId: string } | null {
  const idx = droppableId.indexOf(SWIMLANE_SEPARATOR);
  if (idx < 0) return null;
  return {
    epicKey: droppableId.slice(0, idx),
    columnId: droppableId.slice(idx + SWIMLANE_SEPARATOR.length),
  };
}

// Converts a swimlane group key back to the epicId payload we persist
// on the ticket. NO_EPIC_KEY → null (unassigns the ticket from any
// epic). Any other value is treated as a real epic id.
export function epicIdFromKey(key: string): string | null {
  return key === NO_EPIC_KEY ? null : key;
}
