"use client";

import { useEffect, useState, type FormEvent } from "react";
import { dateTime, message, requestPages, send, zonedInput, zonedTimestamp } from "../lib/client";
import { type TestDetail } from "./test-editor";
import type { LiveRow } from "./admin";

export function Results({ test, refresh }: { test: TestDetail; refresh: () => Promise<void> }) {
  const [rows, setRows] = useState<LiveRow[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = "admin/tests/" + test.id;
  const publication = test.publication;

  useEffect(() => {
    let current = true;
    requestPages<LiveRow>(base + "/results", 500).then((data) => { if (current) setRows(data); })
      .catch((failure: unknown) => { if (current) setError(message(failure)); });
    return () => { current = false; };
  }, [base, publication?.published_at]);

  async function change(operation: () => Promise<unknown>, success: string) {
    setError(""); setNotice(""); setBusy(true);
    try { await operation(); await refresh(); setNotice(success); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  function schedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void change(() => send(base + "/schedule-results", {
      at: zonedTimestamp(String(fields.get("at")), String(fields.get("timezone"))),
      timezone: fields.get("timezone"), simultaneous: fields.has("simultaneous"),
      notify: fields.has("notify"), review: fields.has("review"),
    }), "Result release scheduled.");
  }

  const completed = rows.filter((row) => row.result);
  const scores = completed.map((row) => row.result!.score);
  const number = (value: number) => Number(value.toFixed(2));
  const groups = new Map<string, { count: number; passed: number; scores: number }>();
  for (const row of completed) {
    const department = row.department || "Unassigned";
    const group = groups.get(department) ?? { count: 0, passed: 0, scores: 0 };
    group.count++;
    group.passed += Number(row.result!.passed);
    group.scores += row.result!.percentage;
    groups.set(department, group);
  }
  const accuracy = new Map<string, number>();
  for (const row of completed) for (const item of row.result?.review ?? []) {
    if (item.correct === true) accuracy.set(item.id, (accuracy.get(item.id) ?? 0) + 1);
  }

  return <>
    <div className="grid">
      {[
        ["Candidates", rows.length], ["Completed", completed.length], ["Average score", scores.length ? number(scores.reduce((a, b) => a + b, 0) / scores.length) : "—"],
        ["Highest", scores.length ? Math.max(...scores) : "—"], ["Lowest", scores.length ? Math.min(...scores) : "—"],
        ["Pass percentage", completed.length ? number(100 * completed.filter((row) => row.result?.passed).length / completed.length) + "%" : "—"],
      ].map(([label, value]) => <div className="card metric" key={label}><span className="small muted">{label}</span><strong>{value}</strong></div>)}
    </div>
    <section className="card stack">
      <div className="row between"><h2>Result release</h2>
        <span className="pill">{publication?.published_at ? "Published" : publication?.cancelled_at ? "Cancelled" : publication ? "Scheduled" : "Unscheduled"}</span></div>
      {publication?.published_at ? <p>Published {dateTime(publication.published_at, publication.timezone)} ({publication.timezone})</p>
        : test.status === "published" ? <>
          {publication && !publication.cancelled_at && <p>Scheduled for {dateTime(publication.scheduled_at, publication.timezone)} ({publication.timezone})</p>}
          <form key={publication?.scheduled_at} className="stack" onSubmit={schedule}>
            <div className="grid">
              <label>Release date and time (selected timezone)<input name="at" type="datetime-local" required
                defaultValue={publication ? zonedInput(publication.scheduled_at, publication.timezone) : ""} /></label>
              <label>Release timezone<input name="timezone" required defaultValue={publication?.timezone ?? test.configuration.timezone} /></label>
            </div>
            <div className="row">
              <label className="check"><input name="simultaneous" type="checkbox" defaultChecked={publication?.simultaneous ?? true} /> Release together after closing</label>
              <label className="check"><input name="notify" type="checkbox" defaultChecked={publication?.notify ?? true} /> Email results notification</label>
              <label className="check"><input name="review" type="checkbox" defaultChecked={publication?.review ?? false} /> Enable detailed answer review</label>
            </div>
            <div className="row"><button disabled={busy}>Schedule release</button>
              {publication && !publication.cancelled_at && <>
                <button type="button" className="secondary" disabled={busy} onClick={() => {
                  if (window.confirm("Publish eligible results now? Candidates will be able to view them."))
                    void change(() => send(base + "/publish-results"), "Results published.");
                }}>Publish now</button>
                <button type="button" className="danger" disabled={busy} onClick={() => {
                  if (window.confirm("Cancel this scheduled result release?"))
                    void change(() => send(base + "/schedule-results", undefined, "DELETE"), "Release cancelled.");
                }}>Cancel release</button></>}
            </div>
          </form></> : <p className="muted">Results can be scheduled once the assessment is published.</p>}
      {error && <p role="alert" className="alert">{error}</p>}
      {notice && <p role="status" className="good">{notice}</p>}
    </section>
    <section className="card stack print-results">
      <div className="print-only"><h1>{test.configuration.title}: results</h1>
        <p className="small">All India Agricultural Students Association · {completed.length} of {rows.length} candidates completed · Printed {new Date().toLocaleString("en-IN")}</p></div>
      <div className="row between no-print"><h2>Candidate results</h2><div className="row">
        <button type="button" className="secondary" onClick={() => window.print()}>Save as PDF</button>
        <a className="button secondary" href={"/api/v1/" + base + "/export?format=csv"}>Download CSV</a>
        <a className="button secondary" href={"/api/v1/" + base + "/export?format=xlsx"}>Download Excel</a></div></div>
      <div className="table-wrap"><table><thead><tr><th>Candidate</th><th>Employee ID</th><th>Department</th><th>Score</th><th>Percentage</th><th>Outcome</th><th className="no-print">Integrity flags</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}><td>{row.name}</td><td>{row.employeeId ?? "—"}</td><td>{row.department ?? "—"}</td>
          <td>{row.result ? `${row.result.score} / ${row.result.total}` : "—"}</td><td>{row.result ? row.result.percentage + "%" : "—"}</td>
          <td>{row.result ? row.result.passed ? "Passed" : "Failed" : row.attemptStatus ?? row.status}</td>
          <td className="no-print">{flagSummary(row.flags)}</td></tr>)}</tbody></table></div>
      <p className="small muted no-print">Integrity flags count times the candidate left the exam window, exited fullscreen, tried to copy, lost the camera, and chose the decoy answer shown only in anti-scan text. Several decoy answers suggest a photo of the screen was read by AI.</p>
      {!rows.length && <p className="muted no-print">No candidates are assigned.</p>}
    </section>
    {completed.length > 0 && <div className="grid">
      <section className="card stack"><h2>Department performance</h2>
        <table><thead><tr><th>Department</th><th>Average</th><th>Pass rate</th></tr></thead><tbody>
          {[...groups].map(([department, values]) => <tr key={department}><td>{department}</td><td>{number(values.scores / values.count)}%</td>
            <td>{number(values.passed / values.count * 100)}%</td></tr>)}
        </tbody></table></section>
      <section className="card stack"><h2>Question accuracy</h2>
        <table><thead><tr><th>Question</th><th>Correct</th></tr></thead><tbody>
          {test.questions.map((q, index) => <tr key={q.id}><td>{index + 1}. {q.text}</td>
            <td>{number((accuracy.get(q.id) ?? 0) / completed.length * 100)}%</td></tr>)}
        </tbody></table></section>
    </div>}
  </>;
}

function flagSummary(flags: LiveRow["flags"]) {
  if (!flags) return "—";
  const parts = ([["Left window", flags.away], ["Fullscreen exits", flags.fullscreen], ["Copy attempts", flags.copy],
    ["Camera drops", flags.camera], ["Decoy answers", flags.decoy]] as const).filter(([, count]) => count > 0);
  return parts.length ? parts.map(([label, count]) => `${label} ${count}`).join(" · ") : "None";
}
