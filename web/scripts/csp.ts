/**
 * The Tailsa web image sends `script-src 'self'; style-src 'self'` (no nonce).
 * The built index.html must therefore load everything from the same origin,
 * with no inline script, style element or event handler.
 */
export function cspViolations(html: string): string[] {
  const found: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (!/\bsrc=/i.test(attrs) || body.trim() !== "") found.push("inline <script>");
  }
  if (/<style\b/i.test(html)) found.push("inline <style>");
  if (/\son[a-z]+\s*=/i.test(html)) found.push("inline event handler");
  for (const match of html.matchAll(/\b(?:src|href)="(https?:)?\/\/([^"]+)"/gi)) {
    found.push(`external URL ${match[1] ?? ""}//${match[2] ?? ""}`);
  }
  return found;
}
