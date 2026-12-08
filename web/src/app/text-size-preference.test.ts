import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import {
  TEXT_SIZES,
  applyTextSizePreference,
  setTextSizePreference,
  textSizePreference,
} from "./text-size-preference.js";

const KEY = "tailsa.text-size";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset["textSize"];
});

describe("text size preference", () => {
  it("lists the four sizes from smallest to largest", () => {
    expect(TEXT_SIZES).toEqual(["xsmall", "small", "medium", "large"]);
  });

  it("defaults to Moyen when nothing is stored", () => {
    expect(textSizePreference()).toBe("medium");
  });

  it("remembers the choice on this device and puts it on the root element", () => {
    setTextSizePreference("xsmall");
    expect(localStorage.getItem(KEY)).toBe("xsmall");
    expect(textSizePreference()).toBe("xsmall");
    expect(document.documentElement.dataset["textSize"]).toBe("xsmall");
  });

  it("falls back to Moyen for an unknown stored value", () => {
    localStorage.setItem(KEY, "huge");
    expect(textSizePreference()).toBe("medium");
    applyTextSizePreference();
    expect(document.documentElement.dataset["textSize"]).toBe("medium");
  });

  it("applies the saved choice at startup", () => {
    localStorage.setItem(KEY, "large");
    applyTextSizePreference();
    expect(document.documentElement.dataset["textSize"]).toBe("large");
  });
});

describe("text size before first paint", () => {
  const boot = readFileSync("public/text-size.js", "utf8");
  const run = () => {
    runInNewContext(boot, { localStorage, document });
  };

  it("is loaded by index.html as a blocking script in <head>", () => {
    const html = readFileSync("index.html", "utf8");
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toMatch(/<script src="\/text-size\.js"><\/script>/);
  });

  it("applies the saved choice", () => {
    localStorage.setItem(KEY, "small");
    run();
    expect(document.documentElement.dataset["textSize"]).toBe("small");
  });

  it("applies Moyen when nothing valid is stored", () => {
    localStorage.setItem(KEY, "gigantic");
    run();
    expect(document.documentElement.dataset["textSize"]).toBe("medium");
  });
});
