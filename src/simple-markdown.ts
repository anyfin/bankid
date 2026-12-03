// BankID's Simple Markdown version 1, the format of `userVisibleData` when
// `userVisibleDataFormat` is "simpleMarkdownV1", from BankID's guide
// "Formatting descriptive text: syntax, special characters and rendering".
// BankID's server accepts invalid text; the app then shows an error and the
// order fails with `userCancel`. So the client checks the text before sending.
// The checks also refuse what the guide says fails in some versions of the
// BankID app. Problems give the line and the rule, never the text.

/** Where a text breaks BankID's Simple Markdown rules, and which rule. */
export interface SimpleMarkdownProblem {
  /** The line, counted from 1. */
  line: number;
  /** The rule the line breaks, such as "a heading needs text". */
  reason: string;
}

/** The characters `\` can escape. Escaping any other character is invalid. */
const escapable = new Set(["#", "+", "|", "*", "-", "\\"]);

/** U+0020 to U+007E, U+00A0 to U+FFEF, tab, newline and carriage return. */
const isValidCharacter = (code: number): boolean =>
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0d ||
  (code >= 0x20 && code <= 0x7e) ||
  (code >= 0xa0 && code <= 0xffef);

const isWhitespace = (char: string | undefined): boolean =>
  char === " " || char === "\t";

/**
 * Checks text in a text flow: escapes, and strong emphasis between `*`s that
 * opens and closes on the same line, with no whitespace just inside it.
 * Returns the reason for the first problem, or undefined.
 */
const checkInline = (
  text: string,
  { plainOrBold }: { plainOrBold?: boolean } = {},
): string | undefined => {
  let open = -1;
  let bold = 0;
  let plain = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      const next = text[index + 1];
      if (next === undefined || !escapable.has(next))
        return "a \\ may only come before one of # + | * - \\";
      index += 1;
      if (open === -1) plain = true;
      continue;
    }
    if (char === "*") {
      if (open === -1) {
        if (text[index + 1] === undefined)
          return "bold text must end with * on the same line";
        if (isWhitespace(text[index + 1]))
          return "a * that starts bold text must not be followed by whitespace";
        open = index;
      } else {
        if (index === open + 1) return "bold text must not be empty";
        if (isWhitespace(text[index - 1]))
          return "a * that ends bold text must not follow whitespace";
        open = -1;
        bold += 1;
      }
      continue;
    }
    if (open === -1 && !isWhitespace(char)) plain = true;
  }
  if (open !== -1) return "bold text must end with * on the same line";
  // The guide: in some app versions, a table cell with both plain and bold
  // text fails.
  if (plainOrBold === true && bold > 0 && (plain || bold > 1))
    return "a table cell must be all bold or all plain";
  return undefined;
};

/**
 * Splits a table row on the `|`s that are not escaped. Undefined when the row
 * does not end with an unescaped `|`.
 */
const tableCells = (row: string): string[] | undefined => {
  const cells: string[] = [];
  let cell = "";
  // The row starts with "|", which opens the first cell.
  for (let index = 1; index < row.length; index += 1) {
    const char = row[index] as string;
    if (char === "\\" && index + 1 < row.length) {
      cell += char + (row[index + 1] as string);
      index += 1;
    } else if (char === "|") {
      cells.push(cell);
      cell = "";
    } else cell += char;
  }
  return cell === "" ? cells : undefined;
};

const delimiterCell = /^[ \t]*:?-+:?[ \t]*$/;

interface Table {
  columns: number;
  rows: number;
}

/**
 * Checks one table row, the `rows`-th of its table (0 for the head row).
 * Returns the reason for the first problem, or undefined.
 */
const checkTableRow = (row: string, table: Table): string | undefined => {
  const cells = tableCells(row);
  if (cells === undefined || cells.length === 0)
    return "a table row must start and end with |";
  if (cells.length > 5) return "a table may have at most 5 columns";
  if (table.rows > 0 && cells.length !== table.columns)
    return "every row of a table must have the same number of cells";
  // The guide: in some app versions, whitespace next to | fails.
  if (cells.some(cell => isWhitespace(cell[0]) || isWhitespace(cell.at(-1))))
    return "a table cell must not start or end with whitespace";
  if (table.rows === 1) {
    if (!cells.every(cell => delimiterCell.test(cell)))
      return "the second row of a table must be a delimiter row, such as |---|:---:|";
    return undefined;
  }
  for (const cell of cells) {
    const reason = checkInline(cell, { plainOrBold: true });
    if (reason !== undefined) return reason;
  }
  return undefined;
};

