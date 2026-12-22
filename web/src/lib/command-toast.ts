import { ApiError, type CommandName } from "../api/client.js";
import type { Toast } from "../components/toast.js";
import { t } from "../i18n/i18n.js";
import { commandErrorText, tk } from "./controls.js";
import { number } from "./format.js";

/** Display name of a vehicle command, including the setpoint when the command carries one. */
export function commandToastName(command: CommandName, value?: number): string {
  if (command === "set_temperature" && typeof value === "number") {
    return t("cmd.set_temperature", `${number(value, 1)} °C`);
  }
  if (command === "set_charge_limit" && typeof value === "number") {
    return t("cmd.set_charge_limit", `${number(value, 0)} %`);
  }
  return tk(`cmd.${command}`);
}

export function commandPendingToast(command: CommandName, value?: number): Toast {
  return { tone: "pending", text: t("command.toast.sending", commandToastName(command, value)) };
}

export function commandSuccessToast(command: CommandName, woke: boolean, value?: number): Toast {
  const sent = t("command.toast.sent", commandToastName(command, value));
  return { tone: "success", text: woke ? `${sent} ${t("controls.woke")}` : sent };
}

export function commandErrorToast(error: unknown): Toast {
  const text =
    error instanceof ApiError && error.status === 422
      ? commandErrorText(error.message)
      : error instanceof Error
        ? error.message
        : t("controls.error.failed");
  return { tone: "error", text };
}
