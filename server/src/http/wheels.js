/* Réglages › Véhicule › Jantes affichées: live preview and saving without a page reload. */
(function () {
  var status = document.querySelector(".wheel-status");
  function say(text) {
    if (status) status.textContent = text;
  }
  document.querySelectorAll("form[data-wheels]").forEach(function (form) {
    var preview = form.querySelector(".wheel-preview");
    form.addEventListener("change", function (event) {
      var input = event.target;
      if (input instanceof HTMLInputElement && input.type === "radio" && preview) {
        preview.src = input.dataset.preview || preview.src;
        if (input.dataset.alt) preview.alt = input.dataset.alt;
        say("");
      }
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var chosen = form.querySelector('input[name="wheel"]:checked');
      var csrf = form.querySelector('input[name="csrf"]');
      if (!chosen || !csrf) return;
      fetch("/api/v1/vehicles/" + form.dataset.wheels + "/wheels", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf.value },
        body: JSON.stringify({ wheel: chosen.value === "" ? null : chosen.value })
      })
        .then(function (response) {
          say(response.ok ? "Jantes enregistrées" : "Les jantes n'ont pas pu être enregistrées");
        })
        .catch(function () {
          say("Les jantes n'ont pas pu être enregistrées");
        });
    });
  });
})();
