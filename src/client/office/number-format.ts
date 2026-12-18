/**
 * Excel number formats, enough to show a workbook's stored values the way the
 * sheet asks: decimals, thousands, percent, scientific, currency literals,
 * dates and times. Conditions and colours in a format are honoured for
 * choosing a section; the colour itself is not applied.
 */
export const BUILTIN_FORMATS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: "#,##0;-#,##0",
  6: "#,##0;[Red]-#,##0",
  7: "#,##0.00;-#,##0.00",
  8: "#,##0.00;[Red]-#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "yyyy-mm-dd",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "yyyy-mm-dd h:mm",
  27: 'yyyy"년" mm"월" dd"일"',
  28: "mm-dd",
  29: "mm-dd",
  30: "mm-dd-yy",
  31: 'yyyy"년" mm"월" dd"일"',
  32: 'h"시" mm"분"',
  33: 'h"시" mm"분" ss"초"',
  34: "yyyy-mm-dd",
  35: "yyyy-mm-dd",
  36: 'yyyy"년" mm"월" dd"일"',
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* (#,##0);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "##0.0E+0",
  49: "@",
  50: 'yyyy"년" mm"월" dd"일"',
  51: "mm-dd",
  52: "yyyy-mm-dd",
  53: "yyyy-mm-dd",
  54: "mm-dd",
  55: 'h"시" mm"분"',
  56: 'h"시" mm"분" ss"초"',
  57: "yyyy-mm-dd",
  58: "yyyy-mm-dd",
};

type Token = { kind: "literal" | "code"; text: string };

/** Format codes repeat across thousands of cells; parse each one once. */
function memo<T>(f: (key: string) => T) {
  const cache = new Map<string, T>();
  return (key: string): T => {
    let value = cache.get(key);
    if (value === undefined) {
      value = f(key);
      if (cache.size > 2000) cache.clear();
      cache.set(key, value);
    }
    return value;
  };
}

/** Splits a format into ;-sections, keeping quoted text and escapes intact. */
export const sections = memo(splitSections);
function splitSections(code: string) {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '"') {
      const end = code.indexOf('"', i + 1);
      const stop = end < 0 ? code.length : end;
      current += code.slice(i, stop + 1);
      i = stop;
    } else if (c === "\\" && i + 1 < code.length) {
      current += c + code[++i];
    } else if (c === "[") {
      const end = code.indexOf("]", i);
      const stop = end < 0 ? code.length : end;
      current += code.slice(i, stop + 1);
      i = stop;
    } else if (c === ";") {
      out.push(current);
      current = "";
    } else current += c;
  }
  out.push(current);
  return out;
}

const conditionPattern = /\[(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)\]/;
function matches(op: string, a: number, b: number) {
  switch (op) {
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "=":
      return a === b;
    default:
      return a !== b;
  }
}

/** Removes colour, condition and locale brackets; keeps a currency symbol. */
const clean = memo(cleanSection);
function cleanSection(section: string) {
  return section.replace(/\[([^\]]*)\]/g, (whole, inner: string) => {
    if (/^\$/.test(inner)) {
      const symbol = inner.slice(1).split("-")[0];
      return symbol ? `"${symbol.replace(/"/g, "")}"` : "";
    }
    if (/^(h+|m+|s+)$/i.test(inner)) return whole; // elapsed time
    return "";
  });
}

const tokenize = memo(tokenizeSection);
function tokenizeSection(section: string): Token[] {
  const tokens: Token[] = [];
  const literal = (text: string) => {
    const last = tokens.at(-1);
    if (last?.kind === "literal") last.text += text;
    else tokens.push({ kind: "literal", text });
  };
  for (let i = 0; i < section.length; i++) {
    const c = section[i];
    if (c === '"') {
      const end = section.indexOf('"', i + 1);
      const stop = end < 0 ? section.length : end;
      literal(section.slice(i + 1, stop));
      i = stop;
    } else if (c === "\\") {
      if (i + 1 < section.length) literal(section[++i]);
    } else if (c === "_") {
      // Space the width of the next character.
      i++;
      literal(" ");
    } else if (c === "*") {
      i++; // Repeat-to-fill: nothing to fill in a preview cell.
    } else tokens.push({ kind: "code", text: c });
  }
  return tokens;
}

