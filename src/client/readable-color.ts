/** The contrast that a letter needs to be read, as in the terminal itself
 * (minimumContrastRatio). */
export const READABLE = 4.5;

type Rgb = [number, number, number];

function parse(color: string): Rgb | undefined {
  const hex = /^#([\da-f]{6})$/i.exec(color);
  if (hex) {
    const value = parseInt(hex[1], 16);
    return [value >> 16, (value >> 8) & 255, value & 255];
  }
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color);
  return rgb ? [+rgb[1], +rgb[2], +rgb[3]] : undefined;
}

function luminance(color: Rgb) {
  const [red, green, blue] = color.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

const between = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** Step by step darker, or lighter, until it can be read. */
function shift(color: Rgb, backdrop: number, darker: boolean) {
  let next = color;
  const end = darker ? 0 : 255;
  while (
    between(luminance(next), backdrop) < READABLE &&
    next.some((channel) => channel !== end)
  )
    next = next.map((channel) =>
      darker
        ? channel - Math.ceil(channel * 0.1)
        : channel + Math.ceil((255 - channel) * 0.1),
    ) as Rgb;
  return next;
}

const known = new Map<string, string>();

/**
 * A CLI chooses its colours for the background it believes the terminal has.
 * On a server it often cannot know, and the user can change the theme while it
 * runs, so pale letters for a dark screen come to a light one. The hue stays,
 * and a colour that can be read already is not touched.
 */
export function readableColor(color: string, background: string): string {
  const key = `${color}\0${background}`;
  let result = known.get(key);
  if (result === undefined) {
    result = adjusted(color, background);
    if (known.size > 4_000) known.clear();
    known.set(key, result);
  }
  return result;
}

function adjusted(color: string, background: string) {
  const letter = parse(color),
    behind = parse(background);
  if (!letter || !behind) return color;
  const backdrop = luminance(behind),
    own = luminance(letter);
  if (between(own, backdrop) >= READABLE) return color;
  const contrast = (value: Rgb) => between(luminance(value), backdrop);
  const first = shift(letter, backdrop, own < backdrop);
  const best =
    contrast(first) >= READABLE
      ? first
      : [first, shift(letter, backdrop, own >= backdrop)].sort(
          (a, b) => contrast(b) - contrast(a),
        )[0];
  return `rgb(${best.join(",")})`;
}

/** How a letter looks with only `share` of its colour on that background. */
export function fadedColor(color: string, background: string, share: number) {
  const letter = parse(color),
    behind = parse(background);
  if (!letter || !behind) return color;
  return `rgb(${letter.map((channel, i) => Math.round(channel * share + behind[i] * (1 - share))).join(",")})`;
}

/** Lines, blocks and the shapes of a status bar are drawings, not letters:
 * a pale one is meant to be pale. */
export const isDrawing = (text: string) => {
  const code = text.charCodeAt(0);
  return (code >= 0x2500 && code <= 0x259f) || (code >= 0xe0a4 && code <= 0xe0d6);
};
