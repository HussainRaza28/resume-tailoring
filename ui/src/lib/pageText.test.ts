import { describe, expect, it } from "vitest";
import { type TextPiece, letters, roomLeft, segmentsOf, segmentsOfLine, segmentsShowing } from "./pageText";

/** Text at x, y points from the bottom left, about 5 points a letter. */
const at = (str: string, x: number, y: number, size = 10): TextPiece => ({ str, transform: [size, 0, 0, size, x, y], width: str.length * 5, height: size });

const page = segmentsOf(
  [
    at("June 2025", 500, 700),
    at("Northwind", 40, 700),
    at("Logistics", 88, 700),
    at("Built a service that batches updates, cutting calls", 50, 686),
    at("from 12,000 to 3,000 per day", 50, 674),
    at("Added indexes to the shipment lookup query", 50, 660.4),
    at(" ", 300, 660),
  ],
  792,
);

describe("segmentsOf", () => {
  it("joins words on a row and splits where the row has a wide gap", () => {
    expect(page.map((s) => s.text)).toEqual([
      "Northwind Logistics",
      "June 2025",
      "Built a service that batches updates, cutting calls",
      "from 12,000 to 3,000 per day",
      "Added indexes to the shipment lookup query",
    ]);
    expect(page[0].row).toBe(page[1].row);
  });

  it("keeps pieces of one word together", () => {
    const [s] = segmentsOf([at("P", 40, 700), at("ostgreSQL", 45.2, 700)], 792);
    expect(s.text).toBe("PostgreSQL");
  });

  it("measures from the top", () => {
    expect(page[0].y).toBeLessThan(page[2].y);
    expect(page[0].y).toBeCloseTo(792 - 700 - 9.5);
  });
});

describe("finding a line's rows", () => {
  const line = "Built a service that batches updates, cutting calls from **12,000** to 3,000 per day";
  it("takes in every row a bullet wraps over, from either one", () => {
    expect(segmentsOfLine(page, 2, line)).toEqual([2, 3]);
    expect(segmentsOfLine(page, 3, line)).toEqual([2, 3]);
  });

  it("marks what changed and leaves short text alone", () => {
    expect([...segmentsShowing(page, [line])]).toEqual([2, 3]);
    expect([...segmentsShowing(page, ["2025"])]).toEqual([]);
  });

  it("compares letters only", () => {
    expect(letters("Node.js – 40% ﬁne")).toBe("nodejs40fine");
  });
});

describe("roomLeft", () => {
  const rows = (count: number) => segmentsOf(Array.from({ length: count }, (_, i) => at(`Line ${i} of the resume`, 40, 752 - i * 12)), 792);
  it("counts the lines that still fit", () => {
    const room = roomLeft(rows(40), 792);
    expect(room.lines).toBeGreaterThan(18);
    expect(room.lines).toBeLessThan(23);
    expect(room.filled).toBeGreaterThan(0.6);
    expect(room.filled).toBeLessThan(0.72);
  });

  it("says a full page is full", () => {
    expect(roomLeft(rows(60), 792)).toMatchObject({ lines: 0 });
    expect(roomLeft([], 792)).toEqual({ filled: 0, lines: 0 });
  });
});
