"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { dateTime, message, request, requestPages, send } from "../lib/client";
import type { Profile } from "../lib/supabase";
import { demoTestTitle } from "../lib/demo";
import { ImportForm, QuestionForm, TestEditor, TestForm, type SavedQuestion, type TestDetail, type TestRecord } from "./test-editor";
import { Live } from "./live";
import { Results } from "./results";

export type LiveRow = {
  id: string; name: string; email: string; employeeId: string | null; department: string | null; status: string;
  acceptedAt: string | null; attemptId: string | null; attemptStatus: string | null; connected: boolean | null;
  startedAt: string | null; expiresAt: string | null; lastActivity: string | null; submittedAt: string | null;
  currentQuestion: number | null; progress: number; total: number; title: string; serverTime: string; delivery: string | null;
  camera: "waiting" | "live" | "lost" | "accommodated" | "ended" | null;
  integrity: "reviewed" | "review" | "clear" | null;
  flags?: null | { away: number; fullscreen: number; copy: number; camera: number; decoy: number };
  result: null | {
    total: number; score: number; percentage: number; correct: number; incorrect: number; unanswered: number; passed: boolean;
    review?: Array<{ id: string; correct: boolean | null }>;
  };
};
type Page = typeof pages[number];
const pages = ["Overview", "Tests", "Question bank", "Candidates", "Invitations", "Live monitoring", "Results", "Reports", "Audit logs", "Settings"] as const;

export function Admin({ demo = false }: { demo?: boolean }) {
  const [page, setPage] = useState<Page>(demo ? "Live monitoring" : "Overview");
  const [tests, setTests] = useState<TestRecord[]>([]);
  const [bank, setBank] = useState<SavedQuestion[]>([]);
  const [activeId, setActiveId] = useState("");
  const [detail, setDetail] = useState<TestDetail>();
  const [newTest, setNewTest] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [testRequest, setTestRequest] = useState(0);
  const testId = activeId || (demo && tests.find((test) => test.configuration.title === demoTestTitle)?.id) || tests[0]?.id || "";
  const configuration = tests.find((test) => test.id === testId)?.configuration;
  const cameraRequired = Boolean(configuration?.requireCamera);
  const cameraEnabled = cameraRequired || Boolean(configuration?.cameraMonitoring);
  const reload = useCallback(async () => {
    try {
      const [received, saved] = await Promise.all([
        requestPages<TestRecord>("admin/tests", 200), requestPages<{ id: string; question: Omit<SavedQuestion, "id"> }>("admin/question-bank", 200),
      ]);
      setTests(received);
      setBank(saved.map((entry) => ({ ...entry.question, id: entry.id })));
      setLoaded(true);
      setTestRequest((value) => value + 1);
    } catch (failure) { setError(message(failure)); }
  }, []);

  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    let current = true;
    if (testId && ["Tests", "Results", "Reports"].includes(page)) {
      request<TestDetail>("admin/tests/" + testId).then((data) => { if (current) setDetail(data); })
        .catch((failure: unknown) => { if (current) setError(message(failure)); });
    }
    return () => { current = false; };
  }, [testId, testRequest, page]);
  const selectTest = (id: string) => { setActiveId(id); setNewTest(false); setError(""); };
  const detailCurrent = detail?.id === testId ? detail : undefined;

  return <main className="wrap admin-layout">
    <aside className="admin-nav"><nav aria-label="Administration">
      {pages.map((name) => <button key={name} className="nav-item" aria-current={page === name ? "page" : undefined}
        onClick={() => { setPage(name); setError(""); if (name === "Live monitoring") void reload(); }}>{name}</button>)}
    </nav></aside>
    <div className="stack">
      <header className="section-heading row between"><div className="stack compact"><p className="eyebrow">Administration</p><h1>{page}</h1></div>
        {page === "Tests" && <button onClick={() => setNewTest(true)}>Create test</button>}
      </header>
      {error && <p className="alert" role="alert">{error}</p>}
      {!loaded && !error && <p role="status">Loading assessments…</p>}
      {page === "Overview" && loaded && <Overview tests={tests} onOpen={(id) => { selectTest(id); setPage("Tests"); }} />}
      {["Tests", "Candidates", "Invitations", "Live monitoring", "Results", "Reports"].includes(page) && tests.length > 0 &&
        <label className="test-picker">Assessment<select value={testId} onChange={(event) => selectTest(event.target.value)}>
          {tests.map((test) => <option value={test.id} key={test.id}>{test.configuration.title}</option>)}
        </select></label>}
      {page === "Tests" && newTest && <TestForm onSaved={(id) => { selectTest(id); void reload(); }}
        onCancel={() => setNewTest(false)} />}
      {page === "Tests" && !newTest && detailCurrent && <TestEditor key={detailCurrent.id} test={detailCurrent}
        bank={bank} onReload={reload} onOpen={(id) => { selectTest(id); void reload(); }} />}
      {page === "Tests" && !newTest && loaded && !tests.length && <p className="card muted">Create a test to begin adding questions.</p>}
      {page === "Question bank" && <Bank questions={bank} onReload={reload} />}
      {page === "Candidates" && testId && <Invitations key={testId} testId={testId} readOnly />}
      {page === "Invitations" && testId && <Invitations key={testId} testId={testId} />}
      {page === "Live monitoring" && testId && <Live key={testId} testId={testId} cameraEnabled={cameraEnabled}
        cameraRequired={cameraRequired} showCameras={demo && cameraEnabled} />}
      {(page === "Results" || page === "Reports") && detailCurrent && <Results key={detailCurrent.id} test={detailCurrent} refresh={reload} />}
      {page === "Audit logs" && <Audit />}
      {page === "Settings" && <Settings />}
      {["Candidates", "Invitations", "Live monitoring", "Results", "Reports"].includes(page) && loaded && !testId &&
        <p className="card muted">Create an assessment to use this section.</p>}
    </div>
  </main>;
}

