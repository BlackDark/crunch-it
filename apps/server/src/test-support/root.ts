/** Root ignores file permission bits, so a write the bits forbid still succeeds; the image runs as uid 1000. */
export const runsAsRoot = process.getuid?.() === 0;
