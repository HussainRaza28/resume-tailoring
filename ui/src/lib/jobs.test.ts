import { describe, expect, it } from "vitest";
import type { Listing } from "./api";
import { NO_FILTERS, filterListings, forYou, matches, placeLabel } from "./jobs";

const now = new Date("2026-12-28T12:00:00Z");
const listing = (part: Partial<Listing>): Listing => ({
  id: part.url ?? `${part.company}-${part.role}`,
  company: "Acme",
  role: "Software Intern",
  locations: ["New York, NY"],
  date_posted: "2026-12-28",
  url: "https://jobs.example.com/1",
  sources: ["simplify"],
  first_seen_at: "",
  advanced_degree: false,
  us: true,
  new_grad: false,
  posted_at: "",
  pay: "",
  skills: [],
  visa: "",
  ...part,
});

describe("searching", () => {
  it("wants every word, anywhere in the listing", () => {
    const x = listing({ company: "Harbor Robotics", role: "Fleet Engineering Intern", locations: ["Pittsburgh, PA"], skills: ["Python"] });
    expect(matches(x, "harbor python")).toBe(true);
    expect(matches(x, "PITTSBURGH fleet")).toBe(true);
    expect(matches(x, "harbor java")).toBe(false);
    expect(matches(x, "  ")).toBe(true);
  });

  it("leaves out what follows a minus", () => {
    const x = listing({ role: "Hardware Intern" });
    expect(matches(x, "intern -hardware")).toBe(false);
    expect(matches(x, "intern -software")).toBe(true);
    expect(matches(x, "intern -")).toBe(true);
  });
});

describe("filters", () => {
  const all = [
    listing({ id: "intern" }),
    listing({ id: "grad", new_grad: true }),
    listing({ id: "phd", advanced_degree: true }),
    listing({ id: "abroad", us: false }),
    listing({ id: "old", date_posted: "2026-11-02" }),
    listing({ id: "story", sources: ["zero2sudo", "live"] }),
  ];
  const ids = (f: Partial<typeof NO_FILTERS>, fresh = new Set<string>()) => filterListings(all, { ...NO_FILTERS, ...f }, fresh, now).map((x) => x.id);

  it("starts with US internships a student can apply to", () => {
    expect(ids({})).toEqual(["intern", "old", "story"]);
  });

  it("narrows by type, list, date and what's new", () => {
    expect(ids({ kind: "new_grad" })).toEqual(["grad"]);
    expect(ids({ kind: "any", usOnly: false, advanced: true })).toHaveLength(all.length);
    expect(ids({ source: "zero2sudo" })).toEqual(["story"]);
    expect(ids({ days: 7 })).toEqual(["intern", "story"]);
    expect(ids({ fresh: true }, new Set(["old"]))).toEqual(["old"]);
  });
});

describe("the short list on Home", () => {
  it("puts hand-picked roles and shared skills first, one per company", () => {
    const all = [
      listing({ company: "None in common", url: "a", skills: ["Verilog"] }),
      listing({ company: "Unknown", url: "b" }),
      listing({ company: "Two", url: "c", skills: ["Python", "SQL", "Go"] }),
      listing({ company: "Two", url: "d", role: "Another", skills: ["Python"] }),
      listing({ company: "Picked", url: "e", sources: ["zero2sudo"] }),
      listing({ company: "Taken", url: "f", skills: ["Python", "SQL"] }),
      listing({ company: "Old", url: "g", skills: ["Python", "SQL"], date_posted: "2026-12-01" }),
    ];
    const shown = forYou(all, ["python", "SQL"], "intern", (url) => url === "f", 5, now);
    expect(shown.map((x) => x.url)).toEqual(["e", "c", "b"]);
  });
});

it("shortens a list of places", () => {
  expect(placeLabel(["Austin, Texas, United States"])).toBe("Austin, Texas");
  expect(placeLabel(["Austin, TX", "Denver, CO", "Remote"])).toBe("Austin, TX and 2 more");
  expect(placeLabel([])).toBe("");
});
