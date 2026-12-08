export type ChargeKind = "supercharger" | "dc" | "ac" | "unknown";

export function chargeKind(input: { charger_type?: string | null; is_dc?: boolean | null }): ChargeKind {
  if (typeof input.charger_type === "string" && /supercharg/i.test(input.charger_type)) return "supercharger";
  if (input.is_dc === true) return "dc";
  if (input.is_dc === false) return "ac";
  return "unknown";
}