function Overview({ tests, onOpen }: { tests: TestRecord[]; onOpen: (id: string) => void }) {
  type Summary = { tests: number; activeTests: number; candidates: number; pendingInvitations: number; activeAttempts: number };
  const [summary, setSummary] = useState<Summary>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    request<Summary>("admin/overview").then((data) => { if (current) setSummary(data); })
      .catch((failure: unknown) => { if (current) setError(message(failure)); });
    return () => { current = false; };
  }, []);
  const now = Date.now();
  const active = tests.filter((test) => test.status === "published" && Date.parse(test.configuration.startsAt) <= now
    && Date.parse(test.configuration.endsAt) > now);
  const counts = [
    ["Total tests", summary?.tests], ["Active examinations", summary?.activeTests],
    ["Candidates", summary?.candidates], ["Pending invitations", summary?.pendingInvitations],
    ["Active attempts", summary?.activeAttempts],
  ];
  const upcoming = tests.filter((test) => test.publication && !test.publication.published_at && !test.publication.cancelled_at)
    .sort((a, b) => Date.parse(a.publication!.scheduled_at) - Date.parse(b.publication!.scheduled_at));
  const recent = tests.filter((test) => (test.completed_count ?? 0) > 0 && Date.parse(test.configuration.endsAt) <= now)
    .sort((a, b) => Date.parse(b.configuration.endsAt) - Date.parse(a.configuration.endsAt));
  return <>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="grid">{counts.map(([label, value]) => <div key={label} className="card metric">
      <span className="muted small">{label}</span><strong>{value ?? "—"}</strong></div>)}</div>
    <section className="card stack"><h2>Assessments</h2>
      <div className="table-wrap"><table><thead><tr><th>Test</th><th>Status</th><th>Questions</th><th>Completed</th></tr></thead>
        <tbody>{tests.map((test) => <tr key={test.id}><td><button className="text-button" onClick={() => onOpen(test.id)}>{test.configuration.title}</button></td>
          <td>{active.includes(test) ? "Active" : test.status === "published" ? Date.parse(test.configuration.startsAt) > now ? "Scheduled" : "Closed" : test.status}</td>
          <td>{test.question_count}</td><td>{test.completed_count}</td></tr>)}</tbody></table></div>
      {!tests.length && <p className="muted">There are no tests yet.</p>}
    </section>
    <section className="card stack compact"><h2>Upcoming result releases</h2>{!upcoming.length && <p className="muted">No releases scheduled.</p>}
      {upcoming.slice(0, 8).map((test) => <div className="row between" key={test.id}><span>{test.configuration.title}</span>
        <span>{dateTime(test.publication?.scheduled_at, test.publication?.timezone)}</span></div>)}
    </section>
    <section className="card stack compact"><h2>Recently completed tests</h2>{!recent.length && <p className="muted">No completed tests yet.</p>}
      {recent.slice(0, 5).map((test) => <div className="row between" key={test.id}>
        <button className="text-button" onClick={() => onOpen(test.id)}>{test.configuration.title}</button>
        <span>{test.completed_count} attempts · {dateTime(test.configuration.endsAt)}</span>
      </div>)}
    </section>
  </>;
}

