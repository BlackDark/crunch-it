/** A URL without trailing slashes; a loop, as a regex here can backtrack. */
export function trimSlashes(url: string) {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/** Whether two Forge base URLs name the same Forge. */
export const sameForge = (a: string, b: string) =>
  trimSlashes(a) === trimSlashes(b);

/** The `forges` entry for a base URL, whatever its trailing slashes. */
export const findForge = <F extends { baseUrl: string }>(
  forges: readonly F[],
  baseUrl: string,
) => forges.find((forge) => sameForge(forge.baseUrl, baseUrl));
