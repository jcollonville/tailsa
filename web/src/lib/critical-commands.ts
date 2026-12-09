import type { CommandName } from "../api/client.js";
import type { Confirmation } from "../components/confirm.js";
import { t } from "../i18n/i18n.js";
import type { Messages } from "../i18n/fr.js";

type MessageKey = keyof Messages;

/**
 * Commands that need a confirmation before they are sent: they open or unlock the car, so a
 * stray tap could leave it exposed. Every screen that sends commands goes through
 * `commandConfirmation`, which reads this list: adding a command here protects every button
 * that sends it.
 */
export const CRITICAL_COMMANDS = ["unlock", "open_frunk", "actuate_trunk", "vent_windows", "close_windows", "sentry_on", "sentry_off"] as const satisfies readonly CommandName[];

export type CriticalCommand = (typeof CRITICAL_COMMANDS)[number];

export function isCriticalCommand(command: CommandName): command is CriticalCommand {
  return (CRITICAL_COMMANDS as readonly CommandName[]).includes(command);
}

/** Question (dialog title) and action (confirm button) of each critical command. */
const TEXT: Record<CriticalCommand, { title: MessageKey; action: MessageKey }> = {
  unlock: { title: "commandConfirm.unlock", action: "ctl.lock.doOff" },
  open_frunk: { title: "commandConfirm.open_frunk", action: "ctl.frunk.do" },
  actuate_trunk: { title: "commandConfirm.actuate_trunk", action: "ctl.trunk.do" },
  vent_windows: { title: "commandConfirm.vent_windows", action: "ctl.windows.doOn" },
  close_windows: { title: "commandConfirm.close_windows", action: "ctl.windows.doOff" },
  sentry_on: { title: "commandConfirm.sentry_on", action: "ctl.sentry.doOn" },
  sentry_off: { title: "commandConfirm.sentry_off", action: "ctl.sentry.doOff" },
};

/**
 * The confirmation to show before `command`, or `null` when it can be sent in one tap.
 * `send` runs only when the user confirms.
 */
export function commandConfirmation(command: CommandName, send: () => Promise<void>): Confirmation | null {
  if (!isCriticalCommand(command)) return null;
  const text = TEXT[command];
  return {
    title: t(text.title),
    message: t("confirm.wake"),
    confirmLabel: t(text.action),
    danger: true,
    focusCancel: true,
    run: send,
  };
}