function Bank({ questions, onReload }: { questions: SavedQuestion[]; onReload: () => Promise<void> }) {
  const [active, setActive] = useState<SavedQuestion | "new">();
  const [error, setError] = useState("");
  return <>
    {active && <QuestionForm initial={active === "new" ? undefined : active} key={active === "new" ? active : active.id}
      onCancel={() => setActive(undefined)} onSave={async (question) => {
        await send(active === "new" ? "admin/question-bank" : "admin/question-bank/" + active.id, question, active === "new" ? "POST" : "PATCH");
        setActive(undefined); await onReload();
      }} />}
    <section className="card stack">
      <div className="row between"><h2>Reusable questions</h2><button onClick={() => setActive("new")}>Add question</button></div>
      {!questions.length && <p className="muted">Add a question here or save one from a draft test.</p>}
      {error && <p role="alert" className="alert">{error}</p>}
      {questions.map((question) => <div className="row between question-bank-row" key={question.id}>
        <div><strong>{question.text}</strong><p className="small muted">{question.topic || "General"} · {question.difficulty}</p></div>
        <div className="row"><button className="secondary" onClick={() => setActive(question)}>Edit</button>
          <button className="secondary" onClick={() => {
            void send("admin/question-bank", question).then(onReload).catch((failure: unknown) => setError(message(failure)));
          }}>Duplicate</button>
          <button className="danger" onClick={() => {
            if (window.confirm("Delete this question from the bank?"))
              void send("admin/question-bank/" + question.id, undefined, "DELETE").then(onReload)
                .catch((failure: unknown) => setError(message(failure)));
          }}>Delete</button></div>
      </div>)}
    </section>
  </>;
}

