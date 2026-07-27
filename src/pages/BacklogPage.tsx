import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Inbox, Plus } from "lucide-react";
import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import { PageHeader } from "../components/layout/PageHeader";
import { TicketCard } from "../components/tickets/TicketCard";
import { TicketModal } from "../components/tickets/TicketModal";
import { EmptyState } from "../components/ui/EmptyState";
import { EpicSectionHeader } from "../components/epics/EpicSectionHeader";
import { useAppData } from "../context/AppDataContext";
import { moveTicketToSprint, reorderTicket, updateTicket } from "../services/tickets";
import { autoProgressForStatus, compareTickets, computeNewOrder } from "../lib/utils";
import {
  epicIdFromKey,
  groupTicketsByEpic,
  type EpicGroup,
} from "../lib/groupByEpic";
import { readCollapsedSet, writeCollapsedSet } from "../lib/uiPrefs";
import { useTicketOptimistic } from "../hooks/useTicketOptimistic";
import { useAsanaConfig } from "../hooks/useAsanaConfig";
import { syncAsanaStatusForTicket } from "../lib/asanaStatusSync";
import type { Ticket } from "../types";

const COLLAPSED_STORAGE_KEY = "kanbanBacklogCollapsedEpics";
const DROPPABLE_PREFIX = "backlog:";

function backlogDroppableId(epicKey: string): string {
  return `${DROPPABLE_PREFIX}${epicKey}`;
}

function parseBacklogDroppableId(id: string): string | null {
  return id.startsWith(DROPPABLE_PREFIX) ? id.slice(DROPPABLE_PREFIX.length) : null;
}

