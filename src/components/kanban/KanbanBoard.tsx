import { useCallback, useMemo, useState } from "react";
import { DragDropContext, type DropResult } from "@hello-pangea/dnd";
import { KanbanColumn } from "./KanbanColumn";
import { TicketModal } from "../tickets/TicketModal";
import { EpicSectionHeader } from "../epics/EpicSectionHeader";
import { reorderTicket, updateTicket } from "../../services/tickets";
import { autoProgressForStatus, compareTickets, computeNewOrder } from "../../lib/utils";
import { useTicketOptimistic } from "../../hooks/useTicketOptimistic";
import { useAsanaConfig } from "../../hooks/useAsanaConfig";
import { useAppData } from "../../context/AppDataContext";
import { syncAsanaStatusForTicket } from "../../lib/asanaStatusSync";
import {
  decodeSwimlaneDroppableId,
  encodeSwimlaneDroppableId,
  epicIdFromKey,
  groupTicketsByEpic,
} from "../../lib/groupByEpic";
import { readCollapsedSet, writeCollapsedSet } from "../../lib/uiPrefs";
import type { Ticket, Workflow, WorkflowColumn } from "../../types";

interface KanbanBoardProps {
  workflow: Workflow;
  tickets: Ticket[];
  sprintId: string;
  groupByEpic?: boolean;
}

const SWIMLANE_COLLAPSED_STORAGE_KEY = "kanbanSprintCollapsedEpics";

interface SwimlaneData {
  key: string;
  epic: Ticket | null;
  totalCount: number;
  ticketsByColumn: Record<string, Ticket[]>;
}

function buildSwimlanes(
  tickets: Ticket[],
  workflow: Workflow,
  epicsById: Map<string, Ticket>,
): SwimlaneData[] {
  const groups = groupTicketsByEpic(tickets, epicsById);
  const fallbackColumnId = workflow.columns[0]?.id;
  return groups.map((g) => {
    const byCol: Record<string, Ticket[]> = Object.fromEntries(
      workflow.columns.map((c) => [c.id, []]),
    );
    for (const t of g.tickets) {
      const colId = t.status && byCol[t.status] ? t.status : fallbackColumnId;
      if (colId) byCol[colId].push(t);
    }
    for (const colId of Object.keys(byCol)) byCol[colId].sort(compareTickets);
    return {
      key: g.key,
      epic: g.epic,
      totalCount: g.tickets.length,
      ticketsByColumn: byCol,
    };
  });
}

