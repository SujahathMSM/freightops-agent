import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CARRIERS,
  SHIPMENTS,
  makeContainerNumber,
  prng,
  type ChargeCode,
  type Currency,
  type ExtractedInvoice,
  type ExtractedLine,
  type FindingType,
  type Shipment,
} from "@freightops/core";

/**
 * Builds the eval set: carrier invoices in three different layouts, with
 * known problems planted on purpose, plus the correct answer for each.
 *
 * Labels come from what was planted, not from running the validator, so the
 * eval can actually disagree with the code. Deterministic (seeded): the same
 * dataset every time, so scores are comparable across runs and models.
 */

const OUT = join(__dirname, "dataset");
const COUNT = 48;
const rand = prng(7);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const chance = (p: number) => rand() < p;

type CarrierName = (typeof CARRIERS)[number]["name"];

// How each carrier words each charge. Several variants so the model can't memorize one string.
const WORDING: Record<CarrierName, Partial<Record<ChargeCode, string[]>>> = {
  "Kestrel Container Line": {
    OCEAN_FREIGHT: ["Basic Ocean Freight", "Ocean Freight (FCL)"],
    BAF: ["Bunker Adjustment Factor", "Bunker Adj. Factor"],
    THC_ORIGIN: ["Origin Terminal Handling", "THC - Port of Loading"],
    THC_DEST: ["Destination Terminal Handling", "THC - Port of Discharge"],
    DOC_FEE: ["Documentation Fee", "B/L Fee"],
    ISPS: ["ISPS Surcharge", "Port Security Fee"],
    CUSTOMS_CLEARANCE: ["Customs Clearance", "Import Customs Filing"],
    DRAYAGE: ["Drayage to Warehouse", "Inland Haulage (truck)"],
    DEMURRAGE: ["Demurrage 4 days @ 95.00"],
    DETENTION: ["Detention 3 days"],
  },
  "Bluewater Shipping": {
    OCEAN_FREIGHT: ["Ocean freight - FCL", "Sea freight 40HC"],
    BAF: ["Fuel surcharge (BAF)", "Bunker surcharge"],
    THC_ORIGIN: ["Terminal handling, Shanghai (origin)", "Origin THC"],
    THC_DEST: ["Destination THC Rotterdam", "Terminal handling at destination"],
    DOC_FEE: ["Bill of lading fee", "Docs fee"],
    ISPS: ["ISPS", "Security surcharge (ISPS)"],
    CUSTOMS_CLEARANCE: ["Customs brokerage", "Clearance & filing"],
    DRAYAGE: ["Trucking port-warehouse", "Drayage"],
    DEMURRAGE: ["Terminal storage beyond free time (demurrage)"],
    DETENTION: ["Container detention charge"],
  },
  "Northwind Ocean Line": {
    OCEAN_FREIGHT: ["Seefracht / Sea freight", "Grundfracht / Base freight"],
    BAF: ["Bunkerzuschlag / BAF", "Treibstoffzuschlag / Fuel surcharge"],
    THC_ORIGIN: ["THC Ladehafen / origin", "Terminalgebühr Abgangshafen / THC origin"],
    THC_DEST: ["THC Löschhafen / destination", "Terminalgebühr Zielhafen / THC destination"],
    DOC_FEE: ["Dokumentationsgebühr / Documentation", "B/L-Gebühr / B/L fee"],
    ISPS: ["ISPS-Zuschlag / ISPS"],
    CUSTOMS_CLEARANCE: ["Zollabfertigung / Customs clearance"],
    DRAYAGE: ["LKW-Vorlauf / Trucking"],
    DEMURRAGE: ["Demurrage (Lagergeld) 5 Tage"],
    DETENTION: ["Detention (Containermiete) 4 Tage"],
  },
};

const UNMAPPABLE = ["Equipment imbalance surcharge", "Peak season surcharge", "Container cleaning fee"];

const us = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eu = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round2 = (n: number) => Math.round(n * 100) / 100;

interface Draft {
  carrier: (typeof CARRIERS)[number];
  shipment: Shipment;
  invoiceNumber: string;
  containerNumber: string;
  currency: Currency;
  lines: ExtractedLine[];
  statedTotal: number;
  date: Date;
}

