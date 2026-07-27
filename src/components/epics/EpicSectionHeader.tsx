import { ChevronDown, ChevronRight, Layers } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EpicChip } from "./EpicChip";
import { cn } from "../../lib/utils";
import type { Ticket } from "../../types";

interface EpicSectionHeaderProps {
  epic: Ticket | null;
  ticketCount: number;
  collapsed: boolean;
  onToggle: () => void;
  onEpicClick?: (epic: Ticket) => void;
  className?: string;
}

// Shared collapsible header used by both the backlog (vertical stack)
// and the sprint kanban (horizontal swimlanes). Renders the epic chip
// on the left, a ticket count, and a chevron button acting as the
// collapse toggle. When `epic` is null the header labels the "No
// epic" bucket.
export function EpicSectionHeader({
  epic,
  ticketCount,
  collapsed,
  onToggle,
  onEpicClick,
  className,
}: EpicSectionHeaderProps) {
  const { t } = useTranslation();
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const label = collapsed ? t("epics.section.expand") : t("epics.section.collapse");
  const countLabel = t("epics.section.ticketCount", { count: ticketCount });

  return (
    <div className={cn("flex items-center gap-2 py-1", className)}>
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center justify-center h-6 w-6 rounded-md text-surface-500 hover:text-surface-800 hover:bg-surface-100 dark:text-surface-400 dark:hover:text-surface-100 dark:hover:bg-surface-800/60 transition-colors"
        aria-label={label}
        title={label}
      >
        <Chevron className="h-4 w-4" />
      </button>
      {epic ? (
        <EpicChip epic={epic} onClick={onEpicClick} />
      ) : (
        <span
          className="chip inline-flex items-center gap-1 bg-surface-100 text-surface-600 dark:bg-surface-800 dark:text-surface-300"
          title={t("epics.section.noEpic")}
        >
          <Layers className="h-3 w-3 shrink-0" />
          <span className="truncate">{t("epics.section.noEpic")}</span>
        </span>
      )}
      <span className="text-xs text-surface-500 dark:text-surface-400">
        {countLabel}
      </span>
    </div>
  );
}