export function BacklogPage() {
  const { t } = useTranslation();
  const { backlogTickets, activeSprint, workflow, loading, epics } = useAppData();
  const asanaConfig = useAsanaConfig();
  const [editing, setEditing] = useState<Ticket | null>(null);
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() =>
    readCollapsedSet(COLLAPSED_STORAGE_KEY),
  );

  // Optimistic drag-reorder — see useTicketOptimistic for the rationale.
  const { effectiveTickets, setOverride, clearOverride } = useTicketOptimistic(backlogTickets);

  const epicsById = useMemo(() => {
    const map = new Map<string, Ticket>();
    for (const e of epics) map.set(e.id, e);
    return map;
  }, [epics]);

  const groups = useMemo<EpicGroup[]>(() => {
    const raw = groupTicketsByEpic(effectiveTickets, epicsById);
    // Sort each group's tickets by the manual order so drag-reorder is
    // reflected inside the section.
    return raw.map((g) => ({ ...g, tickets: [...g.tickets].sort(compareTickets) }));
  }, [effectiveTickets, epicsById]);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsedSet(COLLAPSED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  async function moveToSprint(ticket: Ticket) {
    if (!activeSprint) return;
    const initialStatus = workflow?.columns?.[0]?.id ?? null;
    await moveTicketToSprint(ticket.id, activeSprint.id, initialStatus);
    const autoProg = autoProgressForStatus(initialStatus, workflow);
    if (autoProg !== null && ticket.progress !== autoProg) {
      await updateTicket(ticket.id, { progress: autoProg });
    }
    if (ticket.asanaGid && initialStatus) {
      syncAsanaStatusForTicket(ticket.asanaGid, initialStatus, asanaConfig).catch(
        (e) => console.warn("Asana status sync failed:", e),
      );
    }
  }

  async function handleDragEnd(result: DropResult) {
    const { destination, source, draggableId } = result;
    if (!destination) return;
    const destKey = parseBacklogDroppableId(destination.droppableId);
    const sourceKey = parseBacklogDroppableId(source.droppableId);
    if (!destKey || !sourceKey) return;
    const sameSection = destKey === sourceKey;
    if (sameSection && destination.index === source.index) return;

    const destGroup = groups.find((g) => g.key === destKey);
    const destTickets = destGroup?.tickets ?? [];
    const newOrder = computeNewOrder(destTickets, draggableId, destination.index);
    const newEpicId = sameSection ? undefined : epicIdFromKey(destKey);

    setOverride(draggableId, {
      order: newOrder,
      ...(sameSection ? {} : { epicId: newEpicId ?? null }),
    });

    try {
      if (sameSection) {
        await reorderTicket(draggableId, { order: newOrder });
      } else {
        await updateTicket(draggableId, {
          order: newOrder,
          epicId: newEpicId,
        });
      }
    } catch (err) {
      console.error(err);
      clearOverride(draggableId);
    }
  }

  const totalCount = effectiveTickets.length;

  return (
    <div className="p-4 md:p-8 max-w-5xl mx-auto">
      <PageHeader
        title="Backlog"
        description="All tickets that aren't part of an active sprint."
        actions={
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" />
            New ticket
          </button>
        }
      />

      {loading ? (
        <p className="text-sm text-surface-500 dark:text-surface-400">Loading…</p>
      ) : totalCount === 0 ? (
        <EmptyState
          icon={Inbox}
          title="Backlog is empty"
          description="Create a new ticket to get started."
          action={
            <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" />
              New ticket
            </button>
          }
        />
      ) : (
        <DragDropContext onDragEnd={handleDragEnd}>
          <div className="space-y-6">
            {groups.map((group) => {
              const isCollapsed = collapsed.has(group.key);
              // Ensure the "no epic" bucket keeps a stable, non-empty
              // Droppable id even when it currently holds no tickets —
              // this only matters if a future refactor keeps empty
              // groups; today groupTicketsByEpic already skips those.
              const droppableId = backlogDroppableId(group.key);
              return (
                <section key={group.key}>
                  <EpicSectionHeader
                    epic={group.epic}
                    ticketCount={group.tickets.length}
                    collapsed={isCollapsed}
                    onToggle={() => toggleCollapsed(group.key)}
                    onEpicClick={(epic) => setEditing(epic)}
                    className="mb-2"
                  />
                  {!isCollapsed && (
                    <Droppable droppableId={droppableId}>
                      {(provided) => (
                        <div
                          ref={provided.innerRef}
                          {...provided.droppableProps}
                          className="space-y-2.5"
                        >
                          {group.tickets.map((ticket, index) => (
                            <Draggable key={ticket.id} draggableId={ticket.id} index={index}>
                              {(prov, snap) => (
                                <div
                                  ref={prov.innerRef}
                                  {...prov.draggableProps}
                                  style={prov.draggableProps.style}
                                  className="flex items-center gap-2"
                                >
                                  <div className="flex-1 min-w-0">
                                    <TicketCard
                                      ticket={ticket}
                                      onClick={() => setEditing(ticket)}
                                      dragHandleProps={prov.dragHandleProps}
                                      isDragging={snap.isDragging}
                                    />
                                  </div>
                                  {activeSprint && (
                                    <button
                                      type="button"
                                      onClick={() => moveToSprint(ticket)}
                                      className="btn-secondary shrink-0"
                                      title={`Move to ${activeSprint.name}`}
                                    >
                                      <ArrowRight className="h-4 w-4" />
                                      <span className="hidden sm:inline">To sprint</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </Draggable>
                          ))}
                          {provided.placeholder}
                          {group.tickets.length === 0 && (
                            <p className="text-xs text-surface-400 italic px-2 py-4 dark:text-surface-500">
                              {t("epics.section.empty")}
                            </p>
                          )}
                        </div>
                      )}
                    </Droppable>
                  )}
                </section>
              );
            })}
          </div>
        </DragDropContext>
      )}

      <TicketModal
        open={creating}
        onClose={() => setCreating(false)}
        defaultSprintId={null}
        workflow={workflow}
      />
      <TicketModal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        ticket={editing}
        workflow={workflow}
      />
    </div>
  );
}