function Invitations({ testId, readOnly }: { testId: string; readOnly?: boolean }) {
  const [rows, setRows] = useState<LiveRow[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const reload = useCallback(async () => {
    try { setRows(await requestPages<LiveRow>("admin/invitations?testId=" + testId, 500)); }
    catch (failure) { setError(message(failure)); }
  }, [testId]);
  useEffect(() => { void reload(); }, [reload]);
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    setBusy(true); setError(""); setNotice("");
    try {
      const [result] = await send<{ queued: boolean }[]>("admin/invitations", { testId, candidates: [fields] });
      setNotice(result?.queued ? "Invitation queued." : "An invitation for this email already exists.");
      if (result?.queued) form.reset();
      await reload();
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  async function change(id: string, action: "resend" | "remind" | "revoke") {
    setError(""); setNotice(""); setBusy(true);
    try {
      await send("admin/invitations/" + id + (action === "revoke" ? "" : "/" + action), undefined, action === "revoke" ? "DELETE" : "POST");
      setNotice(action === "revoke" ? "Invitation revoked." : "Email queued.");
      await reload();
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  // Skip people who started or finished, and those whose first invitation is still waiting to go out.
  const emailable = rows.filter((row) => !["started", "completed", "expired", "revoked"].includes(row.status)
    && !(row.status === "pending" && !row.delivery));
  async function emailAll() {
    setError(""); setNotice(""); setBusy(true);
    let queued = 0;
    const failed: string[] = [];
    for (const row of emailable) {
      try { await send("admin/invitations/" + row.id + "/resend"); queued++; }
      catch { failed.push(row.email); }
      setNotice(`Queuing emails: ${queued + failed.length} of ${emailable.length}. Keep this page open.`);
    }
    setNotice(`${queued} emails queued. They go out over the next few minutes.`);
    await reload();
    if (failed.length) setError(`Could not queue ${failed.length}: ${failed.join(", ")}`);
    setBusy(false);
  }
  const filtered = rows.filter((row) => [row.name, row.email, row.employeeId, row.department].join(" ").toLowerCase().includes(search.toLowerCase()));
  return <>
    {!readOnly && <>
      <form className="card stack" onSubmit={invite}>
        <h2>Invite a candidate</h2>
        <div className="grid">
          <label>Full name<input name="name" required maxLength={150} /></label>
          <label>Work email<input name="email" type="email" required maxLength={254} /></label>
          <label>Employee ID<input name="employeeId" maxLength={100} /></label>
          <label>Department<input name="department" maxLength={100} /></label>
          <label>Designation<input name="designation" maxLength={100} /></label>
        </div>
        <div><button disabled={busy}>Queue invitation</button></div>
      </form>
      <section className="card stack"><h2>Bulk invitations</h2>
        <ImportForm path="admin/invitations/import" accept=".csv" testId={testId} onSaved={() => void reload()}
          description="CSV columns: name, email, employeeId, department, designation. Name and email are required." />
      </section>
    </>}
    {notice && <p className="good" role="status">{notice}</p>}
    {error && <p className="alert" role="alert">{error}</p>}
    <section className="card stack">
      <div className="row between"><h2>{readOnly ? "Assigned candidates" : "Invitation history"}</h2>
        {!readOnly && <button disabled={busy || !emailable.length} onClick={() => {
          if (window.confirm(`Email the sign-in link to ${emailable.length} candidates now?`)) void emailAll();
        }}>Email link to all ({emailable.length})</button>}
        <label>Search<input value={search} onChange={(event) => setSearch(event.target.value)} /></label></div>
      <div className="table-wrap"><table><thead><tr><th>Candidate</th><th>Employee ID</th><th>Department</th><th>Status</th>
        {!readOnly && <><th>Delivery</th><th>Actions</th></>}</tr></thead>
        <tbody>{filtered.map((row) => <tr key={row.id}><td>{row.name}<p className="muted small">{row.email}</p></td>
          <td>{row.employeeId || "—"}</td><td>{row.department || "—"}</td><td><span className="pill">{row.status}</span></td>
          {!readOnly && <><td>{row.delivery || "—"}</td><td>{!["started", "completed", "expired", "revoked"].includes(row.status) &&
            <div className="row"><button className="secondary" disabled={busy} onClick={() => change(row.id, "resend")}>Resend</button>
              <button className="secondary" disabled={busy} onClick={() => change(row.id, "remind")}>Remind</button>
              <button className="danger" disabled={busy} onClick={() => {
                if (window.confirm(`Revoke the invitation for ${row.name}?`)) void change(row.id, "revoke");
              }}>Revoke</button></div>}</td></>}</tr>)}</tbody>
      </table></div>
      {!filtered.length && <p className="muted">No matching invitations.</p>}
    </section>
  </>;
}

function Audit() {
  const [rows, setRows] = useState<Array<{ id: string; actor_id: string | null; action: string; created_at: string; entity_id: string | null }>>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    request<typeof rows>("admin/audit").then(setRows).catch((failure: unknown) => setError(message(failure)));
  }, []);
  return <section className="card stack"><h2>Recent administrative activity</h2>{error && <p role="alert" className="alert">{error}</p>}
    <div className="table-wrap"><table><thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Record</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.id}><td>{dateTime(row.created_at)}</td><td>{row.action}</td>
        <td>{row.actor_id || "Scheduled job"}</td><td>{row.entity_id || "—"}</td></tr>)}</tbody></table></div>
  </section>;
}

function Settings() {
  const [admins, setAdmins] = useState<Array<Profile & { enabled: boolean }>>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const reload = useCallback(() => request<typeof admins>("admin/administrators").then(setAdmins)
    .catch((failure: unknown) => setError(message(failure))), []);
  useEffect(() => { void reload(); }, [reload]);
  async function update(id: string, enabled: boolean, name?: string) {
    setError(""); setNotice("");
    try {
      await send("admin/administrators/" + id, { enabled, name }, "PUT");
      setNotice("Administrator access updated."); await reload();
    } catch (failure) { setError(message(failure)); }
  }
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void update(String(data.get("id")), true, String(data.get("name")));
  }
  return <section className="card stack"><h2>Administrator accounts</h2>
    {error && <p className="alert" role="alert">{error}</p>}
    {notice && <p className="good" role="status">{notice}</p>}
    <form className="stack" onSubmit={add}>
      <p className="muted">Use the ID of an email-verified Supabase Auth user to grant administrator access.</p>
      <div className="grid"><label>Auth user ID<input name="id" required /></label><label>Display name<input name="name" required maxLength={150} /></label></div>
      <div><button>Grant administrator access</button></div>
    </form>
    {admins.map((admin) => <div className="row between" key={admin.id}><div>{admin.full_name}<p className="small muted">{admin.email}</p></div>
      <button className="secondary" onClick={() => {
        if (window.confirm(`${admin.enabled ? "Disable" : "Enable"} administrator access for ${admin.full_name}?`)) void update(admin.id, !admin.enabled);
      }}>{admin.enabled ? "Disable access" : "Enable access"}</button></div>)}
  </section>;
}
