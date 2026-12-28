import { describe, expect, it } from "vitest";
import { ago, daysUntil, dueLabel, money, plural, shortDate, today } from "./format";

const now = new Date(2026, 11, 28, 9, 30);

describe("dates", () => {
  it("says how long ago in the words people use", () => {
    const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
    expect(ago(at(0), now)).toBe("just now");
    expect(ago(at(12), now)).toBe("12 min ago");
    expect(ago(at(3 * 60 + 5), now)).toBe("3 h ago");
    expect(ago(at(30 * 60), now)).toBe("yesterday");
    expect(ago(at(24 * 60 * 5), now)).toBe(shortDate(at(24 * 60 * 5), now));
    expect(ago("not a date", now)).toBe("");
  });

  it("counts days by the calendar, not by 24 hours", () => {
    expect(today(now)).toBe("2026-12-28");
    expect(daysUntil("2026-12-29", new Date(2026, 11, 28, 23, 59))).toBe(1);
    expect(["2026-12-28", "2026-12-29", "2027-01-03", "2026-12-27", "2026-12-20"].map((d) => dueLabel(d, now))).toEqual([
      "today",
      "tomorrow",
      "in 6 days",
      "1 day late",
      "8 days late",
    ]);
  });

  it("adds the year only when it isn't this one", () => {
    expect(shortDate("2026-12-01", now)).not.toContain("2026");
    expect(shortDate("2025-12-01", now)).toContain("2025");
    expect(shortDate("soon", now)).toBe("soon");
  });
});

it("writes amounts and counts", () => {
  expect([money(0), money(0.004), money(1.234)]).toEqual(["$0.00", "under $0.01", "$1.23"]);
  expect([plural(1, "line"), plural(2, "line"), plural(1200, "role")]).toEqual(["1 line", "2 lines", `${(1200).toLocaleString()} roles`]);
});
