import { describe, expect, it, vi } from "vitest";

// Papa.parse(File) needs FileReader, which Node lacks (same shim as csv-import.test.ts).
vi.mock("papaparse", async () => {
  const actual = (await vi.importActual("papaparse")) as { default: typeof import("papaparse") };
  const real = actual.default;
  return {
    default: {
      ...real,
      parse: (input: File, config: Record<string, unknown>) => {
        input.text().then((text) => real.parse(text, config as never));
      },
    },
  };
});

import {
  csvRowsToTransactions,
  parseAmount,
  parseCsv,
  parseSignedAmount,
  updateCsvRow,
  validateCsvRow,
} from "./csv-import";
import { transactionCreateSchema } from "./validation";
import type { Category } from "@/types";

function file(text: string): File {
  return new File([text], "t.csv", { type: "text/csv" });
}

describe("parseSignedAmount: Indian (en-IN) grouping", () => {
  it("reads lakh and crore grouping", () => {
    expect(parseSignedAmount("1,23,456.50")).toBe(123456.5);
    expect(parseSignedAmount("12,34,567")).toBe(1234567);
    expect(parseSignedAmount("৳1,23,456.50")).toBe(123456.5);
    expect(parseSignedAmount("1,23,45,678")).toBe(12345678);
    expect(parseSignedAmount("123,45,678")).toBe(12345678); // first group up to 3 digits
    expect(parseSignedAmount("12,34,567.891")).toBe(1234567.891);
  });

  it("keeps the sign, currency and bracket rules with Indian grouping", () => {
    expect(parseSignedAmount("-৳1,23,456.50")).toBe(-123456.5);
    expect(parseSignedAmount("Tk. 12,34,567")).toBe(1234567);
    expect(parseSignedAmount("12,34,567 BDT")).toBe(1234567);
    expect(parseSignedAmount("(1,23,456.50)")).toBe(123456.5);
    expect(parseAmount("-12,34,567")).toBe(1234567);
  });

  it("still reads Western grouping unchanged", () => {
    expect(parseSignedAmount("1,234")).toBe(1234);
    expect(parseSignedAmount("123,456")).toBe(123456);
    expect(parseSignedAmount("1,234,567.50")).toBe(1234567.5);
  });

  it("rejects groups that do not match the en-IN pattern", () => {
    for (const v of [
      "12,34,56",
      "1,234,56",
      "1234,56,789",
      "1,23,4567",
      "1,23,456,789",
      "12,34,567,",
      "1,23,45",
      "12,3,456",
      ",12,345",
      "1,23,456.5.0",
      "1,23,456,50",
    ]) {
      expect(parseSignedAmount(v), v).toBeNaN();
    }
  });
});

describe("CSV amounts with more than 2 decimals are rounded, not rejected", () => {
  const row = { date: "2025-03-01", description: "Tea", categoryId: "cat-food", notes: undefined };
  const noCats = [] as Category[];

  it("validateCsvRow checks the rounded amount", () => {
    expect(validateCsvRow({ ...row, amount: 12.345 })).toEqual([]);
    expect(validateCsvRow({ ...row, amount: 0.005 })).toEqual([]); // rounds up to 0.01
    expect(validateCsvRow({ ...row, amount: 0.004 })).toContain("Amount must be greater than 0");
    expect(validateCsvRow({ ...row, amount: 1e12 + 0.004 })).toEqual([]); // rounds to the cap
    expect(validateCsvRow({ ...row, amount: 1e12 + 0.5 })).toContain("Amount is too large");
    expect(validateCsvRow({ ...row, amount: NaN })).toContain("Amount is not a number");
  });

  it("parseCsv rounds the amount and keeps the raw text", async () => {
    const rows = await parseCsv(
      file('Date,Description,Amount\n2025-03-01,Tea,"12.345"\n2025-03-02,Cab,-7.999\n2025-03-03,Dust,0.004\n'),
      noCats,
      []
    );
    expect(rows[0]).toMatchObject({ amount: 12.35, rawAmount: "12.345", errors: [], selected: true });
    expect(rows[1]).toMatchObject({ amount: 8, errors: [] });
    expect(rows[2].errors).toContain("Amount must be greater than 0");
    expect(csvRowsToTransactions(rows).map((t) => t.amount)).toEqual([12.35, 8]);
  });

  it("updateCsvRow rounds an edited amount", async () => {
    const rows = await parseCsv(file("Date,Description,Amount\n2025-03-01,Tea,5\n"), noCats, []);
    expect(updateCsvRow(rows[0], { rawAmount: "3.456" }).amount).toBe(3.46);
  });

  it("an Indian-grouped amount imports as a valid row", async () => {
    const rows = await parseCsv(
      file('Date,Description,Amount\n2025-03-01,Rent,"৳1,23,456.50"\n'),
      noCats,
      []
    );
    expect(rows[0]).toMatchObject({ amount: 123456.5, errors: [] });
  });

  it("the rounded row passes the server schema", async () => {
    const rows = await parseCsv(file("Date,Description,Amount\n2025-03-01,Tea,12.345\n"), noCats, []);
    const [tx] = csvRowsToTransactions(rows);
    expect(transactionCreateSchema.safeParse(tx).success).toBe(true);
  });
});
