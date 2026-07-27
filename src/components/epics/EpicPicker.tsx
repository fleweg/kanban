import { useMemo } from "react";
import { useAppData } from "../../context/AppDataContext";

interface EpicPickerProps {
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
}

// Native select listing every epic the current team owns. Renders a
// leading "No epic" option so the user can clear an existing link.
// If the ticket already references an epic that lives on another team
// (legacy link, or the ticket was moved between teams), that epic is
// merged into the list so the user still sees a valid selection —
// otherwise the field would render blank against a non-null value.
export function EpicPicker({ value, onChange, disabled }: EpicPickerProps) {
  const { currentTeamEpics, getEpicById } = useAppData();

  const options = useMemo(() => {
    const list = [...currentTeamEpics].sort((a, b) => a.title.localeCompare(b.title));
    if (value && !list.some((e) => e.id === value)) {
      const external = getEpicById(value);
      if (external) list.push(external);
    }
    return list;
  }, [currentTeamEpics, value, getEpicById]);

  return (
    <select
      className="input"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      disabled={disabled}
    >
      <option value="">No epic</option>
      {options.map((e) => (
        <option key={e.id} value={e.id}>
          {e.title}
        </option>
      ))}
    </select>
  );
}
