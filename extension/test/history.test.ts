/** The version history and backup files: what keeps a profile from getting lost. */
import { describe, expect, it, vi } from "vitest";
import { backupPath, backupText, makeBackup, readBackup, restoreBackup } from "../src/backup";
import { changes } from "../src/changes";
import { KEEP, type Version, addVersion } from "../src/history";
import { type Profile, emptyProfile, loadHistory, loadProfile, loadResume, saveProfile, saveResume } from "../src/profile";
import { memoryStore } from "./memoryStore";
import { PROFILE } from "./sampleProfile";

const MINUTE = 60_000;
const NOON = new Date(2026, 5, 1, 12).getTime();
const named = (firstName: string): Profile => ({ ...emptyProfile(), firstName });

describe("version history", () => {
  it("makes one version of what's typed in one sitting, and a new one later", () => {
    let history: Version[] = [];
    history = addVersion(history, undefined, named("J"), "Edited", NOON);
    history = addVersion(history, named("J"), named("Jo"), "Edited", NOON + MINUTE);
    expect(history.map((v) => v.profile.firstName)).toEqual(["Jo"]);
    history = addVersion(history, named("Jo"), named("Jordan"), "Edited", NOON + 11 * MINUTE);
    expect(history.map((v) => v.profile.firstName)).toEqual(["Jordan", "Jo"]);
  });

  it("starts a new version whenever something is removed or cleared, so it can be brought back", () => {
    let history = addVersion([], undefined, PROFILE, "Edited", NOON);
    history = addVersion(history, PROFILE, { ...PROFILE, work: PROFILE.work.slice(1) }, "Edited", NOON + 1_000);
    history = addVersion(history, PROFILE, { ...PROFILE, work: PROFILE.work.slice(1), email: "" }, "Edited", NOON + 2_000);
    expect(history).toHaveLength(3);
    expect(history[2].profile).toEqual(PROFILE);
  });

  it("keeps a profile saved before there was a history, and doesn't save the same thing twice", () => {
    const history = addVersion([], PROFILE, named("Jo"), "Added from Tailor", NOON);
    expect(history.map((v) => v.what)).toEqual(["Added from Tailor", "Before version history"]);
    expect(history[1].profile).toEqual(PROFILE);
    expect(addVersion(history, named("Jo"), named("Jo"), "Edited", NOON + MINUTE)).toBe(history);
  });

  it("stops at a limit", () => {
    let history: Version[] = [];
    for (let i = 0; i < KEEP + 20; i++) history = addVersion(history, undefined, named(`v${i}`), "Edited", NOON + i * 20 * MINUTE);
    expect(history).toHaveLength(KEEP);
    expect(history[0].profile.firstName).toBe(`v${KEEP + 19}`);
  });

  it("is written by every save", async () => {
    const store = memoryStore();
    await saveProfile(named("Jo"), "Edited", store);
    await saveProfile(PROFILE, "Added from Tailor", store);
    expect((await loadHistory(store)).map((v) => v.what)).toEqual(["Added from Tailor", "Edited"]);
    expect(await loadProfile(store)).toEqual(PROFILE);
  });

  it("names what changed, in the profile page's words", () => {
    const after = { ...PROFILE, phone: "555-0100", answers: [{ question: "Shirt size", answer: "M" }], questions: { ...PROFILE.questions, salary: "$35 an hour" }, work: [PROFILE.work[0]] };
    expect(changes(PROFILE, after).map((c) => [c.label, c.now])).toEqual([
      ["Phone number", "555-0100"],
      ["Role 2", "Removed"],
      ["Pay you're looking for", "$35 an hour"],
      ["Shirt size", "M"],
    ]);
    expect(changes(PROFILE, PROFILE)).toEqual([]);
  });
});

describe("backup files", () => {
  const RESUME = { name: "Jordan.pdf", type: "application/pdf", size: 4, dataUrl: "data:application/pdf;base64,JVBERg==" };

  async function filled() {
    const store = memoryStore();
    await saveProfile(named("Jo"), "Edited", store);
    await saveProfile(PROFILE, "Added from Tailor", store);
    await saveResume(RESUME, store);
    await store.set({ settings: { debug: true } });
    return store;
  }

  it("bring everything back in an empty extension", async () => {
    const text = backupText(await makeBackup(await filled()));
    const store = memoryStore();
    await restoreBackup(readBackup(text)!, store);
    expect(await loadProfile(store)).toEqual(PROFILE);
    expect(await loadResume(store)).toEqual(RESUME);
    expect(store.data.settings).toEqual({ debug: true });
    expect((await loadHistory(store)).map((v) => v.what)).toEqual(["Added from Tailor", "Edited"]);
  });

  it("don't lose what's already in one that isn't empty", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOON });
    const backup = readBackup(backupText(await makeBackup(await filled())))!;
    vi.setSystemTime(NOON + 60 * MINUTE);
    const store = memoryStore();
    await saveProfile(named("Typed since"), "Edited", store);
    await restoreBackup({ ...backup, resume: null }, store);
    expect(await loadProfile(store)).toEqual(PROFILE);
    const history = await loadHistory(store);
    expect(history[0].what).toBe("Restored from a backup file");
    expect(history.map((v) => v.profile.firstName)).toContain("Typed since");
    vi.useRealTimers();
  });

  it("can be a bare copy of version 1.0's storage", () => {
    const old = { profile: { firstName: "Jordan", questions: { heardFrom: "Referral" }, needsSponsorship: "No" }, resume: RESUME, settings: { realTyping: false } };
    const backup = readBackup(JSON.stringify(old))!;
    expect(backup.profile).toMatchObject({ firstName: "Jordan", sponsorshipNow: "No", answers: [] });
    expect(backup.profile.questions).toMatchObject({ heardFrom: "Referral", salary: "" });
    expect(backup.resume).toEqual(RESUME);
  });

  it("are told apart from Tailor's own export and from anything else", () => {
    expect(readBackup('{"format":"tailor-autofill-profile","version":1,"profile":{}}')).toBeNull();
    expect(readBackup('{"a":1}')).toBeNull();
    expect(readBackup("not json")).toBeNull();
    expect(() => readBackup('{"format":"tailor-autofill-backup","version":2,"profile":{}}')).toThrow(/newer/);
  });

  it("fit the size Chrome allows by leaving out old versions and the resume, never the profile", async () => {
    const backup = await makeBackup(await filled());
    const big = { ...backup, resume: { ...RESUME, dataUrl: "x".repeat(50_000) } };
    const text = backupText(big, 30_000);
    expect(text.length).toBeLessThan(30_000);
    expect(readBackup(text)).toMatchObject({ profile: PROFILE, resume: null });
  });

  it("have a name of their own for each install and month, so a new install can't write over an old backup", () => {
    const at = new Date(2026, 11, 28);
    expect(backupPath("a1b2", at)).toBe("Tailor Autofill/Autofill backup 2026-12 a1b2.json");
    expect(backupPath("c3d4", at)).not.toBe(backupPath("a1b2", at));
  });
});