export function KanbanBoard({ workflow, tickets, sprintId, groupByEpic = false }: KanbanBoardProps) {
  const asanaConfig = useAsanaConfig();
  const { epics } = useAppData();
  const [editingTicket, setEditingTicket] = useState<Ticket | null>(null);
  const [creatingInColumn, setCreatingInColumn] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() =>
    readCollapsedSet(SWIMLANE_COLLAPSED_STORAGE_KEY),
  );
  // Optimistic moves so drops don't flash back to the source column
  // while we wait for the polling tick (SQLite) or onSnapshot
  // (Firebase) to bring the new state.
  const { effectiveTickets, setOverride, clearOverride } = useTicketOptimistic(tickets);

  const epicsById = useMemo(() => {
    const map = new Map<string, Ticket>();
    for (const e of epics) map.set(e.id, e);
    return map;
  }, [epics]);

  // Flat mode: columns → tickets. Same layout as before groupByEpic.
  const flatTicketsByColumn = useMemo(() => {
    if (groupByEpic) return null;
    const map: Record<string, Ticket[]> = Object.fromEntries(workflow.columns.map((c) => [c.id, []]));
    for (const t of effectiveTickets) {
      const colId = t.status && map[t.status] ? t.status : workflow.columns[0].id;
      map[colId].push(t);
    }
    for (const colId of Object.keys(map)) map[colId].sort(compareTickets);
    return map;
  }, [workflow, effectiveTickets, groupByEpic]);

  const swimlanes = useMemo<SwimlaneData[] | null>(() => {
    if (!groupByEpic) return null;
    return buildSwimlanes(effectiveTickets, workflow, epicsById);
  }, [effectiveTickets, workflow, epicsById, groupByEpic]);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsedSet(SWIMLANE_COLLAPSED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  async function handleDragEnd(result: DropResult) {
    const { destination, source, draggableId } = result;
    if (!destination) return;
    if (destination.droppableId === source.droppableId && destination.index === source.index) return;

    // Two possible droppable id shapes:
    //   "columnId"                       → flat mode
    //   "<epicKey>::columnId"            → swimlane mode
    const sourceParsed = decodeSwimlaneDroppableId(source.droppableId);
    const destParsed = decodeSwimlaneDroppableId(destination.droppableId);
    const sourceColumnId = sourceParsed ? sourceParsed.columnId : source.droppableId;
    const destColumnId = destParsed ? destParsed.columnId : destination.droppableId;
    const sourceEpicKey = sourceParsed?.epicKey ?? null;
    const destEpicKey = destParsed?.epicKey ?? null;

    // Compute the destination bucket in the same layout the user sees
    // so `computeNewOrder` slots the ticket relative to the right
    // neighbours.
    let destTickets: Ticket[];
    if (destParsed && swimlanes) {
      const lane = swimlanes.find((l) => l.key === destParsed.epicKey);
      destTickets = lane?.ticketsByColumn[destParsed.columnId] ?? [];
    } else if (flatTicketsByColumn) {
      destTickets = flatTicketsByColumn[destColumnId] ?? [];
    } else {
      destTickets = [];
    }

    const newOrder = computeNewOrder(destTickets, draggableId, destination.index);
    const crossingColumn = destColumnId !== sourceColumnId;
    const crossingEpic = sourceEpicKey !== null && destEpicKey !== null && sourceEpicKey !== destEpicKey;
    // Auto-snap progress when crossing into the first/completed column
    // so the Gantt view reflects status without manual editing.
    const autoProgress = crossingColumn ? autoProgressForStatus(destColumnId, workflow) : null;
    const newEpicId = crossingEpic && destEpicKey ? epicIdFromKey(destEpicKey) : undefined;

    setOverride(draggableId, {
      order: newOrder,
      ...(crossingColumn ? { status: destColumnId } : {}),
      ...(autoProgress !== null ? { progress: autoProgress } : {}),
      ...(crossingEpic ? { epicId: newEpicId ?? null } : {}),
    });

    try {
      if (crossingEpic) {
        // Cross-swimlane drops carry an epicId change; go through
        // updateTicket which supports the full payload. Keeps status /
        // progress in sync with the destination column.
        await updateTicket(draggableId, {
          order: newOrder,
          ...(crossingColumn ? { status: destColumnId } : {}),
          ...(autoProgress !== null ? { progress: autoProgress } : {}),
          epicId: newEpicId,
        });
      } else {
        await reorderTicket(draggableId, {
          order: newOrder,
          ...(crossingColumn ? { status: destColumnId } : {}),
          ...(autoProgress !== null ? { progress: autoProgress } : {}),
        });
      }
      // Mirror the column change onto Asana when the ticket is linked.
      // Fire-and-forget so a network blip doesn't roll the drop back.
      if (crossingColumn) {
        const dragged = tickets.find((t) => t.id === draggableId);
        if (dragged?.asanaGid) {
          syncAsanaStatusForTicket(
            dragged.asanaGid,
            destColumnId,
            asanaConfig,
          ).catch((e) => console.warn("Asana status sync failed:", e));
        }
      }
    } catch (err) {
      console.error(err);
      // Revert immediately so the UI snaps back to the server view.
      clearOverride(draggableId);
    }
  }

  const renderFlat = () => (
    <div className="flex gap-4 overflow-x-auto pb-4 -mx-4 px-4 md:mx-0 md:px-0">
      {workflow.columns.map((column) => (
        <KanbanColumn
          key={column.id}
          column={column}
          tickets={flatTicketsByColumn?.[column.id] ?? []}
          onTicketClick={setEditingTicket}
          onAddTicket={(colId) => setCreatingInColumn(colId)}
        />
      ))}
    </div>
  );

  const renderSwimlanes = (lanes: SwimlaneData[]) => (
    // Single scroll container wraps every swimlane + the column header
    // strip so horizontal scrolling stays in sync — dragging in the
    // "In progress" column of swimlane A lines up with the same column
    // in swimlane B without a per-row scroll offset.
    <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 pb-4">
      <div className="min-w-fit space-y-4">
        {/* Column header strip repeated once at the top so the columns
            stay labelled while the user scrolls between swimlanes. */}
        <div className="flex gap-4 pb-1">
          {workflow.columns.map((column) => (
            <ColumnHeaderStrip key={column.id} column={column} />
          ))}
        </div>
        {lanes.map((lane) => {
          const isCollapsed = collapsed.has(lane.key);
          return (
            <section key={lane.key} className="space-y-2">
              {/* sticky left-0 keeps the epic header visible even when
                  the user scrolls horizontally to the far-right columns. */}
              <EpicSectionHeader
                epic={lane.epic}
                ticketCount={lane.totalCount}
                collapsed={isCollapsed}
                onToggle={() => toggleCollapsed(lane.key)}
                onEpicClick={(epic) => setEditingTicket(epic)}
                className="sticky left-0 z-10 bg-surface-50/95 backdrop-blur-sm dark:bg-surface-950/95 rounded-md"
              />
              {!isCollapsed && (
                <div className="flex gap-4">
                  {workflow.columns.map((column) => (
                    <KanbanColumn
                      key={column.id}
                      column={column}
                      tickets={lane.ticketsByColumn[column.id] ?? []}
                      onTicketClick={setEditingTicket}
                      droppableId={encodeSwimlaneDroppableId(lane.key, column.id)}
                      hideHeader
                    />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
      <DragDropContext onDragEnd={handleDragEnd}>
        {groupByEpic && swimlanes ? renderSwimlanes(swimlanes) : renderFlat()}
      </DragDropContext>

      <TicketModal
        open={Boolean(editingTicket)}
        onClose={() => setEditingTicket(null)}
        ticket={editingTicket}
        workflow={workflow}
      />

      <TicketModal
        open={Boolean(creatingInColumn)}
        onClose={() => setCreatingInColumn(null)}
        defaultSprintId={sprintId}
        defaultStatus={creatingInColumn}
        workflow={workflow}
      />
    </>
  );
}

// Compact column header for the top strip in swimlane mode. Matches
// the flat column header visually but without ticket count / add
// button — those live on the individual swimlane's column.
function ColumnHeaderStrip({ column }: { column: WorkflowColumn }) {
  return (
    <div className="w-72 shrink-0 flex items-center gap-2 px-3.5 py-2 rounded-lg bg-surface-100/60 ring-1 ring-surface-200/80 dark:bg-surface-900/60 dark:ring-surface-800/80">
      <span
        className="h-2 w-2 rounded-full shrink-0"
        style={{ backgroundColor: column.color ?? "#94a3b8" }}
        aria-hidden="true"
      />
      <h3 className="text-sm font-semibold text-surface-800 truncate dark:text-surface-100">
        {column.name}
      </h3>
    </div>
  );
}
