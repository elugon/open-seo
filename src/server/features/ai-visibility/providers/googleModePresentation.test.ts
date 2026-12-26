import { expect, it } from "vitest";
import { googleModePresentation } from "./googleModePresentation";

it.each([
  [
    "- [Sport](https://app.test) ** (NTC):** Fit**:**",
    "- [Sport](https://app.test) (NTC): Fit:",
  ],
  [
    "1. Seven** (7-Minute Workout)** — Best",
    "1. Seven (7-Minute Workout) — Best",
  ],
  ["Täglich**: 10 Minuten**", "Täglich: 10 Minuten"],
  ["Plan ** (App One or App+)**", "Plan (App One or App+)"],
  [
    "** **Calistree**, **Boostcamp** and **8x3**** are apps.",
    "**Calistree**, **Boostcamp** and **8x3** are apps.",
  ],
  ["También ** revisa **estos pasos****.", "También revisa **estos pasos**."],
  [
    "Try ** [A](https://a.test) and [B](https://b.test)** today.",
    "Try [A](https://a.test) and [B](https://b.test) today.",
  ],
  [
    "[A](https://a.test) **** [B](https://b.test)",
    "[A](https://a.test) [B](https://b.test)",
  ],
  [
    "| App | Price |\n|---|---|\n| X** (Pro)** | €3 |",
    "| App | Price |\n|---|---|\n| X (Pro) | €3 |",
  ],
])("removes only stray Google delimiters in %s", (source, expected) => {
  expect(googleModePresentation(source)).toBe(expected);
  expect(googleModePresentation(expected)).toBe(expected);
});

const table = "| App | Price |\n|---|---|\n| Basic | €3 |\n";
it("recovers a displaced price when only one separator splits a bold name", () => {
  const source = table + "| **Run | Daily** | Free |";
  const expected = table + "| **Run \\| Daily** | Free |";
  expect(googleModePresentation(source)).toBe(expected);
  expect(googleModePresentation(expected)).toBe(expected);
});

it.each([
  "**Correct** *emphasis* VERI*FACTU\n\n****",
  "2**3 + x ** y ** z, x**(y)**z",
  "x ** y** + 1",
  "x ** (a + b)** 2",
  "x ** (a - b)** 2",
  "base ** (a - b)** exponent",
  "base** (factor)** other",
  "2 ** (n)** 3",
  "Foo ** (a / b)** 2",
  "Use ** and close with**.",
  "- ** [test]: /url**\n\n[test]",
  "- ** [x] weird**",
  "Say “** this literally**” and use \\*\\*",
  "Use `App** (Pro)**` or [App** (Pro)**](https://a.test/**) or ![App**:**](x)",
  "~~~md\nTest**:**\n~~~",
  "One** (first)\n\ntwo**",
  "- One** (first)\n- two**",
  table + "| **Run | Daily** |",
  table + "| **Run | Daily** | **Free | Today** |",
  table + "| **[Run | Daily**](url) | Free |",
  table + "| **Run | Daily** | Free |\n| short |",
  table + "| **Run | Daily** | Free |\n| **A | B** | Free |",
  table + "| App** (Pro) | Price** |",
])("preserves valid or ambiguous Markdown in %s", (source) => {
  expect(googleModePresentation(source)).toBe(source);
});
