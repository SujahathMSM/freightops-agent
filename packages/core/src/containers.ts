/**
 * ISO 6346 container numbers: 3-letter owner code, category letter (U/J/Z),
 * 6-digit serial, 1 check digit. A typo in one digit almost always breaks the
 * check digit, which makes this a cheap, deterministic way to catch both OCR
 * mistakes and LLM extraction mistakes before we look anything up.
 */

// Letter values skip multiples of 11 (11, 22, 33), per the standard.
const LETTER_VALUES: Record<string, number> = (() => {
  const values: Record<string, number> = {};
  let v = 10;
  for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    if (v % 11 === 0) v++;
    values[ch] = v++;
  }
  return values;
})();

export function normalizeContainerNumber(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

export function computeCheckDigit(first10: string): number {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const ch = first10[i]!;
    const value = i < 4 ? LETTER_VALUES[ch] : Number(ch);
    if (value === undefined || Number.isNaN(value)) throw new Error(`bad char ${ch}`);
    sum += value * 2 ** i;
  }
  return (sum % 11) % 10;
}

export function isValidContainerNumber(raw: string): boolean {
  const n = normalizeContainerNumber(raw);
  if (!/^[A-Z]{3}[UJZ]\d{7}$/.test(n)) return false;
  return computeCheckDigit(n.slice(0, 10)) === Number(n[10]);
}

/** Builds a valid container number from owner code + serial. Used by seed data and the eval generator. */
export function makeContainerNumber(owner: string, serial: number): string {
  const first10 = `${owner.toUpperCase()}U${String(serial).padStart(6, "0")}`;
  return `${first10}${computeCheckDigit(first10)}`;
}
