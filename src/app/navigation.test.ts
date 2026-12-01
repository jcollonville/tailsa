import { afterEach, describe, expect, it } from "vitest";
import { clickTarget } from "./navigation.js";

const origin = "https://logger.example";

function clickOn(attrs: Record<string, string>, init: MouseEventInit = {}): MouseEvent {
  const a = document.createElement("a");
  for (const [key, value] of Object.entries(attrs)) a.setAttribute(key, value);
  a.textContent = "x";
  document.body.append(a);
  const captured: MouseEvent[] = [];
  document.body.addEventListener(
    "click",
    (event) => {
      captured.push(event);
      event.preventDefault();
    },
    { once: true },
  );
  a.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, button: 0, ...init }));
  const [event] = captured;
  if (event === undefined) throw new Error("no click");
  return event;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("clickTarget", () => {
  it("routes plain clicks on /app/ links", () => {
    const event = clickOn({ href: `${origin}/app/v/2/drives?page=2` });
    Object.defineProperty(event, "defaultPrevented", { value: false });
    expect(clickTarget(event, origin)).toBe("/app/v/2/drives?page=2");
  });

  it("leaves console links, downloads, new tabs and modified clicks to the browser", () => {
    const cases: [Record<string, string>, MouseEventInit][] = [
      [{ href: `${origin}/v/2/drives/4` }, {}],
      [{ href: `${origin}/app/v/2`, download: "" }, {}],
      [{ href: `${origin}/app/v/2`, target: "_blank" }, {}],
      [{ href: `${origin}/app/v/2` }, { ctrlKey: true }],
      [{ href: "https://other.example/app/v/2" }, {}],
    ];
    for (const [attrs, init] of cases) {
      const event = clickOn(attrs, init);
      Object.defineProperty(event, "defaultPrevented", { value: false });
      expect(clickTarget(event, origin)).toBeNull();
    }
  });
});
