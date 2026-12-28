/** "9:05", "15:12": one way to write a time, on every page. The browser's own
 * for Korean says "PM 03:12" in some versions. */
export const clock = (at: number) => {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** "15:12", "어제 15:12", "12월 24일 15:12": the day only when it is another one. */
export function when(at: number, now = Date.now()) {
  const date = new Date(at),
    days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (!days) return clock(at);
  if (days === 1) return `어제 ${clock(at)}`;
  const year =
    date.getFullYear() === new Date(now).getFullYear() ? "" : `${date.getFullYear()}년 `;
  return `${year}${date.getMonth() + 1}월 ${date.getDate()}일 ${clock(at)}`;
}
