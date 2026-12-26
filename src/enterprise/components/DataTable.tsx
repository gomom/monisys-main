import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { sortRows } from "../helpers";
import { Checkbox } from "./controls";

export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  /** Makes the column sortable. */
  sortValue?: (row: T) => string | number;
  align?: "right";
  mono?: boolean;
  muted?: boolean;
  /** Long text: wraps instead of stretching the table. */
  wrap?: boolean;
}

export type Density = "default" | "compact";
type Sort = { key: string; dir: "asc" | "desc" };

/** Sortable table. The first column holds the button that opens a row, so the keyboard reaches it. */
export function DataTable<T>({ caption, columns, rows, rowId, rowLabel, density = "default", selected, onSelected, onOpen, activeId, initialSort }: {
  caption: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowId: (row: T) => string;
  rowLabel: (row: T) => string;
  density?: Density;
  selected?: ReadonlySet<string>;
  onSelected?: (ids: Set<string>) => void;
  onOpen: (row: T) => void;
  activeId?: string | null;
  initialSort: Sort;
}) {
  const [sort, setSort] = useState<Sort>(initialSort);
  const sorted = useMemo(() => sortRows(rows, columns.find((c) => c.key === sort.key)?.sortValue, sort.dir), [rows, columns, sort]);
  const selectedHere = selected ? rows.filter((r) => selected.has(rowId(r))).length : 0;

  const toggle = (ids: readonly string[], on: boolean) => {
    const next = new Set(selected);
    ids.forEach((id) => { if (on) next.add(id); else next.delete(id); });
    onSelected?.(next);
  };

  return (
    <div className="ms-tablewrap" tabIndex={0} role="region" aria-label={`${caption} table`}>
      <table className={cn("ms-table", density === "compact" && "is-compact")}>
        <caption className="ms-sr">{caption}</caption>
        <thead>
          <tr>
            {selected ? (
              <th className="ms-cell-check">
                <Checkbox label="Select all rows" checked={rows.length > 0 && selectedHere === rows.length}
                  indeterminate={selectedHere > 0 && selectedHere < rows.length} onChange={(on) => toggle(rows.map(rowId), on)} />
              </th>
            ) : null}
            {columns.map((c) => {
              const dir = sort.key === c.key ? sort.dir : null;
              return (
                <th key={c.key} className={c.align === "right" ? "is-right" : undefined} aria-sort={dir ? (dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sortValue ? (
                    <button type="button" onClick={() => setSort({ key: c.key, dir: dir === "asc" ? "desc" : "asc" })}>
                      {c.label}
                      {dir === "asc" ? <ArrowUp aria-hidden /> : dir === "desc" ? <ArrowDown aria-hidden /> : <ChevronsUpDown className="ms-dim" aria-hidden />}
                    </button>
                  ) : c.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const id = rowId(row);
            const isSelected = !!selected?.has(id);
            return (
              <tr key={id} className={cn("is-clickable", (isSelected || activeId === id) && "is-selected")}
                onClick={(e) => { if (!(e.target instanceof Element && e.target.closest("button,input,a"))) onOpen(row); }}>
                {selected ? <td className="ms-cell-check"><Checkbox label={`Select ${rowLabel(row)}`} checked={isSelected} onChange={(on) => toggle([id], on)} /></td> : null}
                {columns.map((c, i) => (
                  <td key={c.key} className={cn(c.align === "right" && "is-right", c.mono && "ms-mono", c.muted && "ms-muted", c.wrap && "is-wrap")}>
                    {i === 0 ? <button type="button" className="ms-rowlink" onClick={() => onOpen(row)}>{c.render(row)}</button> : c.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
