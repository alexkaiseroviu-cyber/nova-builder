import { useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Code2,
  FolderKanban,
  Puzzle,
  Settings,
} from "lucide-react";
import { useApp, type AppView } from "../../state/appServices";

export interface EdgeDockItem {
  id: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

const buttonClass =
  "grid h-11 w-11 place-items-center opacity-60 transition hover:opacity-100 aria-[current=page]:opacity-100 disabled:opacity-25";

/** Transparent, collapsible left-edge dock adapted from the A.V.I.R.A. edge/notch bar design. */
export function EdgeDock({ items }: { items: EdgeDockItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <nav
      aria-label="Edge dock"
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
      className="fixed left-0 top-1/2 z-20 flex max-h-[90vh] -translate-y-1/2 flex-col overflow-y-auto drop-shadow-[0_0_3px_rgba(0,0,0,0.7)]"
    >
      {open &&
        items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={buttonClass}
            title={item.label}
            aria-label={item.label}
            aria-current={item.active ? "page" : undefined}
            disabled={item.disabled}
            onClick={item.onSelect}
          >
            {item.icon}
          </button>
        ))}
      <button
        type="button"
        className={buttonClass}
        aria-expanded={open}
        aria-label="Edge dock"
        onClick={() => setOpen((value) => !value)}
      >
        {open ? (
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </nav>
  );
}

export function NovaEdgeDock() {
  const { view, setView, activeProject } = useApp();
  const item = (
    id: AppView,
    label: string,
    icon: ReactNode,
    disabled = false
  ): EdgeDockItem => ({
    id,
    label: `Dock: ${label}`,
    icon,
    disabled,
    active: view === id,
    onSelect: () => setView(id),
  });

  return (
    <EdgeDock
      items={[
        item("dashboard", "dashboard", <FolderKanban className="h-5 w-5" />),
        item("workspace", "workspace", <Code2 className="h-5 w-5" />, !activeProject),
        item("plugins", "plugins", <Puzzle className="h-5 w-5" />),
        item("settings", "settings", <Settings className="h-5 w-5" />),
      ]}
    />
  );
}