/** Whether the line ends with whitespace right after an unescaped `*`. */
const endsWithBoldThenWhitespace = (line: string): boolean => {
  const match = /(\\*)\*[ \t]+$/.exec(line);
  return match !== null && (match[1] as string).length % 2 === 0;
};

/**
 * Checks text against BankID's Simple Markdown version 1, the format of
 * `userVisibleData` when `userVisibleDataFormat` is `"simpleMarkdownV1"`.
 * Returns the first line that breaks a rule and the rule, or undefined when
 * the text is valid. It also refuses what BankID's guide says fails in some
 * versions of the BankID app: whitespace after bold text at the end of a
 * line, whitespace next to `|` in a table, and a table cell with both plain
 * and bold text. The problem never holds the text.
 *
 * The client runs this before sending a formatted order, so you only need it
 * to check texts yourself, such as in your own tests.
 */
export function checkSimpleMarkdown(
  text: string,
): SimpleMarkdownProblem | undefined {
  if (typeof text !== "string")
    return { line: 1, reason: "the text must be a string" };
  const lines = text.split(/\r\n|\r|\n/);
  let table: Table | undefined;
  for (const [index, line] of lines.entries()) {
    const at = (reason: string): SimpleMarkdownProblem => ({
      line: index + 1,
      reason,
    });
    for (const char of line) {
      if (!isValidCharacter(char.codePointAt(0) as number))
        return at(
          "only the characters U+0020 to U+007E, U+00A0 to U+FFEF and tab are allowed",
        );
    }
    // A table ends at any line that is not a table row.
    if (line[0] !== "|") {
      if (table !== undefined && table.rows === 1)
        return at("a table needs a delimiter row after its head row");
      table = undefined;
    }
    if (/^[ \t]*$/.test(line)) continue;
    let reason: string | undefined;
    switch (line[0]) {
      case "#": {
        const heading = /^#{1,3} (.*)$/.exec(line);
        if (heading === null)
          reason = "a heading is one to three #, a space and the heading text";
        else if (/^[ \t]*$/.test(heading[1] as string))
          reason = "a heading needs text";
        else reason = checkInline(heading[1] as string);
        break;
      }
      case "-":
        if (!/^---[ \t]*$/.test(line))
          reason =
            "a line that starts with - must be a thematic break, ---; write \\- for a - as text";
        break;
      case "+": {
        const item = /^\+(0|[1-9][0-9]?)? (.*)$/.exec(line);
        if (item === null)
          reason =
            "a list item is +, or + and a number from 0 to 99 without leading zeros, then a space and the text; write \\+ for a + as text";
        else if (/^[ \t]*$/.test(item[2] as string))
          reason = "a list item needs text";
        else reason = checkInline(item[2] as string);
        break;
      }
      case "|":
        table ??= { columns: 0, rows: 0 };
        reason = checkTableRow(line, table);
        if (table.rows === 0) table.columns = tableCells(line)?.length ?? 0;
        table.rows += 1;
        break;
      default:
        reason = checkInline(line);
    }
    // The guide: in some app versions, whitespace ending a line after bold
    // text fails.
    if (reason === undefined && endsWithBoldThenWhitespace(line))
      reason = "a line must not end with whitespace after bold text";
    if (reason !== undefined) return at(reason);
  }
  if (table !== undefined && table.rows === 1)
    return {
      line: lines.length,
      reason: "a table needs a delimiter row after its head row",
    };
  return undefined;
}

/**
 * Makes a value safe to put into a Simple Markdown text: puts `\` before each
 * of `# + | * - \`, so the value always shows as written, such as a name with
 * a `*` or an amount that starts with `-`. Throws a `TypeError` for a value
 * with a line break or a character BankID does not allow, since escaping
 * cannot make those part of one line. The error never holds the value.
 */
export function escapeSimpleMarkdown(value: string): string {
  if (typeof value !== "string")
    throw new TypeError("escapeSimpleMarkdown needs a string");
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (code === 0x0a || code === 0x0d)
      throw new TypeError(
        "escapeSimpleMarkdown: the value has a line break, which cannot be escaped",
      );
    if (!isValidCharacter(code))
      throw new TypeError(
        "escapeSimpleMarkdown: the value has a character BankID does not allow",
      );
  }
  return value.replace(/[#+|*\-\\]/g, "\\$&");
}
