import { describe, expect, it } from "vitest";
import {
  checkSimpleMarkdown,
  escapeSimpleMarkdown,
} from "../src/simple-markdown.ts";

// Each case follows a rule in BankID's guide "Formatting descriptive text:
// syntax, special characters and rendering".
describe("checkSimpleMarkdown", () => {
  it.each([
    ["plain text", "Hello there"],
    ["an empty text", ""],
    ["headings of levels 1 to 3", "# One\n## Two\n### Three"],
    ["a thematic break, with trailing whitespace", "Above\n---  \nBelow"],
    ["an unsorted list", "+ First\n+ Second"],
    [
      "a sorted list with gaps and duplicates",
      "+1 One\n+3 Three\n+3 Again\n+0 Zero",
    ],
    ["two lists separated by an empty line", "+ a\n\n+ b"],
    ["a phone number, which reads as list item 46", "+46 70 123"],
    ["bold text", "I accept *agreement 1234*."],
    [
      "bold text in a heading and a list item",
      "# *Loan*\n+ *Amount*: 1 000 kr",
    ],
    ["every escape", "\\# \\+ \\| \\* \\- \\\\"],
    ["escapes anywhere, such as in a date", "2026\\-12\\-03"],
    ["#, - and + that do not start a line", "a # b - c + d"],
    ["| in a paragraph", "a | b"],
    [
      "a table with alignment",
      "|Name|Amount|\n|:---|---:|\n|Loan|*100 kr*|\n|Fee|10 kr|",
    ],
    ["a table without data rows", "|A|B|\n|---|:-:|"],
    ["a table of 5 columns", "|1|2|3|4|5|\n|-|-|-|-|-|"],
    ["two tables separated by an empty line", "|A|\n|-|\n\n|B|\n|-|"],
    ["an escaped | in a cell", "|A\\|B|\n|-|"],
    ["CR, LF and CRLF line endings", "a\rb\nc\r\nd"],
    ["tabs and characters up to U+FFEF", "a\tb åäö €   ￯"],
    ["an escaped * before trailing whitespace", "a \\*  "],
    [
      "U+2028 and U+2029 in a heading and a list item",
      "# A\u2028B\n+ A\u2029B\n+1 C\u2028D",
    ],
    ["a table cell that is all bold, in two runs", "|*Total* *SEK*|\n|-|"],
  ])("accepts %s", (_, text) => {
    expect(checkSimpleMarkdown(text)).toBeUndefined();
  });

  it.each([
    ["**bold**", "**bold**", 1, "bold text must not be empty"],
    ["an unclosed *", "a *b", 1, "bold text must end with * on the same line"],
    ["a * at the end", "a *", 1, "bold text must end with * on the same line"],
    [
      "bold over two lines",
      "*a\nb*",
      1,
      "bold text must end with * on the same line",
    ],
    [
      "whitespace after an opening *",
      "* fat cat*",
      1,
      "a * that starts bold text must not be followed by whitespace",
    ],
    [
      "whitespace before a closing *",
      "*fat cat *",
      1,
      "a * that ends bold text must not follow whitespace",
    ],
    [
      "an escape of another character",
      "\\a",
      1,
      "a \\ may only come before one of # + | * - \\",
    ],
    [
      "a \\ at the end of a line",
      "a\\",
      1,
      "a \\ may only come before one of # + | * - \\",
    ],
    [
      "four #",
      "#### Four",
      1,
      "a heading is one to three #, a space and the heading text",
    ],
    [
      "# without a space",
      "#Heading",
      1,
      "a heading is one to three #, a space and the heading text",
    ],
    ["a heading without text", "Text\n#  ", 2, "a heading needs text"],
    [
      "a line starting with - that is not a break",
      "-5 kr",
      1,
      "a line that starts with - must be a thematic break, ---; write \\- for a - as text",
    ],
    [
      "a list number with a leading zero",
      "+05 Five",
      1,
      "a list item is +, or + and a number from 0 to 99 without leading zeros, then a space and the text; write \\+ for a + as text",
    ],
    [
      "a list number over 99",
      "+100 Hundred",
      1,
      "a list item is +, or + and a number from 0 to 99 without leading zeros, then a space and the text; write \\+ for a + as text",
    ],
    [
      "+ without a space",
      "+46-70-123",
      1,
      "a list item is +, or + and a number from 0 to 99 without leading zeros, then a space and the text; write \\+ for a + as text",
    ],
    ["a list item without text", "+ ", 1, "a list item needs text"],
    [
      "a table row that does not end with |",
      "|A|B\n|-|-|",
      1,
      "a table row must start and end with |",
    ],
    [
      "a table without a delimiter row",
      "|A|B|\n|C|D|",
      2,
      "the second row of a table must be a delimiter row, such as |---|:---:|",
    ],
    [
      "a head row alone",
      "|A|B|",
      1,
      "a table needs a delimiter row after its head row",
    ],
    [
      "a head row followed by a paragraph",
      "|A|B|\ntext",
      2,
      "a table needs a delimiter row after its head row",
    ],
    [
      "a table of 6 columns",
      "|1|2|3|4|5|6|\n|-|-|-|-|-|-|",
      1,
      "a table may have at most 5 columns",
    ],
    [
      "rows with different numbers of cells",
      "|A|B|\n|-|-|\n|C|",
      3,
      "every row of a table must have the same number of cells",
    ],
    [
      "text in the delimiter row",
      "|A|\n|-x-|",
      2,
      "the second row of a table must be a delimiter row, such as |---|:---:|",
    ],
    [
      "whitespace next to | (fails in some app versions)",
      "| A |\n|-|",
      1,
      "a table cell must not start or end with whitespace",
    ],
    [
      "a cell with plain and bold text (fails in some app versions)",
      "|A|\n|-|\n|*B* c|",
      3,
      "a table cell must be all bold or all plain",
    ],
    [
      "whitespace after bold at the end of a line (fails in some app versions)",
      "a *b* ",
      1,
      "a line must not end with whitespace after bold text",
    ],
    [
      "a character above U+FFEF, such as an emoji",
      "ok\nno 😀",
      2,
      "only the characters U+0020 to U+007E, U+00A0 to U+FFEF and tab are allowed",
    ],
    [
      "a control character",
      "a\u0007b",
      1,
      "only the characters U+0020 to U+007E, U+00A0 to U+FFEF and tab are allowed",
    ],
  ])("refuses %s", (_, text, line, reason) => {
    expect(checkSimpleMarkdown(text)).toStrictEqual({ line, reason });
  });

  it("checks a long run of backslashes in linear time", () => {
    const started = performance.now();
    expect(checkSimpleMarkdown(`${"\\\\".repeat(20_000)}*b* `)).toStrictEqual({
      line: 1,
      reason: "a line must not end with whitespace after bold text",
    });
    expect(
      checkSimpleMarkdown(`${"\\\\".repeat(20_000)}\\*  `),
    ).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("never puts the text in the problem", () => {
    const problem = checkSimpleMarkdown("190010101010 *x");
    expect(JSON.stringify(problem)).not.toContain("190010101010");
  });
});

describe("escapeSimpleMarkdown", () => {
  it("escapes every character with a meaning, so the value shows as written", () => {
    const value = "#1 + a|b *c* -d \\e";
    const escaped = escapeSimpleMarkdown(value);
    expect(escaped).toBe("\\#1 \\+ a\\|b \\*c\\* \\-d \\\\e");
    expect(checkSimpleMarkdown(escaped)).toBeUndefined();
    expect(checkSimpleMarkdown(`*${escapeSimpleMarkdown("A*B")}*`)).toBe(
      undefined,
    );
  });

  it("makes a value safe at the start of a line and in a table cell", () => {
    for (const value of ["-5 kr", "+46 70", "# 1", "a|b"]) {
      expect(checkSimpleMarkdown(escapeSimpleMarkdown(value))).toBeUndefined();
      expect(
        checkSimpleMarkdown(`|Value|\n|-|\n|${escapeSimpleMarkdown(value)}|`),
      ).toBeUndefined();
    }
  });

  it.each([
    ["a line break", "a\nb", /line break/],
    ["a carriage return", "a\rb", /line break/],
    ["an emoji", "a😀", /does not allow/],
  ])("refuses a value with %s, without echoing it", (_, value, message) => {
    expect(() => escapeSimpleMarkdown(value)).toThrow(message);
    try {
      escapeSimpleMarkdown(value);
    } catch (error) {
      expect((error as Error).message).not.toContain(value);
    }
  });
});