export const isDateFormat = memo(dateFormat);
function dateFormat(code: string) {
  const section = clean(sections(code)[0]);
  if (/general/i.test(section)) return false;
  const plain = tokenize(section)
    .filter((t) => t.kind === "code")
    .map((t) => t.text)
    .join("");
  return /[ymdhs]/i.test(plain.replace(/E[+-]/gi, "")) || /\[(h+|m+|s+)\]/i.test(section);
}

/** Excel's General: up to about 11 characters, switching to exponent form. */
export function general(value: number): string {
  if (!Number.isFinite(value)) return "#NUM!";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e11 || abs < 1e-9) {
    const [mantissa, exponent] = value.toExponential(5).split("e");
    const trimmed = mantissa.replace(/\.?0+$/, "");
    const power = Number(exponent);
    return `${trimmed}E${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  }
  const digits = Math.max(1, 10 - Math.floor(Math.log10(abs)));
  const text = String(Number(value.toFixed(Math.min(digits, 15))));
  return text.includes("e") ? general(Number(text)) : text;
}

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const days = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const koreanDays = ["일", "월", "화", "수", "목", "금", "토"];

/** A serial day number as UTC parts; 1900 dates keep Excel's leap-day count. */
export function serialParts(serial: number, date1904 = false) {
  let whole = Math.floor(serial);
  let seconds = Math.round((serial - whole) * 86400 * 1000) / 1000;
  if (seconds >= 86400) {
    whole += 1;
    seconds -= 86400;
  }
  const base = date1904
    ? Date.UTC(1904, 0, 1)
    : whole < 60
      ? Date.UTC(1899, 11, 31)
      : Date.UTC(1899, 11, 30);
  const date = new Date(base + whole * 86400000);
  const fake29 = !date1904 && whole === 60;
  return {
    year: fake29 ? 1900 : date.getUTCFullYear(),
    month: fake29 ? 1 : date.getUTCMonth(),
    day: fake29 ? 29 : date.getUTCDate(),
    weekday: date.getUTCDay(),
    hours: Math.floor(seconds / 3600),
    minutes: Math.floor((seconds % 3600) / 60),
    seconds: seconds % 60,
    total: serial,
  };
}

/** Date/time words of a cleaned format section, in order. */
function dateWords(section: string) {
  const words: { literal?: string; code?: string }[] = [];
  let lastCode = "";
  for (let i = 0; i < section.length; ) {
    const c = section[i];
    if (c === '"') {
      const end = section.indexOf('"', i + 1);
      const stop = end < 0 ? section.length : end;
      words.push({ literal: section.slice(i + 1, stop) });
      i = stop + 1;
      continue;
    }
    if (c === "\\") {
      words.push({ literal: section[i + 1] ?? "" });
      i += 2;
      continue;
    }
    if (c === "_") {
      words.push({ literal: " " });
      i += 2;
      continue;
    }
    if (c === "*") {
      i += 2;
      continue;
    }
    const rest = section.slice(i);
    const match =
      /^\[(h+|m+|s+)\]/i.exec(rest) ||
      /^(AM\/PM|A\/P)/i.exec(rest) ||
      /^(y+|e+|m+|d+|h+|s+|a{3,})/i.exec(rest) ||
      (/^s/i.test(lastCode) ? /^\.0+/.exec(rest) : null);
    if (match) {
      words.push({ code: match[0] });
      lastCode = match[0];
      i += match[0].length;
    } else {
      words.push({ literal: c });
      i++;
    }
  }
  return words;
}

function formatDate(serial: number, section: string, date1904: boolean) {
  if (serial < 0) return general(serial);
  const p = serialParts(serial, date1904);
  const words = dateWords(section);
  const codes = words.map((w) => (w.code || "").toLowerCase());
  const twelve = codes.some((c) => c === "am/pm" || c === "a/p");
  const fraction = codes.find((c) => c.startsWith("."));
  const second = fraction
    ? Math.floor(p.seconds)
    : Math.min(59, Math.round(p.seconds));
  const pad = (n: number, width: number) =>
    String(Math.floor(n)).padStart(width, "0");
  let out = "";
  words.forEach((w, index) => {
    if (w.code === undefined) {
      out += w.literal;
      return;
    }
    const lower = codes[index];
    // m and mm mean minutes right after an hour or right before a second.
    const before = codes.slice(0, index).reverse().find(Boolean) || "";
    const after = codes.slice(index + 1).find(Boolean) || "";
    if (/^\[h+\]$/.test(lower))
      out += pad(p.total * 24, lower.length - 2);
    else if (/^\[m+\]$/.test(lower))
      out += pad(p.total * 1440, lower.length - 2);
    else if (/^\[s+\]$/.test(lower))
      out += pad(p.total * 86400, lower.length - 2);
    else if (lower === "am/pm") out += p.hours < 12 ? "AM" : "PM";
    else if (lower === "a/p") out += p.hours < 12 ? "A" : "P";
    else if (lower.startsWith("."))
      out += (p.seconds % 1).toFixed(lower.length - 1).slice(1);
    else if (lower[0] === "y" || lower[0] === "e")
      out += lower[0] === "y" && lower.length <= 2 ? pad(p.year % 100, 2) : String(p.year);
    else if (
      lower[0] === "m" &&
      lower.length <= 2 &&
      (/^(h|\[h)/.test(before) || /^(s|\[s)/.test(after))
    )
      out += lower.length === 2 ? pad(p.minutes, 2) : String(p.minutes);
    else if (lower[0] === "m")
      out +=
        lower.length === 1
          ? String(p.month + 1)
          : lower.length === 2
            ? pad(p.month + 1, 2)
            : lower.length === 3
              ? months[p.month].slice(0, 3)
              : lower.length === 5
                ? months[p.month][0]
                : months[p.month];
    else if (lower[0] === "d")
      out +=
        lower.length === 1
          ? String(p.day)
          : lower.length === 2
            ? pad(p.day, 2)
            : lower.length === 3
              ? days[p.weekday].slice(0, 3)
              : days[p.weekday];
    else if (lower[0] === "a")
      out += koreanDays[p.weekday] + (lower.length >= 4 ? "요일" : "");
    else if (lower[0] === "h") {
      const hour = twelve ? p.hours % 12 || 12 : p.hours;
      out += lower.length >= 2 ? pad(hour, 2) : String(hour);
    } else if (lower[0] === "s")
      out += lower.length >= 2 ? pad(second, 2) : String(second);
  });
  return out;
}

function group(digits: string) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fraction(value: number, pattern: string) {
  const denominatorDigits = (/\/(\?+|#+|0+|\d+)/.exec(pattern)?.[1] || "?").length;
  const fixed = /\/(\d+)/.exec(pattern)?.[1];
  const whole = /[#0?]\s+[#0?]+\//.test(pattern) ? Math.floor(value) : 0;
  const rest = value - whole;
  let best = { n: Math.round(rest), d: 1 };
  if (fixed) best = { n: Math.round(rest * Number(fixed)), d: Number(fixed) };
  else {
    const max = 10 ** denominatorDigits - 1;
    let error = Infinity;
    for (let d = 1; d <= max; d++) {
      const n = Math.round(rest * d);
      const e = Math.abs(rest - n / d);
      if (e < error - 1e-12) {
        error = e;
        best = { n, d };
      }
    }
  }
  if (best.n === 0) return whole ? String(whole) : "0";
  if (best.n === best.d) return String(whole + 1);
  return `${whole ? whole + " " : ""}${best.n}/${best.d}`;
}

/** Rounds half away from zero at d places, as Excel does. */
function fixed(abs: number, d: number) {
  const factor = 10 ** d;
  if (abs * factor > 1e15) return abs.toFixed(d);
  return (Math.round(abs * factor * (1 + 4 * Number.EPSILON)) / factor).toFixed(d);
}

function formatPlain(value: number, section: string) {
  const tokens = tokenize(section);
  const placeholder = (t: Token) =>
    t.kind === "code" && (t.text === "0" || t.text === "#" || t.text === "?");
  const first = tokens.findIndex(placeholder);
  if (first < 0)
    // Only literals (e.g. "-" for zero in accounting formats).
    return tokens.map((t) => (t.kind === "code" && t.text === "@" ? "" : t.text)).join("");
  let last = first;
  tokens.forEach((t, i) => {
    if (placeholder(t)) last = i;
  });
  const join = (list: Token[]) =>
    list.map((t) => (t.kind === "code" && t.text === "@" ? "" : t.text)).join("");
  const prefix = join(tokens.slice(0, first));
  // Commas right after the last digit divide by a thousand each.
  let scale = 0;
  while (tokens[last + 1 + scale]?.kind === "code" && tokens[last + 1 + scale].text === ",")
    scale++;
  const body = tokens.slice(first, last + 1).map((t) => t.text).join("");
  const suffix = join(tokens.slice(last + 1 + scale));
  const percents = tokens.filter((t) => t.kind === "code" && t.text === "%").length;
  const negative = value < 0;
  let v = Math.abs(value) * 100 ** percents;
  const sign = (text: string) =>
    negative && /[1-9]/.test(text) ? "-" + prefix + text + suffix : prefix + text + suffix;
  if (body.includes("/")) return sign(fraction(v, body));
  const exponent = /[Ee]([+-])([0#?]+)$/.exec(body);
  const [integerPattern, decimalPattern = ""] = body
    .replace(/[Ee][+-][0#?]+$/, "")
    .split(".");
  v /= 1000 ** (scale + (/,+$/.exec(integerPattern)?.[0].length || 0));
  const maxDecimals = (decimalPattern.match(/[0#?]/g) || []).length;
  const minDecimals = (/^0*/.exec(decimalPattern.replace(/[^0#?]/g, ""))?.[0] || "").length;
  const questions = (decimalPattern.match(/\?/g) || []).length;
  const integerDigits = integerPattern.replace(/[^0#?]/g, "");
  const minInteger = (integerDigits.match(/0/g) || []).length;
  const grouping = /[0#?],+[0#?]/.test(integerPattern);
  const point = body.includes(".");
  if (exponent) {
    const step = Math.max(1, integerDigits.length);
    let power = v === 0 ? 0 : Math.floor(Math.log10(v));
    if (step > 1) power = Math.floor(power / step) * step;
    let mantissa = fixed(v / 10 ** power, maxDecimals);
    if (Number(mantissa) >= 10 ** step) {
      power += step;
      mantissa = fixed(v / 10 ** power, maxDecimals);
    }
    const exponentSign = power < 0 ? "-" : exponent[1] === "+" ? "+" : "";
    return sign(
      mantissa + "E" + exponentSign + String(Math.abs(power)).padStart(exponent[2].length, "0"),
    );
  }
  let [whole, decimals = ""] = fixed(v, maxDecimals).split(".");
  while (decimals.length > minDecimals && decimals.endsWith("0"))
    decimals = decimals.slice(0, -1);
  if (questions && decimals.length < maxDecimals)
    decimals = decimals.padEnd(maxDecimals, " ");
  if (whole === "0" && minInteger === 0) whole = "";
  whole = whole.padStart(minInteger, "0");
  if (grouping) whole = group(whole);
  return sign(whole + (point ? "." + decimals : ""));
}

/**
 * The text a cell shows for a numeric value under a format code.
 * `text` is the cell's string for text-section formats (@).
 */
export function formatNumber(value: number, code: string, date1904 = false) {
  if (!code || /^general$/i.test(code.trim())) return general(value);
  const parts = sections(code);
  const numeric = parts.filter((s, i) => !(i === 3 || (/@/.test(s) && i > 0)));
  let chosen = numeric[0];
  let v = value;
  let explicitSign = false;
  const conditional = numeric.some((s) => conditionPattern.test(s));
  if (conditional) {
    const hit = numeric.find((s) => {
      const c = conditionPattern.exec(s);
      return c && matches(c[1], value, Number(c[2]));
    });
    chosen = hit || numeric.find((s) => !conditionPattern.test(s)) || numeric.at(-1)!;
    if (hit && value < 0 && numeric.indexOf(hit) > 0) {
      v = Math.abs(value);
      explicitSign = true;
    }
  } else if (value < 0 && numeric.length >= 2) {
    chosen = numeric[1];
    v = -value;
    explicitSign = true;
  } else if (value === 0 && numeric.length >= 3) chosen = numeric[2];
  const section = clean(chosen);
  if (isDateFormat(section)) return formatDate(value, section, date1904);
  if (/general/i.test(section)) {
    const g = general(explicitSign ? v : value);
    return tokenize(section.replace(/general/i, "\u0001"))
      .map((t) => (t.text === "\u0001" ? g : t.kind === "code" && t.text === "@" ? "" : t.text))
      .join("");
  }
  return formatPlain(explicitSign ? v : value, section);
}

/** The text section of a format (4th, or a lone @ section) applied to a string. */
export function formatText(text: string, code: string) {
  const parts = sections(code);
  const section = parts.length >= 4 ? parts[3] : parts.find((s) => s.includes("@"));
  if (!section) return text;
  return tokenize(clean(section))
    .map((t) => (t.kind === "code" && t.text === "@" ? text : t.text))
    .join("");
}