function spacedContainer(c: string) {
  return `${c.slice(0, 4)} ${c.slice(4, 10)}-${c.slice(10)}`;
}

function render(d: Draft): string {
  const dateIso = d.date.toISOString().slice(0, 10);
  if (d.carrier.name === "Kestrel Container Line") {
    const rows = d.lines.map((l) => `${l.description.padEnd(36)}${us(l.amount).padStart(12)}`);
    return [
      "KESTREL CONTAINER LINE",
      "Freight Invoice",
      "",
      `Invoice No:   ${d.invoiceNumber}`,
      `Invoice Date: ${dateIso}`,
      "Bill To:      Flexport International B.V., Amsterdam",
      `Container:    ${spacedContainer(d.containerNumber)}`,
      `Vessel/Voy:   KESTREL DAWN / 0${40 + (d.invoiceNumber.length % 9)}E`,
      `Currency:     ${d.currency}`,
      "",
      `${"Description".padEnd(36)}${"Amount".padStart(12)}`,
      "-".repeat(48),
      ...rows,
      "-".repeat(48),
      `${"TOTAL DUE".padEnd(30)}${`${d.currency} ${us(d.statedTotal)}`.padStart(18)}`,
      "",
      "Payment terms: 30 days net.",
    ].join("\n");
  }
  if (d.carrier.name === "Bluewater Shipping") {
    const sym = d.currency === "USD" ? "$" : "€";
    const rows = d.lines.map((l, i) => ` ${i + 1}. ${l.description} ${".".repeat(Math.max(3, 40 - l.description.length))} ${sym}${us(l.amount)}`);
    const date = d.date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return [
      "Bluewater Shipping Ltd. | Tax invoice",
      `Ref: ${d.invoiceNumber}    Date: ${date}`,
      "Customer: Flexport International B.V.",
      `Equipment: ${d.containerNumber} (40HC)`,
      "",
      "Charges",
      ...rows,
      "",
      `Amount payable: ${sym}${us(d.statedTotal)}`,
      "Please quote our reference with your payment.",
    ].join("\n");
  }
  const rows = d.lines.map((l, i) => `${i + 1} | ${l.description} | ${eu(l.amount)}`);
  const date = `${dateIso.slice(8, 10)}.${dateIso.slice(5, 7)}.${dateIso.slice(0, 4)}`;
  return [
    "NORTHWIND OCEAN LINE A/S",
    `RECHNUNG / INVOICE  Nr. ${d.invoiceNumber}`,
    `Datum / Date: ${date}`,
    "Empfänger / Bill to: Flexport International B.V.",
    `Container-Nr.: ${spacedContainer(d.containerNumber)}`,
    "",
    `Pos | Leistung / Service | Betrag ${d.currency}`,
    ...rows,
    "",
    `Gesamtbetrag / Total: ${d.currency} ${eu(d.statedTotal)}`,
  ].join("\n");
}

type Plant =
  | "RATE_MISMATCH"
  | "DUPLICATE_CHARGE"
  | "UNAGREED_CHARGE"
  | "UNMAPPED_CHARGE"
  | "TOTAL_MISMATCH"
  | "CONTAINER_INVALID"
  | "SHIPMENT_NOT_FOUND"
  | "CURRENCY_MISMATCH"
  | "DUPLICATE_INVOICE";

const STACKABLE: Plant[] = ["RATE_MISMATCH", "DUPLICATE_CHARGE", "UNAGREED_CHARGE", "UNMAPPED_CHARGE", "TOTAL_MISMATCH"];
const EXCLUSIVE: Plant[] = ["CONTAINER_INVALID", "SHIPMENT_NOT_FOUND", "CURRENCY_MISMATCH", "DUPLICATE_INVOICE"];

