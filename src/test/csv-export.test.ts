import { describe, expect, it } from "vitest";
import { csvTextCell } from "@/lib/csvExport";

describe("csvTextCell", () => {
  it.each(["=HYPERLINK(\"https://evil.example\")", "+cmd", "-2+3", "@SUM(1,2)"])(
    "neutralizes spreadsheet formula %s",
    (value) => expect(csvTextCell(value)).toBe(`"'${value.replace(/"/g, '""')}"`),
  );

  it("preserves ordinary text and escapes quotes", () => {
    expect(csvTextCell('Tim said "hello"')).toBe('"Tim said ""hello"""');
  });

  it("neutralizes formulas preceded by whitespace", () => {
    expect(csvTextCell("  =1+1")).toBe("\"'  =1+1\"");
  });
});
