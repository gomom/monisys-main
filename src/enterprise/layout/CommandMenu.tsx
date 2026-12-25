import { useId, useState, type ElementType, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Search } from "lucide-react";
import { matchCommands } from "../helpers";

export interface Command { id: string; label: string; hint: string; icon: ElementType; to: string }

export function CommandMenu({ items, note, onClose, onPick }: { items: readonly Command[]; note?: string; onClose: () => void; onPick: (c: Command) => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const id = useId();
  const hits = matchCommands(items, query);
  const current = Math.min(index, Math.max(hits.length - 1, 0));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setIndex(Math.min(current + 1, Math.max(hits.length - 1, 0))); }
    if (e.key === "ArrowUp") { e.preventDefault(); setIndex(Math.max(current - 1, 0)); }
    // preventDefault: otherwise the same key press also activates whatever gets focus next.
    if (e.key === "Enter" && !e.nativeEvent.isComposing && hits[current]) { e.preventDefault(); onPick(hits[current]); }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Overlay className="ms-scrim is-top">
        <Dialog.Content className="ms-cmd" aria-describedby={undefined}>
          <Dialog.Title className="ms-sr">Search</Dialog.Title>
          <div className="ms-cmd-in">
            <Search aria-hidden />
            <input role="combobox" aria-expanded={hits.length > 0} aria-controls={id} aria-activedescendant={hits[current] ? `${id}-${current}` : undefined}
              aria-label="Search pages and devices" placeholder="Search pages and devices" autoComplete="off" value={query}
              onChange={(e) => { setQuery(e.target.value); setIndex(0); }} onKeyDown={onKeyDown} />
          </div>
          <ul id={id} role="listbox" aria-label="Results">
            {hits.map((h, n) => (
              <li key={h.id} id={`${id}-${n}`} role="option" aria-selected={n === current} onMouseMove={() => setIndex(n)} onClick={() => onPick(h)}>
                <h.icon aria-hidden /><span>{h.label}</span><small>{h.hint}</small>
              </li>
            ))}
          </ul>
          {hits.length === 0 ? <p className="ms-cmd-none">No matches for “{query.trim()}”.</p> : null}
          {note ? <p className="ms-cmd-none">{note}</p> : null}
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Root>
  );
}
