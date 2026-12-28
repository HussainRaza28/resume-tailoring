/** A button that opens a short list of actions under it. */
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

export type MenuItem = { label: string; icon?: ReactNode; hint?: string; danger?: boolean; checked?: boolean; run: () => void } | "divider";

type Props = {
  label: string;
  items: MenuItem[];
  children: ReactNode;
  className?: string;
  align?: "start" | "end";
};

export default function Menu({ label, items, children, className = "icon-btn", align = "end" }: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role^="menuitem"][aria-checked="true"], [role^="menuitem"]')?.focus();
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    const rows = Array.from(box.current!.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") rows[(at + 1) % rows.length].focus();
    else if (e.key === "ArrowUp") rows[(at - 1 + rows.length) % rows.length].focus();
    else if (e.key === "Tab") return setOpen(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="menu" ref={box} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {children}
      </button>
      {open && (
        <div className="menu-list" role="menu" aria-label={label} data-align={align}>
          {items.map((item, i) =>
            item === "divider" ? (
              <hr key={i} />
            ) : (
              <button
                key={i}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item.checked}
                data-danger={item.danger}
                onClick={() => {
                  close();
                  item.run();
                }}
              >
                {item.icon && <span className="menu-icon">{item.icon}</span>}
                <span className="grow">{item.label}</span>
                {item.hint && <kbd>{item.hint}</kbd>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
