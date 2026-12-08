import { SpaceError } from "../../platform/errors";

/** Currencies whose minor unit is not 1/100. Everything else has 2 decimals. */
const DECIMALS: Record<string, number> = { JPY: 0, KRW: 0, VND: 0, IDR: 0, CLP: 0, ISK: 0, HUF: 0, TWD: 2, KWD: 3, BHD: 3, JOD: 3, OMR: 3, TND: 3 };

const SYMBOLS: Record<string, string> = { CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$", KRW: "₩", SGD: "S$", AUD: "A$", CAD: "C$" };

export function decimalsOf(currency: string): number {
  return DECIMALS[currency] ?? 2;
}

/**
 * "35.5" → 3550 minor units (CNY). Decimal strings only, never floats: more
 * decimals than the currency has is an error, not a rounding.
 */
export function parseAmount(value: string, currency: string, field: string, options: { allowNegative?: boolean; allowZero?: boolean } = {}): number {
  const clean = value.trim().replace(/[,\s_]/g, "").replace(/^\+/, "");
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(clean);
  if (!m) throw new SpaceError("invalid_input", `${field} must be a decimal string such as "35.50" (got "${value}").`);
  const decimals = decimalsOf(currency);
  const fraction = m[3] ?? "";
  if (fraction.replace(/0+$/, "").length > decimals) {
    throw new SpaceError("invalid_input", `${field}: ${currency} has ${decimals} decimal places; "${value}" has more.`);
  }
  const minor = Number(m[2]) * 10 ** decimals + Number((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (!Number.isSafeInteger(minor) || minor > 1e15) throw new SpaceError("invalid_input", `${field} is too large.`);
  const signed = m[1] === "-" ? -minor : minor;
  if (signed < 0 && !options.allowNegative) throw new SpaceError("invalid_input", `${field} must be positive.`);
  if (signed === 0 && !options.allowZero) throw new SpaceError("invalid_input", `${field} must not be zero.`);
  return signed;
}

/** 3550, CNY → "35.50"; signed, no grouping (for agents and inputs). */
export function formatMinor(minor: number, currency: string): string {
  const decimals = decimalsOf(currency);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  if (decimals === 0) return `${sign}${abs}`;
  const unit = 10 ** decimals;
  return `${sign}${Math.floor(abs / unit)}.${String(abs % unit).padStart(decimals, "0")}`;
}

/** 355000, CNY → "¥3,550.00" (for people: activity lines, pushes). */
export function displayMoney(minor: number, currency: string): string {
  const [whole, fraction] = formatMinor(Math.abs(minor), currency).split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const number = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  const sign = minor < 0 ? "−" : "";
  const symbol = SYMBOLS[currency];
  return symbol ? `${sign}${symbol}${number}` : `${sign}${number} ${currency}`;
}

/** Minor units of `from` converted to `to` at `rate` (units of `to` per unit of `from`), rounded half away from zero. */
export function convert(minor: number, from: string, to: string, rate: number): number {
  const value = (minor / 10 ** decimalsOf(from)) * rate * 10 ** decimalsOf(to);
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** Splits `total` across `weights` proportionally; the remainder goes to the largest share so the parts sum exactly. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const parts = weights.map((w) => Math.round((total * w) / sum));
  const diff = total - parts.reduce((a, b) => a + b, 0);
  if (diff !== 0) {
    let largest = 0;
    weights.forEach((w, i) => {
      if (Math.abs(w) > Math.abs(weights[largest]!)) largest = i;
    });
    parts[largest]! += diff;
  }
  return parts;
}
