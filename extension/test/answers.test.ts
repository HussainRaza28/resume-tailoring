/** The person's own questions and answers: matching, filling, and keeping new ones. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findAnswer, isPrivate, keep, withAnswer, worthKeeping } from "../src/fill/answers";
import { fillPage, looksLikeApplication } from "../src/fill/engine";
import HOSTS from "../src/fill/hosts.json";
import { bestChoice, keyForAttributes, keyForLabel } from "../src/fill/keys";
import { LOOK_AFTER_MS, keepPage, watchAnswers } from "../src/fill/learn";
import { onJobSite, siteFor } from "../src/fill/sites";
import { type Profile, type SavedAnswer, emptyProfile } from "../src/profile";
import { summaryText, reportGroups } from "../src/summary";
import { PROFILE } from "./sampleProfile";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const value = (selector: string) => $<HTMLInputElement>(selector).value;
const with_ = (answers: SavedAnswer[]): Profile => ({ ...PROFILE, answers });

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("finding a saved answer", () => {
  const answers = [
    { question: "How many hours a week can you work?", answer: "20" },
    { question: "Shirt size", answer: "M" },
    { question: "Why do you want to work at Northwind?", answer: "Because of the maps." },
    { question: "Have you worked with Kubernetes?", answer: "Yes" },
    { question: "Empty", answer: " " },
  ];

  it("takes the same question in slightly other words", () => {
    expect(findAnswer("How many hours per week can you work? *", answers)).toMatchObject({ answer: "20" });
    expect(findAnswer("how many hours a week can you work", answers)).toEqual({ answer: "20", same: true });
    expect(findAnswer("Hours you can work a week", answers)).toEqual({ answer: "20", same: true });
    expect(findAnswer("What is your shirt size?", answers)).toEqual({ answer: "M", same: true });
    expect(findAnswer("Preferred T-shirt size (unisex)", [{ question: "T-shirt size", answer: "M" }])).toEqual({ answer: "M", same: false });
  });

  it("doesn't take another question for it", () => {
    expect(findAnswer("Why do you want to work at Acme Robotics?", answers)).toBeNull();
    expect(findAnswer("Have you not worked with Kubernetes?", answers)).toBeNull();
    expect(findAnswer("Have you worked with Terraform?", answers)).toBeNull();
    expect(findAnswer("Can you work 40 hours a week?", [{ question: "Can you work 20 hours a week?", answer: "Yes" }])).toBeNull();
    expect(findAnswer("Empty", answers)).toBeNull();
    expect(findAnswer("", answers)).toBeNull();
  });

  it("never keeps what's private", () => {
    for (const label of ["Social Security Number", "SSN (last 4)", "Date of birth", "Bank account number", "Password", "Driver's license number", "Signature", "Passport no."]) {
      expect(isPrivate(label), label).toBe(true);
      expect(worthKeeping(label, "123"), label).toBe(false);
    }
    expect(isPrivate("Do you have a driver's license?")).toBe(false);
  });

  it("changes an answer in place and adds a new one at the end", () => {
    const list = [{ question: "Shirt size?", answer: "M" }];
    expect(withAnswer(list, "What is your shirt size", "L")).toEqual([{ question: "Shirt size?", answer: "L" }]);
    expect(withAnswer(list, "Shoe size", "9")).toHaveLength(2);
    expect(withAnswer(list, "Shirt size", "M")).toBeNull();
  });
});

const EXTRA = `
  <form>
    <label for="a">Full name</label><input id="a">
    <label for="b">Email</label><input id="b" type="email">
    <label for="c">How many hours per week can you work?</label><input id="c">
    <label for="d">What are your pay expectations?</label><input id="d" type="number">
    <label for="e">Which team interests you?</label>
    <select id="e"><option value="">Choose</option><option>Maps</option><option>Payments</option></select>
    <label for="f">Why Northwind?</label><textarea id="f"></textarea>
    <fieldset><legend>Which languages do you use daily?</legend>
      <label><input type="checkbox" name="l" value="1">Python</label><label><input type="checkbox" name="l" value="2">Go</label><label><input type="checkbox" name="l" value="3">Java</label>
    </fieldset>
    <label for="g">Social Security Number</label><input id="g">
    <label><input id="terms" type="checkbox">I agree to the terms</label>
  </form>`;

describe("filling with saved answers", () => {
  it("answers what the profile has no field for, and says where the answers came from", async () => {
    document.body.innerHTML = EXTRA;
    const report = await fillPage(
      document,
      {
        ...with_([
          { question: "How many hours a week can you work?", answer: "20" },
          { question: "Which team interests you?", answer: "Maps" },
          { question: "Why Northwind?", answer: "Because of the maps." },
          { question: "Which languages do you use daily?", answer: "Python\nGo" },
        ]),
        questions: { ...PROFILE.questions, salary: "$35 an hour" },
      },
      null,
      null,
    );
    expect(["#a", "#b", "#c", "#d", "#e", "#f"].map(value)).toEqual(["Jordan Sample", "jordan.sample@example.com", "20", "35", "Maps", "Because of the maps."]);
    expect(Array.from(document.querySelectorAll<HTMLInputElement>("[name='l']"), (x) => x.checked)).toEqual([true, true, false]);
    expect(report.left.map((el) => el.id)).toEqual(["g", "terms"]);
    expect(reportGroups(report)[0]).toMatchObject({ title: "From your saved answers", labels: expect.arrayContaining(["Which team interests you?"]) });
    expect(summaryText(report)).toBe("Filled 7 fields, 2 left for you");
  });

  it("goes by the person's own answer over the profile's, for the very same question only", async () => {
    document.body.innerHTML = `<label for="a">How did you hear about this job?</label><input id="a"><label for="b">Tell us why you want this</label><textarea id="b"></textarea>`;
    await fillPage(document, with_([{ question: "How did you hear about this job?", answer: "A friend" }, { question: "Tell us why you want this role", answer: "No" }]), null, null);
    expect([value("#a"), value("#b")]).toEqual(["A friend", ""]);
  });
});

describe("keeping answers", () => {
  it("keeps what the person answers after an Autofill, once they've left the box", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      document.body.innerHTML = EXTRA;
      const report = await fillPage(document, PROFILE, null, null);
      const got: string[][] = [];
      const stop = watchAnswers(report.unanswered!, report.labels!, null, (label, _key, answer) => got.push([label, answer]));
      const hours = $<HTMLInputElement>("#c");
      hours.focus();
      hours.value = "2";
      hours.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(LOOK_AFTER_MS + 50);
      expect(got).toEqual([]);
      hours.value = "20";
      hours.blur();
      $<HTMLSelectElement>("#e").value = "Payments";
      $("#e").dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelectorAll<HTMLInputElement>("[name='l']")[2].click();
      await vi.advanceTimersByTimeAsync(LOOK_AFTER_MS + 50);
      expect(got).toEqual([
        ["How many hours per week can you work?", "20"],
        ["Which team interests you?", "Payments"],
        ["Which languages do you use daily?", "Java"],
      ]);
      stop();
      hours.value = "30";
      hours.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(LOOK_AFTER_MS + 50);
      expect(got).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves a whole page someone filled in themselves, without what's private or a consent", () => {
    document.body.innerHTML = EXTRA;
    $<HTMLInputElement>("#b").value = "jo@example.com";
    $<HTMLInputElement>("#c").value = "20";
    $<HTMLSelectElement>("#e").value = "Maps";
    $<HTMLInputElement>("#g").value = "000-00-0000";
    $<HTMLInputElement>("#terms").checked = true;
    const { profile, labels } = keepPage(document, emptyProfile(), null);
    expect(labels).toEqual(["Email", "How many hours per week can you work?", "Which team interests you?"]);
    // An email is the profile's own field, so that's where it goes.
    expect(profile.email).toBe("jo@example.com");
    expect(profile.answers).toEqual([
      { question: "How many hours per week can you work?", answer: "20" },
      { question: "Which team interests you?", answer: "Maps" },
    ]);
    expect(keepPage(document, profile, null).labels).toEqual([]);
  });

  it("leaves roles and schools to their own entries", () => {
    expect(keep(emptyProfile(), "Company", "workCompany", "Northwind")).toBeNull();
    document.body.innerHTML = `<section><h3>Work Experience</h3><label for="a">Team size</label><input id="a" value="5"></section>`;
    expect(keepPage(document, emptyProfile(), null).labels).toEqual([]);
  });
});

describe("sites it wasn't written for", () => {
  it("reads a field's own name when the page doesn't label it", () => {
    const input = (html: string) => {
      document.body.innerHTML = html;
      return keyForAttributes($("input"));
    };
    expect(input(`<input autocomplete="section-a given-name">`)).toBe("firstName");
    expect(input(`<input name="candidate[last_name]">`)).toBe("lastName");
    expect(input(`<input id="applicantEmail">`)).toBe("email");
    expect(input(`<input name="lname">`)).toBe("lastName");
    // Only names and contact details are taken on the page's code alone.
    expect(input(`<input name="veteran_flag">`)).toBeNull();
    expect(input(`<input name="q_1182">`)).toBeNull();
  });

  it("fills two boxes under one Name label with the first and last name", async () => {
    document.body.innerHTML = `<div class="field"><div class="label">Name</div><input autocomplete="given-name"><input autocomplete="family-name"></div>`;
    await fillPage(document, PROFILE, null, null);
    expect(Array.from(document.querySelectorAll("input"), (x) => x.value)).toEqual(["Jordan", "Sample"]);
  });

  it("fills inputs inside web components", async () => {
    const component = (label: string, inner: string) => {
      const host = document.createElement("spl-input");
      host.setAttribute("label", label);
      host.attachShadow({ mode: "open" }).innerHTML = inner;
      document.body.append(host);
      return host.shadowRoot!.querySelector("input")!;
    };
    const first = component("First name", `<input>`);
    const email = component("", `<label for="x">Email</label><input id="x">`);
    const hidden = component("Last name", `<input>`);
    (hidden.getRootNode() as ShadowRoot).host.setAttribute("hidden", "");
    await fillPage(document, PROFILE, null, null);
    expect([first.value, email.value, hidden.value]).toEqual(["Jordan", "jordan.sample@example.com", ""]);
  });

  it("answers long yes or no questions, but not ones that are an agreement", async () => {
    const long = "Will you now or in the future require sponsorship for employment visa status (for example, H-1B status) to work legally for this company in the United States?";
    const pick = (id: string, label: string) => `<label for="${id}">${label}</label><select id="${id}"><option value="">Select</option><option>Yes</option><option>No</option></select>`;
    document.body.innerHTML = pick("a", long) + pick("b", "By choosing yes I certify that I am at least 18 years old") + pick("c", "Are you at least 18 years old?");
    await fillPage(document, PROFILE, null, null);
    expect(["#a", "#b", "#c"].map(value)).toEqual(["No", "", "Yes"]);
  });

  it("tells an application from other forms with a name and an email", () => {
    const form = (extra: string) => `<label for="n">Name</label><input id="n"><label for="e">Email</label><input id="e"><label for="p">Phone</label><input id="p">${extra}`;
    const looks = (html: string) => ((document.body.innerHTML = html), looksLikeApplication(document));
    expect(looks(form(""))).toBe(false);
    expect(looks(form(`<label for="c">Card number</label><input id="c">`))).toBe(false);
    expect(looks(form(`<label for="r">Resume</label><input id="r" type="file">`))).toBe(true);
    expect(looks(form(`<label for="l">LinkedIn profile</label><input id="l">`))).toBe(true);
  });

  it("knows the job sites the button shows up on", () => {
    expect(onJobSite("https://careers-acme.icims.com/jobs/1/apply")).toBe(true);
    expect(onJobSite("https://apply.workable.com/acme/j/1/apply/")).toBe(true);
    expect(onJobSite("https://noticims.com/")).toBe(false);
    expect(HOSTS.length).toBeGreaterThan(40);
    for (const url of ["https://acme.wd5.myworkdayjobs.com/x", "https://jobs.lever.co/x", "https://jobs.ashbyhq.com/x", "https://x.jobs.hr.cloud.sap/"]) {
      expect(siteFor(url), url).not.toBeNull();
      expect(onJobSite(url), url).toBe(true);
    }
  });
});

describe("other names for an answer", () => {
  it("finds states, countries, degrees and school years by their other names", () => {
    expect(bestChoice(["IA", "ID", "IL", "IN"], "Indiana")).toBe(3);
    expect(bestChoice(["IA", "ID", "IL", "IN"], "Illinois")).toBe(2);
    expect(bestChoice(["Illinois", "Indiana"], "IN")).toBe(1);
    expect(bestChoice(["Australia", "USA"], "United States")).toBe(1);
    expect(bestChoice(["Associate's Degree", "Bachelor's Degree"], "B.S. in Computer Science")).toBe(1);
    expect(bestChoice(["Bachelor's Degree", "Bachelor of Science (BS)"], "Bachelor of Science")).toBe(1);
    expect(bestChoice(["1st year", "2nd year", "3rd year"], "Junior")).toBe(2);
    expect(bestChoice(["IA", "ID"], "Illinois")).toBe(-1);
  });

  it("reads the newer questions", () => {
    expect(keyForLabel("What are your pronouns?")).toBe("pronouns");
    expect(keyForLabel("What are your salary expectations?")).toBe("salary");
    expect(keyForLabel("Are you able to work on-site in Chicago 3 days a week?")).toBe("onsite");
    expect(keyForLabel("What year are you in school?")).toBe("classStanding");
    expect(keyForLabel("Highest level of education completed")).toBe("highestEducation");
    expect(keyForLabel("Do you have any relatives working here?")).toBe("relatives");
    expect(keyForLabel("Years of professional experience")).toBe("yearsExperience");
    expect(keyForLabel("Do you identify as transgender?")).toBe("transgender");
    expect(keyForLabel("Gender identity")).toBe("gender");
    // About one tool, or a number of months: not these.
    expect(keyForLabel("How many years of experience do you have with Python?")).toBeNull();
    expect(keyForLabel("Have you applied in the last 18 months?")).toBeNull();
    expect(keyForLabel("Driver's license number")).toBeNull();
  });
});

it("the built manifest covers every listed host, and has the key that keeps its ID the same", () => {
  const manifest = JSON.parse(readFileSync(join(process.cwd(), "static", "manifest.json"), "utf8"));
  expect(manifest.key).toMatch(/^MIIB/);
  expect(readFileSync(join(process.cwd(), "build.mjs"), "utf8")).toContain("src/fill/hosts.json");
});
