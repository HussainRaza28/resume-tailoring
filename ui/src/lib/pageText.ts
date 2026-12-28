/**
 * The words on a PDF page and where they are, worked out from pdf.js's text
 * pieces: which pieces make a row, where a row splits into a left and a right
 * part ("Acme" and "June 2025"), and how much of the page is used.
 */

/** One piece of text as pdf.js gives it, in PDF points from the bottom left. */
export interface TextPiece {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/** A run of words that reads as one thing, in points from the top left. */
export interface Segment {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  row: number;
}

export function segmentsOf(pieces: TextPiece[], pageHeight: number): Segment[] {
  const words = pieces
    .filter((p) => p.str.trim())
    .map((p) => ({ str: p.str, x: p.transform[4], base: p.transform[5], width: p.width, size: Math.abs(p.transform[3]) || p.height || 10 }));
  words.sort((a, b) => b.base - a.base || a.x - b.x);

  const rows: (typeof words)[] = [];
  for (const w of words) {
    const row = rows[rows.length - 1];
    // Raised text and mixed sizes sit a point or two off the baseline of their row.
    if (row && Math.abs(row[0].base - w.base) < Math.max(row[0].size, w.size) * 0.45) row.push(w);
    else rows.push([w]);
  }

  const out: Segment[] = [];
  rows.forEach((row, index) => {
    row.sort((a, b) => a.x - b.x);
    let run: typeof row = [];
    const end = () => {
      if (!run.length) return;
      const size = Math.max(...run.map((w) => w.size));
      const last = run[run.length - 1];
      let text = "";
      run.forEach((w, i) => {
        const gap = i ? w.x - (run[i - 1].x + run[i - 1].width) : 0;
        text += (gap > size * 0.12 && !text.endsWith(" ") && !w.str.startsWith(" ") ? " " : "") + w.str;
      });
      out.push({
        text: text.trim(),
        x: run[0].x,
        y: pageHeight - run[0].base - size * 0.95,
        width: last.x + last.width - run[0].x,
        height: size * 1.25,
        row: index,
      });
      run = [];
    };
    for (const w of row) {
      const before = run[run.length - 1];
      if (before && w.x - (before.x + before.width) > Math.max(before.size, w.size) * 2) end();
      run.push(w);
    }
    end();
  });
  return out;
}

/** Letters and digits only, the way the backend compares a click with the source. */
export const letters = (s: string) => Array.from(s.normalize("NFKC").toLowerCase()).filter((c) => /[\p{L}\p{N}]/u.test(c)).join("");

/** The segments that belong to one line of the resume, which can wrap over several rows. */
export function segmentsOfLine(segments: Segment[], clicked: number, lineText: string): number[] {
  const whole = letters(lineText);
  const fits = (i: number) => {
    const s = segments[i];
    return s !== undefined && letters(s.text).length > 0 && whole.includes(letters(s.text));
  };
  let from = clicked;
  let to = clicked;
  let text = letters(segments[clicked].text);
  while (fits(from - 1) && whole.includes(letters(segments[from - 1].text) + text)) text = letters(segments[--from].text) + text;
  while (fits(to + 1) && whole.includes(text + letters(segments[to + 1].text))) text += letters(segments[++to].text);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** The segments that show a changed line. Short ones are skipped, since a date alone could be any date. */
export function segmentsShowing(segments: Segment[], changed: string[]): Set<number> {
  const wanted = changed.map(letters).filter((t) => t.length > 5);
  const out = new Set<number>();
  segments.forEach((s, i) => {
    const text = letters(s.text);
    if (text.length > 5 && wanted.some((w) => w.includes(text) || (w.length > 11 && text.includes(w)))) out.add(i);
  });
  return out;
}

export interface Room {
  /** How far down the page the text reaches, 0 to 1 of the space inside the margins. */
  filled: number;
  /** Lines that still fit, or 0. */
  lines: number;
}

/**
 * How much room the first page has left. The bottom margin isn't in the PDF, so
 * it's taken to match the top one, within the range templates use.
 */
export function roomLeft(segments: Segment[], pageHeight: number): Room {
  if (!segments.length) return { filled: 0, lines: 0 };
  const top = Math.min(...segments.map((s) => s.y));
  const bottom = Math.max(...segments.map((s) => s.y + s.height));
  const margin = Math.min(54, Math.max(28, top));
  const limit = pageHeight - margin;
  const starts = Array.from(new Set(segments.map((s) => Math.round(s.y * 10) / 10))).sort((a, b) => a - b);
  const gaps = starts.slice(1).map((y, i) => y - starts[i]).filter((g) => g > 6).sort((a, b) => a - b);
  const step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 13;
  return {
    filled: Math.min(1, (bottom - top) / (limit - top)),
    lines: Math.max(0, Math.floor((limit - bottom) / step)),
  };
}
