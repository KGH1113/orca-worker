/** The product mark on a 24 px grid: the dorsal fin of an orca. */
export const MARK =
  "M2.5 20.5C7 18 8.5 14 9.8 10.5 11.2 6.8 13.8 4 18.5 2.8c-1.7 3.7-1.9 7.2-1 10.5.8 2.9 2.2 5.2 4 7.2z";

/** The mark, on the accent colour while something waits. */
export function showWaiting(waiting: boolean): void {
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!icon) return;
  const [tile, mark] = waiting ? ["#d9a066", "#1d140b"] : ["#232325", "#f5f5f7"];
  icon.href = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="${tile}"/><path transform="translate(8 8)" fill="${mark}" d="${MARK}"/></svg>`,
  )}`;
}
