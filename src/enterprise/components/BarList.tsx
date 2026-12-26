import type { ReactNode } from "react";
import { barPercent } from "@/lib/analytics";
import type { RatingKey } from "./ratings";

export interface BarItem { key: string; name: string; value: number; display: string; sub?: string; extra?: ReactNode; rating?: RatingKey }

/** Ranked bars with the value written out; `max` defaults to the largest value. */
export function BarList({ items, max }: { items: readonly BarItem[]; max?: number }) {
  const top = max ?? Math.max(0, ...items.map((i) => i.value));
  return (
    <ol className="ms-top">
      {items.map((i) => (
        <li key={i.key}>
          <div><span title={i.name}>{i.name}</span><span className="ms-row"><b>{i.display}</b>{i.extra}</span></div>
          <div className="ms-track" aria-hidden><i className={i.rating ? `r-${i.rating}` : "is-plain"} style={{ width: `${barPercent(i.value, top)}%` }} /></div>
          {i.sub ? <small>{i.sub}</small> : null}
        </li>
      ))}
    </ol>
  );
}
