/** Other names an answer goes by on forms, for lists that write "IL", "USA" or "Bachelors". Compared whole, never as part of a word. */
import { normalize } from "./keys";

const STATES =
  "AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii," +
  "ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi," +
  "MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma," +
  "OR Oregon,PA Pennsylvania,PR Puerto Rico,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington," +
  "WV West Virginia,WI Wisconsin,WY Wyoming";

const FAMILIES: string[][] = [
  ...STATES.split(",").map((s) => [s.slice(0, 2), s.slice(3)]),
  ["United States", "United States of America", "USA", "US", "U.S.", "U.S.A."],
  ["United Kingdom", "UK", "U.K.", "Great Britain"],
  ["Freshman", "First year", "1st year", "Year 1"],
  ["Sophomore", "Second year", "2nd year", "Year 2"],
  ["Junior", "Third year", "3rd year", "Year 3"],
  ["Senior", "Fourth year", "4th year", "Year 4"],
];

const DEGREES: [RegExp, string[]][] = [
  [/^((b ?s|b ?a|b ?eng)\b|bachelor)/, ["Bachelors", "Bachelor's", "Bachelor", "Bachelor's Degree", "Bachelors Degree", "Bachelor Degree", "Undergraduate"]],
  [/^((m ?s|m ?a|m ?eng|mba)\b|master)/, ["Masters", "Master's", "Master", "Master's Degree", "Masters Degree", "Master Degree"]],
  [/^(ph ?d|doctor)/, ["Doctorate", "PhD", "Ph.D.", "Doctoral", "Doctoral Degree", "Doctor of Philosophy"]],
  [/^((a ?s|a ?a)\b|associate)/, ["Associates", "Associate's", "Associate", "Associate's Degree", "Associates Degree", "Associate Degree"]],
  [/high school|\bged\b/, ["High School", "High School Diploma", "GED", "High School Diploma or GED", "High School or Equivalent"]],
];

const lookup = new Map<string, string[]>();
for (const family of FAMILIES) {
  const names = family.map(normalize);
  for (const name of names) lookup.set(name, names);
}

export function otherNames(answer: string): string[] {
  const text = normalize(answer);
  return lookup.get(text) ?? DEGREES.find(([pattern]) => pattern.test(text))?.[1].map(normalize) ?? [];
}
