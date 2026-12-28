/** The little Markdown a chat reply uses: paragraphs, lists, headings, code, bold, italics and links. */
import { Fragment, type MouseEvent, type ReactNode } from "react";
import { api } from "./api";

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|[*_](?!\s)([^*_\n]+)[*_](?![\w*])/g;

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const [whole, bold, code, label, url, italic] = m;
    // A star or underscore inside a word, or with a space before it closes, is only a character.
    if (italic !== undefined && (/[\w*]/.test(text[m.index - 1] ?? " ") || /\s$/.test(italic))) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = m.index;
    if (bold !== undefined) out.push(<strong key={key}>{inline(bold)}</strong>);
    else if (code !== undefined) out.push(<code key={key}>{code}</code>);
    else if (italic !== undefined) out.push(<em key={key}>{italic}</em>);
    else {
      const open = (e: MouseEvent) => {
        e.preventDefault();
        void api.openUrl(url);
      };
      out.push(
        <a key={key} href={url} onClick={open}>
          {label}
        </a>,
      );
    }
    last = m.index + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { kind: "p"; lines: string[] } | { kind: "h"; text: string } | { kind: "ul" | "ol"; items: string[] } | { kind: "code"; text: string };

export function blocks(text: string): Block[] {
  const out: Block[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const last = out[out.length - 1];
    if (line.trimStart().startsWith("```")) {
      const from = i + 1;
      while (++i < lines.length && !lines[i].trimStart().startsWith("```"));
      out.push({ kind: "code", text: lines.slice(from, i).join("\n") });
      continue;
    }
    const heading = /^#{1,4}\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const number = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) out.push({ kind: "p", lines: [] });
    else if (heading) out.push({ kind: "h", text: heading[1] });
    else if (bullet || number) {
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? number)![1];
      if (last?.kind === kind) last.items.push(item);
      else out.push({ kind, items: [item] });
    } else if ((last?.kind === "ul" || last?.kind === "ol") && /^\s+/.test(line)) last.items[last.items.length - 1] += ` ${line.trim()}`;
    else if (last?.kind === "p") last.lines.push(line);
    else out.push({ kind: "p", lines: [line] });
  }
  // Empty paragraphs only mark where one block ends and the next begins.
  return out.filter((b) => b.kind !== "p" || b.lines.length > 0);
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="prose">
      {blocks(text).map((b, i) => {
        if (b.kind === "code") return <pre key={i}>{b.text}</pre>;
        if (b.kind === "h") return <h4 key={i}>{inline(b.text)}</h4>;
        if (b.kind !== "p") {
          const List = b.kind;
          return <List key={i}>{b.items.map((item, j) => <li key={j}>{inline(item)}</li>)}</List>;
        }
        return (
          <p key={i}>
            {b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
