// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cspViolations } from "./csp.js";

describe("cspViolations", () => {
  it("accepts external module scripts and stylesheets", () => {
    const html = `<!doctype html><html lang="fr"><head>
      <script type="module" crossorigin src="/app/assets/index-abc.js"></script>
      <link rel="stylesheet" href="/app/assets/index-abc.css"></head><body></body></html>`;
    expect(cspViolations(html)).toEqual([]);
  });

  it("rejects inline scripts", () => {
    expect(cspViolations("<script>alert(1)</script>")).toEqual(["inline <script>"]);
  });

  it("rejects style elements", () => {
    expect(cspViolations("<style>p{}</style>")).toEqual(["inline <style>"]);
  });

  it("rejects inline event handlers", () => {
    expect(cspViolations('<body onload="x()"></body>')).toEqual(["inline event handler"]);
  });

  it("rejects third-party origins", () => {
    expect(cspViolations('<script type="module" src="https://cdn.example/x.js"></script>')).toEqual([
      "external URL https://cdn.example/x.js",
    ]);
  });
});
