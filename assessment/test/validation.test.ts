import { expect, test } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import { exportRows, importRows, parseCsv } from "../lib/spreadsheets";
import { answer, configuration } from "../lib/validation";

test("CSV preserves quoted separators, escaped quotes, and line breaks", () => {
  expect(parseCsv('\uFEFFname,email\r\n"A, ""B""\r\nC",name@example.com')).toEqual([
    ["name", "email"], ['A, "B"\nC', "name@example.com"],
  ]);
  expect(() => parseCsv('a,"incomplete')).toThrow("INVALID_CSV");
});

test("invitation imports reject duplicate normalized emails and identify the row", async () => {
  const file = new File(["name,email\nFirst,FIRST@example.com\nDuplicate,first@example.com"], "import.csv");
  await expect(importRows(file, "invitations")).rejects.toMatchObject({
    code: "INVALID_ROWS", details: [{ row: 3, fields: { email: ["Duplicate email in this file."] } }],
  });
});

test("workbook questions retain numerical answer and tolerance", async () => {
  const data = await writeXlsxFile([
    ["text", "type", "correct", "tolerance"],
    ["Round the measurement", "number", 10, 0.05],
  ]).toArrayBuffer();
  await expect(importRows(new File([data], "questions.xlsx"), "questions")).resolves.toMatchObject([
    { text: "Round the measurement", type: "number", value: 10, tolerance: 0.05 },
  ]);
});

test("exports preserve real numbers and neutralize potentially executable CSV cell text", async () => {
  const csv = await exportRows([["Name", "Score"], [" =SUM(1,2)", -1]], "csv");
  expect(await csv.text()).toContain(`"' =SUM(1,2)","-1"`);
  const xlsx = await exportRows([["Name", "Score"], ["Candidate", -1]], "xlsx");
  expect(Buffer.from(await xlsx.arrayBuffer()).subarray(0, 2).toString()).toBe("PK");
});

test("answer writes reject invalid versions and non-finite numbers", () => {
  expect(answer.safeParse({ value: 0, version: 1 }).success).toBe(true);
  expect(answer.safeParse({ value: Infinity, version: 1 }).success).toBe(false);
  expect(answer.safeParse({ value: null, version: 0 }).success).toBe(false);
});

test("simultaneous publication and availability respect closed time", () => {
  const config = {
    title: "Test", description: "", questionCount: 40, durationSeconds: 1800, passingMarks: 20,
    negativeMarking: false, mode: "one", randomization: "fixed",
    startsAt: "2026-12-18T10:00:00+05:30", endsAt: "2026-12-18T11:00:00+05:30",
    resultAt: "2026-12-18T10:45:00+05:30", timezone: "Asia/Kolkata", simultaneous: true, notify: false, review: false,
  };
  expect(configuration.safeParse(config).success).toBe(false);
  expect(configuration.safeParse({ ...config, simultaneous: false }).success).toBe(true);
});

test("the selected timezone determines the release instant", async () => {
  const { zonedTimestamp } = await import("../lib/client");
  expect(zonedTimestamp("2026-12-18T10:00", "Asia/Kolkata")).toBe("2026-12-18T04:30:00.000Z");
  expect(() => zonedTimestamp("2026-11-01T01:30", "America/New_York")).toThrow();
});

test("timed questions force one-at-a-time display and must fit within the duration", () => {
  const base = {
    title: "Timed", description: "", questionCount: 30, durationSeconds: 1920, passingMarks: 0, negativeMarking: false,
    mode: "all", randomization: "fixed", startsAt: "2027-01-01T04:30:00.000Z", endsAt: "2027-01-02T04:30:00.000Z",
    resultAt: null, timezone: "Asia/Kolkata", simultaneous: true, notify: false, review: false,
  };
  const timed = configuration.parse({ ...base, questionSeconds: 60, scanShield: true });
  expect(timed).toMatchObject({ mode: "one", questionSeconds: 60, scanShield: true });
  expect(configuration.parse(base)).toMatchObject({ mode: "all", questionSeconds: 0, scanShield: false });
  expect(configuration.safeParse({ ...base, questionSeconds: 63 }).success).toBe(false);
  expect(configuration.safeParse({ ...base, questionSeconds: 5 }).success).toBe(false);
});