function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, "invoices"), { recursive: true });

  const issued: Array<{ carrier: string; invoiceNumber: string }> = [];
  const labels = [];

  for (let i = 0; i < COUNT; i++) {
    const shipment = SHIPMENTS[i % SHIPMENTS.length]!;
    const carrier = CARRIERS.find((c) => c.name === shipment.carrier)!;
    const wording = WORDING[carrier.name];

    const lines: ExtractedLine[] = shipment.rates
      .filter((r) => !["CUSTOMS_CLEARANCE", "DRAYAGE"].includes(r.code) || chance(0.7))
      .map((r) => ({ code: r.code, amount: r.amount, description: pick(wording[r.code]!) }));

    const draft: Draft = {
      carrier,
      shipment,
      invoiceNumber: `${carrier.owner}-${26}-${String(40000 + Math.floor(rand() * 59999))}`,
      containerNumber: shipment.containerNumber,
      currency: shipment.currency,
      lines,
      statedTotal: 0,
      date: new Date(Date.UTC(2026, 10, 2 + (i % 26))),
    };

    // ~35% clean, ~50% one problem, ~15% two stackable problems.
    const plants: Plant[] = [];
    const roll = rand();
    if (roll >= 0.35) {
      const sameCarrierEarlier = issued.filter((x) => x.carrier === carrier.name);
      const pool = [...STACKABLE, ...STACKABLE, ...EXCLUSIVE].filter((p) => p !== "DUPLICATE_INVOICE" || sameCarrierEarlier.length > 0);
      const first = pick(pool);
      plants.push(first);
      if (roll >= 0.85 && STACKABLE.includes(first)) {
        const second = pick(STACKABLE.filter((p) => p !== first));
        plants.push(second);
      }
    }

    let totalOffset = 0;
    for (const p of plants) {
      switch (p) {
        case "RATE_MISMATCH": {
          const line = pick(draft.lines.filter((l) => l.code !== "ISPS" && l.code !== "DOC_FEE"));
          line.amount = round2(line.amount * (1.08 + rand() * 0.12));
          break;
        }
        case "DUPLICATE_CHARGE": {
          const original = pick(draft.lines);
          const alt = wording[original.code]!.find((w) => w !== original.description) ?? original.description;
          draft.lines.push({ ...original, description: alt });
          break;
        }
        case "UNAGREED_CHARGE": {
          const code: ChargeCode = chance(0.5) ? "DEMURRAGE" : "DETENTION";
          draft.lines.push({ code, description: wording[code]![0]!, amount: round2(250 + rand() * 400) });
          break;
        }
        case "UNMAPPED_CHARGE":
          draft.lines.push({ code: "UNKNOWN", description: pick(UNMAPPABLE), amount: round2(40 + rand() * 160) });
          break;
        case "TOTAL_MISMATCH":
          totalOffset = pick([100, -50, 90, 1000]);
          break;
        case "CONTAINER_INVALID": {
          const c = draft.containerNumber;
          draft.containerNumber = `${c.slice(0, 10)}${(Number(c[10]) + 1 + Math.floor(rand() * 8)) % 10}`;
          break;
        }
        case "SHIPMENT_NOT_FOUND":
          draft.containerNumber = makeContainerNumber(carrier.owner, 900000 + i);
          break;
        case "CURRENCY_MISMATCH":
          draft.currency = draft.currency === "USD" ? "EUR" : "USD";
          break;
        case "DUPLICATE_INVOICE":
          draft.invoiceNumber = pick(issued.filter((x) => x.carrier === carrier.name)).invoiceNumber;
          break;
      }
    }

    draft.statedTotal = round2(draft.lines.reduce((s, l) => s + l.amount, 0) + totalOffset);
    issued.push({ carrier: carrier.name, invoiceNumber: draft.invoiceNumber });

    const file = `inv-${String(i + 1).padStart(3, "0")}-${carrier.owner.toLowerCase()}.txt`;
    writeFileSync(join(OUT, "invoices", file), render(draft) + "\n");

    const expected: ExtractedInvoice = {
      invoiceNumber: draft.invoiceNumber,
      carrier: carrier.name,
      containerNumber: draft.containerNumber,
      currency: draft.currency,
      lines: draft.lines,
      statedTotal: draft.statedTotal,
    };
    labels.push({
      file,
      shipmentId: plants.includes("SHIPMENT_NOT_FOUND") || plants.includes("CONTAINER_INVALID") ? null : shipment.id,
      planted: plants,
      expectedFindings: [...new Set(plants)].sort() as FindingType[],
      expected,
    });
  }

  writeFileSync(join(OUT, "labels.json"), JSON.stringify(labels, null, 2) + "\n");
  const clean = labels.filter((l) => l.planted.length === 0).length;
  console.log(`wrote ${labels.length} invoices (${clean} clean, ${labels.length - clean} with planted problems) to ${OUT}`);
}

main();
