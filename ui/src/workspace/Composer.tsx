/** The message box: text, pasted or dropped pictures, send and stop. */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ImagePlus, Square, X } from "lucide-react";
import type { Picture } from "../lib/api";
import { picturesIn, readPicture } from "../lib/platform";
import { toastError } from "../lib/store";

const MAX_PICTURES = 6;

type Props = {
  label: string;
  placeholder: string;
  text: string;
  onText: (text: string) => void;
  pictures: Picture[];
  onPictures: (pictures: Picture[]) => void;
  onSend: () => void;
  busy?: boolean;
  onStop?: () => void;
  /** Replaces the round send button, for a box with named actions. */
  actions?: ReactNode;
  rows?: number;
  maxHeight?: number;
  /** Changes when the box should take the focus. */
  focusKey?: unknown;
};

export default function Composer({ label, placeholder, text, onText, pictures, onPictures, onSend, busy, onStop, actions, rows = 1, maxHeight = 220, focusKey }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  useLayoutEffect(() => {
    const a = area.current!;
    a.style.height = "auto";
    a.style.height = `${Math.min(a.scrollHeight, maxHeight)}px`;
  }, [text, maxHeight]);

  useEffect(() => {
    const a = area.current!;
    a.focus();
    a.setSelectionRange(a.value.length, a.value.length);
  }, [focusKey]);

  const add = async (files: File[]) => {
    if (!files.length) return;
    try {
      onPictures([...pictures, ...(await Promise.all(files.map(readPicture)))].slice(0, MAX_PICTURES));
    } catch (e) {
      toastError("That picture wasn't added", e);
    }
  };
  const empty = !text.trim() && !pictures.length;

  return (
    <div
      className="composer"
      data-over={over}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void add(picturesIn(e.dataTransfer));
      }}
      onClick={(e) => e.target === e.currentTarget && area.current?.focus()}
    >
      {pictures.length > 0 && (
        <div className="thumbs">
          {pictures.map((p, i) => (
            <div key={i} className="thumb">
              <img src={`data:${p.media_type};base64,${p.data}`} alt={`Picture ${i + 1}`} />
              <button type="button" aria-label={`Remove picture ${i + 1}`} onClick={() => onPictures(pictures.filter((_, j) => j !== i))}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        rows={rows}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        onChange={(e) => onText(e.target.value)}
        onPaste={(e) => {
          const files = picturesIn(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            void add(files);
          }
        }}
        onKeyDown={(e) => {
          // Enter sends, Shift+Enter starts a new line. While an accent or a character is being composed, Enter only ends that.
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!empty && !busy) onSend();
          }
        }}
      />
      <div className="composer-bar">
        <button type="button" className="icon-btn" aria-label="Add a picture" title="Add a picture" onClick={() => picker.current?.click()}>
          <ImagePlus size={17} />
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <span className="grow" />
        {actions ??
          (busy ? (
            <button type="button" className="send" aria-label="Stop" title="Stop" onClick={onStop}>
              <Square size={12} fill="currentColor" />
            </button>
          ) : (
            <button type="button" className="send" aria-label="Send" title="Send" disabled={empty} onClick={onSend}>
              <ArrowUp size={17} />
            </button>
          ))}
      </div>
    </div>
  );
}
