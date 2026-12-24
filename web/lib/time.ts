/** Times are shown in the browser's time zone, whatever the server's is. */

/** "14:05" */
export function clock(at: string | number): string {
  const date = new Date(at);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** "오늘", "어제" or "12월 20일" */
export function dayLabel(at: string | number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "오늘";
  if (date.toDateString() === yesterday.toDateString()) return "어제";
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/** "14:05", or "내일 14:05" when it is another day */
export function until(at: string | number, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? clock(at)
    : `내일 ${clock(at)}`;
}

/** Seconds as "8:41", from an hour on as "23시간 5분" */
export function countdown(seconds: number): string {
  if (seconds > 3600) {
    return `${Math.floor(seconds / 3600)}시간 ${Math.floor((seconds % 3600) / 60)}분`;
  }
  return `${Math.floor(seconds / 60)}:${two(seconds % 60)}`;
}

function two(value: number): string {
  return String(value).padStart(2, "0");
}
