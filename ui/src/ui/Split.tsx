/** Two panes with a divider to drag. Double-click puts it back; arrow keys move it. */
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";

const MIN = 0.28;
const MAX = 0.62;

function saved(key: string, fallback: number): number {
  const v = Number(localStorage.getItem(key));
  return v >= MIN && v <= MAX ? v : fallback;
}

export default function Split({ left, right, initial, storageKey }: { left: ReactNode; right: ReactNode; initial: number; storageKey: string }) {
  const [ratio, setRatio] = useState(() => saved(storageKey, initial));
  const [dragging, setDragging] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const move = (r: number) => {
    const next = Math.min(MAX, Math.max(MIN, r));
    setRatio(next);
    localStorage.setItem(storageKey, String(next));
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const at = box.current!.getBoundingClientRect();
    move((e.clientX - at.left) / at.width);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") move(ratio - 0.02);
    else if (e.key === "ArrowRight") move(ratio + 0.02);
    else return;
    e.preventDefault();
  };

  return (
    <div ref={box} className="split" data-dragging={dragging} style={{ gridTemplateColumns: `minmax(0, ${ratio}fr) minmax(0, ${1 - ratio}fr)` }}>
      <div className="split-pane">{left}</div>
      <div className="split-pane">
        <div
          className="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the chat"
          aria-valuemin={MIN * 100}
          aria-valuemax={MAX * 100}
          aria-valuenow={Math.round(ratio * 100)}
          tabIndex={0}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
          }}
          onPointerMove={onPointerMove}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onDoubleClick={() => move(initial)}
          onKeyDown={onKeyDown}
        />
        {right}
      </div>
    </div>
  );
}
