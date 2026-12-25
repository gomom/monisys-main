import { forwardRef, useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { Check, ChevronDown, Info, LoaderCircle, Minus, Search, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "destructive";
  size?: "sm" | "md";
  icon?: LucideIcon;
  loading?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", icon: Icon, loading, children, className, disabled, ...props }, ref,
) {
  return (
    <button ref={ref} type="button" className={cn("ms-btn", `ms-btn-${variant}`, `ms-btn-${size}`, className)}
      disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading ? <LoaderCircle className="ms-spin" aria-hidden /> : Icon ? <Icon aria-hidden /> : null}
      {children}
    </button>
  );
});

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { icon: LucideIcon; label: string; count?: number; spinning?: boolean };

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, count, spinning, className, ...props }, ref,
) {
  return (
    <button ref={ref} type="button" title={label} aria-label={count ? `${label}, ${count} open` : label} className={cn("ms-iconbtn", className)} {...props}>
      <Icon aria-hidden className={spinning ? "ms-spin" : undefined} />
      {count ? <span className="ms-count" aria-hidden>{count > 99 ? "99+" : count}</span> : null}
    </button>
  );
});

export function SearchInput({ label, ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="ms-inputwrap ms-search">
      <Search aria-hidden />
      <input type="search" aria-label={label} placeholder={label} className="ms-input ms-input-sm has-icon" {...props} />
    </div>
  );
}

export function DateInput({ label, value, onValue }: { label: string; value: string; onValue: (v: string) => void }) {
  return (
    <input type="date" aria-label={label} className="ms-input ms-input-sm ms-date" value={value}
      onChange={(e) => { if (e.target.value) onValue(e.target.value); }} />
  );
}

export interface Option { value: string; label: string }

export function Select({ label, options, ...props }: { label: string; options: readonly Option[] } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="ms-selectwrap">
      <select aria-label={label} className="ms-input ms-input-sm" {...props}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown aria-hidden />
    </div>
  );
}

export function Checkbox({ label, checked, indeterminate = false, onChange }: {
  label: string; checked: boolean; indeterminate?: boolean; onChange: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <span className="ms-check">
      <input ref={ref} type="checkbox" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {indeterminate ? <Minus aria-hidden /> : <Check aria-hidden />}
    </span>
  );
}

/** One choice out of a few; the count is optional. */
export function Segmented<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (v: T) => void; options: readonly { value: T; label: string; count?: number }[];
}) {
  return (
    <div className="ms-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button type="button" key={o.value} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}{o.count === undefined ? null : <span className="ms-num">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Hint({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  // Shown on hover and focus by CSS; always present, so screen readers get the description.
  return (
    <span className="ms-hint">
      <button type="button" aria-label={label} aria-describedby={id}><Info aria-hidden /></button>
      <span role="tooltip" id={id} className="ms-tip">{children}</span>
    </span>
  );
}
