import { BASE } from "./routes.js";

/**
 * The in-app URL a click should open without a page load, or null to let the browser handle it
 * (modifier keys, other origins, downloads, new tabs, console pages outside /app/).
 */
export function clickTarget(event: MouseEvent, origin: string): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const anchor = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
  if (anchor === undefined || !anchor.hasAttribute("href")) return null;
  if (anchor.hasAttribute("download") || (anchor.target !== "" && anchor.target !== "_self")) return null;
  const url = new URL(anchor.href, origin);
  if (url.origin !== origin || !url.pathname.startsWith(BASE)) return null;
  if (url.hash !== "") return null;
  return `${url.pathname}${url.search}`;
}
