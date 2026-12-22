import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.js";
import { useLocaleForTests } from "../i18n/i18n.js";
import { commandErrorToast, commandPendingToast, commandSuccessToast, commandToastName } from "./command-toast.js";

describe("command toast helper", () => {
  it("names the command in French pending and success toasts", () => {
    useLocaleForTests("fr");
    expect(commandToastName("lock")).toBe("Verrouillage");
    expect(commandPendingToast("lock")).toEqual({ tone: "pending", text: "Envoi : Verrouillage…" });
    expect(commandSuccessToast("lock", false)).toEqual({ tone: "success", text: "Verrouillage : commande envoyée." });
    expect(commandPendingToast("set_temperature", 21.5)).toEqual({ tone: "pending", text: "Envoi : Consigne 21,5 °C…" });
    expect(commandSuccessToast("set_temperature", false, 21.5)).toEqual({
      tone: "success",
      text: "Consigne 21,5 °C : commande envoyée.",
    });
    expect(commandPendingToast("charge_start")).toEqual({ tone: "pending", text: "Envoi : Démarrage de la charge…" });
  });

  it("uses the English catalogue when that language is selected", () => {
    useLocaleForTests("en");
    expect(commandPendingToast("lock")).toEqual({ tone: "pending", text: "Sending: Locking…" });
    expect(commandSuccessToast("charge_start", false)).toEqual({ tone: "success", text: "Starting the charge: command sent." });
    expect(commandPendingToast("set_temperature", 21.5).text).toBe("Sending: Setpoint 21.5 °C…");
    useLocaleForTests("fr");
  });

  it("mentions the wake on success and maps a 422 to the command error text", () => {
    useLocaleForTests("fr");
    expect(commandSuccessToast("unlock", true).text).toBe(
      "Déverrouillage : commande envoyée. La voiture a été réveillée pour l'occasion.",
    );
    expect(commandErrorToast(new ApiError(422, "busy"))).toEqual({
      tone: "error",
      text: "La voiture est occupée : réessayez dans un instant.",
    });
  });
});
