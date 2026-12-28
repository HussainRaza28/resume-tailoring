import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />).replace(/^<div class="prose">|<\/div>$/g, "");

describe("Markdown", () => {
  it("shows paragraphs, lists and headings", () => {
    expect(html("One\ntwo\n\nThree")).toBe("<p>One<br/>two</p><p>Three</p>");
    expect(html("Here:\n- a\n- b\n  more\n\n1. x\n2. y")).toBe("<p>Here:</p><ul><li>a</li><li>b more</li></ul><ol><li>x</li><li>y</li></ol>");
    expect(html("### Next\ntext")).toBe("<h4>Next</h4><p>text</p>");
  });

  it("shows bold, italics, code and links", () => {
    expect(html("**Cut** the *old* `\\item` line")).toBe("<p><strong>Cut</strong> the <em>old</em> <code>\\item</code> line</p>");
    expect(html("[Apply](https://a.example/x)")).toBe('<p><a href="https://a.example/x">Apply</a></p>');
  });

  it("leaves names with underscores and lone stars alone", () => {
    expect(html("base_resume_v2 and 3 * 4 * 5")).toBe("<p>base_resume_v2 and 3 * 4 * 5</p>");
  });

  it("never runs HTML or script links from a reply", () => {
    expect(html("<img src=x onerror=alert(1)>")).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
    expect(html("[x](javascript:alert(1))")).not.toContain("<a");
  });

  it("copes with a code block that is still arriving", () => {
    expect(html("```latex\n\\item{a}")).toBe("<pre>\\item{a}</pre>");
  });
});
