import { describe, expect, it } from "vitest";

import { csvCell, issuesToCsv, ISSUE_CSV_HEADER } from "@/lib/enterprise-import/issues-csv";
import type { IssueRecord } from "@/lib/enterprise-import/plan";

const RECORD: IssueRecord = {
  source: "model.xlsx / Attributes",
  line: 9,
  entity: "Customer",
  attribute: "Name",
  dataType: "Varchar(20)",
  primary: true,
  foreign: false,
  mandatory: true,
  domain: "Sales",
  role: "data",
  comment: 'The "display" name',
  note: "Reason, with a comma",
};

describe("csvCell", () => {
  it("quotes every cell and doubles inner quotes", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("")).toBe('""');
  });

  it("prefixes a cell that a spreadsheet would read as a formula, so it cannot run", () => {
    for (const value of ["=1+1", "+cmd", "-2", "@SUM(A1)", "\tcmd", "\rcmd", "  =cmd", " \t+x"]) {
      expect(csvCell(value)).toBe(`"'${value}"`);
    }
  });

  it("leaves ordinary text, numbers in the middle and accents alone", () => {
    expect(csvCell("Customer ID")).toBe('"Customer ID"');
    expect(csvCell("a=b")).toBe('"a=b"');
    expect(csvCell("Café")).toBe('"Café"');
  });
});

describe("issuesToCsv", () => {
  it("writes the header and one line per record, with CRLF ends", () => {
    const csv = issuesToCsv([RECORD]);
    expect(csv.split("\r\n")).toEqual([
      ISSUE_CSV_HEADER.map((h) => `"${h}"`).join(","),
      '"model.xlsx / Attributes","9","Customer","Name","Varchar(20)","Yes","","Yes","Sales","data","The ""display"" name","Reason, with a comma"',
      "",
    ]);
  });

  it("leaves the line empty for a whole file or sheet", () => {
    const csv = issuesToCsv([{ ...RECORD, line: null, note: "Not used" }]);
    expect(csv.split("\r\n")[1].startsWith('"model.xlsx / Attributes","","Customer"')).toBe(true);
  });

  it("neutralizes a formula in a comment cell", () => {
    const csv = issuesToCsv([{ ...RECORD, comment: "=HYPERLINK(\"http://x\")" }]);
    expect(csv).toContain('"\'=HYPERLINK(""http://x"")"');
  });
});
