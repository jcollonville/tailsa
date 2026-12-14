/**
 * What the service worker precaches besides the shell: the files the shell loads at once (the entry
 * script and stylesheet named in `index.html`) and the Latin fonts every page uses. The map
 * (MapLibre, loaded on demand) and the other scripts' fonts are cached when first used.
 * Only files the build emitted are listed.
 */
export function precacheList(html: string, emitted: readonly string[]): string[] {
  const have = new Set(emitted);
  const wanted = new Set<string>();
  for (const match of html.matchAll(/(?:src|href)="\/(assets\/[^"?#]+)"/g)) {
    const file = match[1];
    if (file !== undefined && have.has(file)) wanted.add(`/${file}`);
  }
  for (const file of emitted) {
    if (/^assets\/geist-latin-wght-normal-[^/]+\.woff2$/.test(file)) wanted.add(`/${file}`);
  }
  return [...wanted].sort();
}
