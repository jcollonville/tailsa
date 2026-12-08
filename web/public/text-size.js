// Applies the text size saved in Settings before the first paint (blocking script in
// <head>). Same storage key and values as src/app/text-size-preference.ts.
(function () {
  var size = "medium";
  try {
    var stored = localStorage.getItem("tailsa.text-size");
    if (stored === "xsmall" || stored === "small" || stored === "medium" || stored === "large") size = stored;
  } catch {
    // Blocked storage: keep Moyen.
  }
  document.documentElement.setAttribute("data-text-size", size);
})();
