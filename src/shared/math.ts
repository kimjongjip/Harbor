/** Read from left to right: code, which stays as it is, and what TeX is written
 * between. A pair of backslashes is a line break of TeX and opens nothing. The
 * lengths keep a text full of openings without an end from being read for long. */
const tokens = new RegExp(
  [
    // A block of code, also one that has no end yet.
    /```[\s\S]*?```|~~~[\s\S]*?~~~|(?<![^\n])[ \t>]*(?:```|~~~)[\s\S]*$|`[^`\n]*`/,
    /\\\[(?<block>(?:[^\\]|\\(?!\])[\s\S]){0,8000})\\\]/,
    /\\\((?<inline>(?:[^\\\n]|\n(?![ \t]*\n)|\\(?!\))[\s\S]){0,2000})\\\)/,
    /\$\$(?<dollars>(?:[^\\$]|\\[\s\S]|\$(?!\$)){0,8000})\$\$/,
    /\$(?!\$)(?<dollar>(?:[^\\$\n]|\n(?![ \t]*\n)|\\[\s\S]){1,2000})\$(?!\$)/,
    /(?<environment>\\begin\{(?<name>(?:equation|align|gather|alignat|multline)\*?)\}[\s\S]{0,8000}?\\end\{\k<name>\})/,
    /\\[\s\S]|\$/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

/** Where a block stands: within quotes, and within items of lists. */
const container = /^((?:[ \t]*>)*[ \t]*)((?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*)/;

/** `$5 to $10`, or a formula opened within what the dollars would enclose. */
const isPrice = (body: string, next = "") =>
  (/^\d/.test(body) && (/\s$/.test(body) || /\d/.test(next))) || /(?<!\\)\\[([]/.test(body);

/** A bar ends a cell of a table. */
const inCell = (body: string) =>
  body.replace(/\\?\|/g, (bar) => (bar === "|" ? "\\vert " : "\\Vert "));

/** The lines of a formula without what a quote puts before each of them. */
const linesOf = (body: string, before: string) => {
  const margin = /^[ \t]*>/.test(before) ? /^[ \t>]+/ : /^[ \t]+/;
  return body.split("\n").map((line, index) => (index ? line.replace(margin, "") : line).trim());
};

function within(body: string, before: string, row: boolean) {
  // On a line of its own, a minus would begin a list.
  const line = linesOf(body, before).join(" ").trim(),
    mark = line.includes("$") ? "$$" : "$";
  return mark + (row ? inCell(line) : line) + mark;
}

function alone(body: string, before: string, after: string) {
  const [, quote, items] = container.exec(before)!,
    inside = quote + " ".repeat(items.length),
    follows = !!before.slice(quote.length + items.length).trim(),
    lines = linesOf(body, before).filter(
      (line, index, all) => line || (index > 0 && index < all.length - 1),
    );
  const block = ["$$", ...lines, "$$"].map((line, index) =>
    index || follows ? inside + line : line,
  );
  return [...(follows ? [""] : []), ...block, ...(after.trim() ? [inside] : [])].join("\n");
}

/**
 * AIs write formulas as `\(x\)` and `\[x\]`, or with dollars in ways that
 * Markdown does not read. This makes all of them the one form that it does:
 * `$x$` within a line, and `$$` on lines of its own around a block.
 */
export function normalizeMath(text: string) {
  if (!/[$\\]/.test(text)) return text;
  // A lone dollar must not pair with those of a formula that comes after it.
  const lone = /\\\(/.test(text) ? "\\$" : "$";
  let out = "",
    at = 0;
  const add = (value: string) => {
    // Two formulas side by side would share their dollars.
    if (value.startsWith("$") && out.endsWith("$")) out += " ";
    out += value;
  };
  for (;;) {
    tokens.lastIndex = at;
    const found = tokens.exec(text);
    if (!found) return out + text.slice(at);
    const [whole] = found,
      { block, inline, dollars, dollar, environment } = found.groups!,
      end = found.index + whole.length;
    out += text.slice(at, found.index);
    at = end;
    if (!block && !inline && !dollars && !dollar && !environment) {
      out += whole === "$" ? lone : whole;
      continue;
    }
    const line = text.slice(text.lastIndexOf("\n", found.index - 1) + 1, found.index),
      row = /^[ \t>]*\|/.test(line),
      next = text.indexOf("\n", end),
      after = text.slice(end, next < 0 ? undefined : next);
    if (dollar !== undefined) {
      if (isPrice(dollar, text[end])) {
        out += "\\$";
        // The second one can open a formula.
        at = found.index + 1;
      } else add(row ? `$${inCell(dollar)}$` : whole);
    } else if (inline?.trim()) add(within(inline, line, row));
    else if (block?.trim())
      add(row ? within(`\\displaystyle ${block}`, line, row) : alone(block, line, after));
    else if (environment && !row) add(alone(environment, line, after));
    else if (dollars?.trim()) {
      const own = !line.replace(container, "").trim() && !after.trim();
      // Two pairs of dollars far apart in prose are no formula.
      const near = dollars.includes("\n") && !/\n[ \t]*\n/.test(dollars);
      if (row) add(`$$${inCell(dollars)}$$`);
      else add(own || near ? alone(dollars, line, after) : whole);
    } else out += whole;
  }
}
