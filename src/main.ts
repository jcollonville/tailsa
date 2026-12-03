import "virtual:tailsa-tokens.css";
import "./theme/global.css";
import { createApi } from "./api/client.js";
import "./app/tailsa-app.js";

const app = document.querySelector("tailsa-app");
if (app !== null) app.api = createApi();

// Installable app and offline shell (production builds only; see sw/service-worker.js).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch((error: unknown) => {
      console.warn("service worker registration failed", error);
    });
  });
}
