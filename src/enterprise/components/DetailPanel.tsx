import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { IconButton } from "./controls";

/** Details beside the list. Not modal: the list stays usable; Escape closes it and focus goes back. */
export function DetailPanel({ title, subtitle, tags, children, actions, onClose }: {
  title: string; subtitle?: string; tags?: ReactNode; children: ReactNode; actions?: ReactNode; onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <aside className="ms-detail" aria-label={`${title} details`} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); }}>
      <header>
        <div><h2>{title}</h2>{subtitle ? <p>{subtitle}</p> : null}</div>
        <IconButton ref={closeRef} icon={X} label="Close details" onClick={onClose} />
      </header>
      <div className="ms-detail-body">{tags ? <div className="ms-row">{tags}</div> : null}{children}</div>
      {actions ? <footer className="ms-row">{actions}</footer> : null}
    </aside>
  );
}
