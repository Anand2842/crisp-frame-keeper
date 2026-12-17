import { randomUUID } from "node:crypto";
import { unzipSync, zipSync } from "fflate";
import { ApiError } from "./supabase";
import { invite, question } from "./validation";

export function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const source = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < source.length; i++) {
    const character = source[i];
    if (quoted) {
      if (character === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (character === '"') { quoted = false; closed = true; }
      else cell += character;
    } else if (character === "," || character === "\n") {
      row.push(cell);
      cell = "";
      closed = false;
      if (character === "\n") { rows.push(row); row = []; }
    } else {
      if (closed || character === '"' && cell) throw new ApiError("INVALID_CSV", 422);
      if (character === '"') quoted = true;
      else cell += character;
    }
  }
  if (quoted) throw new ApiError("INVALID_CSV", 422);
  if (row.length || cell || closed) rows.push([...row, cell]);
  return rows;
}

type CellRow = Record<string, string>;
export async function importRows(file: File, type: "questions" | "invitations") {
  if (file.size > 512_000) throw new ApiError("FILE_TOO_LARGE", 413);
  let rows: string[][];
  if (file.name.toLowerCase().endsWith(".csv")) rows = parseCsv(await file.text());
  else if (type === "questions" && file.name.toLowerCase().endsWith(".xlsx")) {
    const { readSheet } = await import("read-excel-file/node");
    try {
      let entries = 0;
      let expanded = 0;
      const zip = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter(entry) {
        if (++entries > 200 || (expanded += entry.originalSize) > 8_000_000) throw new Error("Workbook exceeds expanded size limit");
        return true;
      } });
      const workbook = await readSheet(zipSync(zip));
      if (workbook.length > 501 || workbook.some((row) => row.length > 40)) throw new Error("Workbook exceeds row or column limit");
      rows = workbook.map((row) => row.map((value) => value == null ? "" : String(value)));
    } catch { throw new ApiError("INVALID_XLSX", 422); }
  } else throw new ApiError("UNSUPPORTED_FILE", 422);

  const [header, ...records] = rows;
  if (!header || !records.length || records.length > 500) throw new ApiError("INVALID_ROWS", 422);
  const keys = header.map((value) => value.trim().toLowerCase());
  if (new Set(keys).size !== keys.length || keys.some((key) => !key)) throw new ApiError("INVALID_COLUMNS", 422);
  const results: unknown[] = [];
  const errors: { row: number; fields: unknown }[] = [];
  const emails = new Set<string>();
  for (const [index, record] of records.entries()) {
    if (!record.some((field) => field.trim())) continue;
    const fields: CellRow = Object.fromEntries(keys.map((key, column) => [key, record[column]?.trim() ?? ""]));
    if (record.length > keys.length) {
      errors.push({ row: index + 2, fields: "Too many columns." });
      continue;
    }
    const checked = type === "invitations" ? invite.safeParse({
      name: fields.name, email: fields.email, employeeId: fields.employeeid,
      department: fields.department, designation: fields.designation,
    }) : question.safeParse(importQuestion(fields));
    if (!checked.success) errors.push({ row: index + 2, fields: checked.error.flatten().fieldErrors });
    else if ("email" in checked.data && emails.has(checked.data.email)) {
      errors.push({ row: index + 2, fields: { email: ["Duplicate email in this file."] } });
    } else {
      if ("email" in checked.data) emails.add(checked.data.email);
      results.push(checked.data);
    }
  }
  if (errors.length || !results.length) throw new ApiError("INVALID_ROWS", 422, errors);
  return results;
}

function importQuestion(row: CellRow) {
  const correct = new Set((row.correct ?? "").split("|").map((value) => value.trim()));
  const options = (row.options ?? "").split("|").map((text) => text.trim()).filter(Boolean)
    .map((text, index) => ({ id: randomUUID(), text, correct: correct.has(String(index + 1)) }));
  return {
    type: row.type, text: row.text, image: row.image || null, explanation: row.explanation ?? "",
    marks: Number(row.marks || 1), negative: Number(row.negative || 0), topic: row.topic ?? "",
    difficulty: row.difficulty || "medium", options, value: row.type === "number" && row.correct ? Number(row.correct) : null,
    tolerance: Number(row.tolerance || 0), partial: row.partial === "true",
  };
}

type ExportValue = string | number | boolean | null;
export async function exportRows(rows: ExportValue[][], format: string) {
  if (format === "xlsx") {
    const { default: writeXlsxFile } = await import("write-excel-file/node");
    const workbook = writeXlsxFile(rows.map((row, index) =>
      index ? row : row.map((value) => ({ value: String(value ?? ""), fontWeight: "bold" }))), { sheet: "Assessment results" });
    return new Response(await workbook.toArrayBuffer(), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="assessment-results.xlsx"', "Cache-Control": "no-store" },
    });
  }
  const csv = rows.map((row) => row.map((cell) => {
    const text = cell == null ? "" : String(cell);
    const safe = typeof cell === "string" && /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n");
  return new Response("\uFEFF" + csv, { headers: { "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="assessment-results.csv"', "Cache-Control": "no-store" } });
}
