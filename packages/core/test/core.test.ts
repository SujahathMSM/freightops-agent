import { describe, expect, it } from "vitest";
import {
  ExtractionError,
  ScriptedLlm,
  aliasKey,
  applyCustomerRules,
  decideRoute,
  extractInvoice,
  isValidContainerNumber,
  makeContainerNumber,
  nextAllowedSendTime,
  validateInvoice,
  type ExtractedInvoice,
  type Shipment,
} from "../src";

describe("ISO 6346 container numbers", () => {
  it("accepts a known-valid number and rejects a one-digit typo", () => {
    expect(isValidContainerNumber("CSQU3054383")).toBe(true); // example from the standard
    expect(isValidContainerNumber("CSQU3054384")).toBe(false);
    expect(isValidContainerNumber("CSQU 305438-3")).toBe(true);
  });
  it("makeContainerNumber always produces valid numbers", () => {
    for (let i = 0; i < 200; i++) expect(isValidContainerNumber(makeContainerNumber("ABC", i * 37))).toBe(true);
  });
});

const container = makeContainerNumber("KCL", 123456);
const shipment: Shipment = {
  id: "FLX-1",
  customerId: "C1",
  carrier: "Kestrel Container Line",
  containerNumber: container,
  currency: "USD",
  rates: [
    { code: "OCEAN_FREIGHT", amount: 2000 },
    { code: "BAF", amount: 300 },
    { code: "THC_ORIGIN", amount: 200 },
  ],
};
const cleanInvoice = (): ExtractedInvoice => ({
  invoiceNumber: "INV-1",
  carrier: "Kestrel Container Line",
  containerNumber: container,
  currency: "USD",
  lines: [
    { description: "Basic ocean freight", code: "OCEAN_FREIGHT", amount: 2000 },
    { description: "Bunker adj.", code: "BAF", amount: 300 },
    { description: "THC origin", code: "THC_ORIGIN", amount: 200 },
  ],
  statedTotal: 2500,
});
const types = (inv: ExtractedInvoice, prior: string[] = [], s: Shipment | null = shipment) =>
  validateInvoice(inv, { shipment: s, priorInvoiceNumbers: prior }).map((f) => f.type).sort();

describe("validateInvoice", () => {
  it("passes a clean invoice", () => expect(types(cleanInvoice())).toEqual([]));

  it("tolerates rounding but flags real rate differences", () => {
    const inv = cleanInvoice();
    inv.lines[0]!.amount = 2005; // within 0.5%
    inv.statedTotal = 2505;
    expect(types(inv)).toEqual([]);
    inv.lines[0]!.amount = 2150;
    inv.statedTotal = 2650;
    expect(types(inv)).toEqual(["RATE_MISMATCH"]);
  });

  it("flags duplicate charges once and does not double-report them as rate issues", () => {
    const inv = cleanInvoice();
    inv.lines.push({ description: "Bunker surcharge", code: "BAF", amount: 300 });
    inv.statedTotal = 2800;
    expect(types(inv)).toEqual(["DUPLICATE_CHARGE"]);
  });

  it("stops at a bad check digit instead of reporting a missing shipment too", () => {
    const inv = cleanInvoice();
    inv.containerNumber = container.slice(0, 10) + String((Number(container[10]) + 1) % 10);
    expect(types(inv, [], null)).toEqual(["CONTAINER_INVALID"]);
  });

  it("reports a currency mismatch once instead of every line as a rate mismatch", () => {
    const inv = cleanInvoice();
    inv.currency = "EUR";
    expect(types(inv)).toEqual(["CURRENCY_MISMATCH"]);
  });

  it("covers totals, duplicates, unknown and unagreed charges", () => {
    const inv = cleanInvoice();
    inv.lines.push({ description: "Storage at terminal", code: "DEMURRAGE", amount: 450 });
    inv.lines.push({ description: "Equipment imbalance surcharge", code: "UNKNOWN", amount: 75 });
    inv.statedTotal = 9999;
    expect(types(inv, ["INV-1"])).toEqual(
      ["DUPLICATE_INVOICE", "TOTAL_MISMATCH", "UNAGREED_CHARGE", "UNMAPPED_CHARGE"].sort(),
    );
  });
});

describe("decideRoute", () => {
  it("auto-approves only with no findings and under the limit", () => {
    expect(decideRoute([], 2500, []).route).toBe("auto_approve");
    expect(decideRoute([], 2500, [{ kind: "auto_approve_max", amount: 2000 }]).route).toBe("review");
    expect(decideRoute([{ type: "UNMAPPED_CHARGE", severity: "warning", message: "x" }], 10, []).route).toBe("review");
  });
});

describe("customer rules", () => {
  it("merges and renames while keeping carrier line order", () => {
    const lines = [
      { description: "a", code: "OCEAN_FREIGHT" as const, amount: 2000 },
      { description: "b", code: "THC_ORIGIN" as const, amount: 200.1 },
      { description: "c", code: "BAF" as const, amount: 300 },
      { description: "d", code: "THC_DEST" as const, amount: 250.2 },
    ];
    const out = applyCustomerRules(lines, [
      { kind: "merge_lines", codes: ["THC_ORIGIN", "THC_DEST"], label: "Port handling" },
      { kind: "rename_line", code: "OCEAN_FREIGHT", label: "Sea freight" },
    ]);
    expect(out.map((l) => [l.label, l.amount])).toEqual([
      ["Sea freight", 2000],
      ["Port handling", 450.3],
      ["Bunker adjustment", 300],
    ]);
  });

  it("holds invoices until the customer's weekday", () => {
    const friday = [{ kind: "send_on_weekday" as const, weekday: 5 }];
    const wed = new Date("2026-12-02T15:00:00Z");
    expect(nextAllowedSendTime(wed, friday)?.toISOString()).toBe("2026-12-04T09:00:00.000Z");
    expect(nextAllowedSendTime(new Date("2026-12-04T15:00:00Z"), friday)).toBeNull();
    expect(nextAllowedSendTime(new Date("2026-12-05T08:00:00Z"), friday)?.toISOString()).toBe("2026-12-11T09:00:00.000Z");
    expect(nextAllowedSendTime(wed, [])).toBeNull();
  });
});

describe("extractInvoice", () => {
  const good = JSON.stringify({ ...cleanInvoice(), containerNumber: `${container.slice(0, 4)} ${container.slice(4)}` });

  it("normalizes the container number", async () => {
    const r = await extractInvoice("text", new ScriptedLlm([good]));
    expect(r.invoice.containerNumber).toBe(container);
    expect(r.repaired).toBe(false);
  });

  it("sends validation errors back once, then gives up with ExtractionError", async () => {
    const llm = new ScriptedLlm(['{"invoiceNumber": "X"}', good]);
    const r = await extractInvoice("text", llm);
    expect(r.repaired).toBe(true);
    expect(llm.calls[1]!.at(-1)!.content).toContain("failed validation");

    await expect(extractInvoice("text", new ScriptedLlm(["nope", "still nope"]))).rejects.toBeInstanceOf(ExtractionError);
  });

  it("lets learned aliases override the model's code", async () => {
    const withUnknown = JSON.parse(good);
    withUnknown.lines[1].code = "UNKNOWN";
    const aliases = new Map([[aliasKey("Kestrel Container Line", "BUNKER ADJ"), "BAF" as const]]);
    const r = await extractInvoice("text", new ScriptedLlm([JSON.stringify(withUnknown)]), aliases);
    expect(r.invoice.lines[1]!.code).toBe("BAF");
    expect(r.aliasLines).toEqual([1]);
  });
});
