import "virtual:tailsa-tokens.css";
import "./theme/global.css";
import { createApi } from "./api/client.js";
import "./app/tailsa-app.js";

const app = document.querySelector("tailsa-app");
if (app !== null) app.api = createApi();
