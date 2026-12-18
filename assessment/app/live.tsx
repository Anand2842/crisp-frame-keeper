"use client";

import dynamic from "next/dynamic";
import { createClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { dateTime, message, request, requestPages, send } from "../lib/client";
import type { SafeQuestion, Answer } from "../lib/validation";
import type { LiveRow } from "./admin";

const CameraWall = dynamic(() => import("./cameras").then((module) => module.CameraWall), { ssr: false });

type Individual = {
  candidate: string; status: string; connected: boolean; startedAt: string; expiresAt: string; lastActivity: string;
  serverTime: string; currentQuestion: string | null; questions: SafeQuestion[];
  accommodatedAt: string | null; reviewedAt: string | null;
  answers: Record<string, { value: Answer["value"]; updatedAt: string }>;
};
type Activity = { id: string; event_type: string; question_id: string | null; created_at: string };
type RealtimeSession = { token: string; url: string; key: string };
let realtimeClient: ReturnType<typeof createClient> | undefined;
const statuses = ["All candidates", "Not started", "Active", "Disconnected", "Submitted", "Expired"] as const;
const cameraLabels = { waiting: "Awaiting start", live: "Camera verified", lost: "Camera lost", accommodated: "Accommodation approved", ended: "Ended" };
const integrityLabels = { reviewed: "Reviewed", review: "Review", clear: "No events" };
const eventTime = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });
const eventLabels: Record<string, string> = {
  "integrity.hidden": "Assessment tab hidden",
  "integrity.fullscreen_exit": "Fullscreen exited",
  "integrity.copy": "Copy from exam question",
  "integrity.camera_lost": "Camera lost",
  "integrity.camera_restored": "Camera restored",
};

export function formatRemaining(time: number) {
  const seconds = Math.max(0, Math.ceil(time / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function answerText(question: SafeQuestion, value: Answer["value"] | undefined) {
  if (typeof value === "number") return String(value);
  if (Array.isArray(value) && value.length) return question.options.filter((option) => value.includes(option.id)).map((option) => option.text).join(", ");
  return "Unanswered";
}

function status(row: LiveRow) {
  if (row.attemptStatus === "expired" || row.status === "expired") return "Expired";
  if (row.attemptStatus === "submitted") return "Submitted";
  if (row.attemptStatus === "in_progress") return row.connected ? "Active" : "Disconnected";
  return row.status === "revoked" ? "Revoked" : "Not started";
}

export function Live({ testId, cameraEnabled, cameraRequired, showCameras }: {
  testId: string; cameraEnabled: boolean; cameraRequired: boolean; showCameras: boolean;
}) {
  const [rows, setRows] = useState<LiveRow[]>([]);
  const [selected, setSelected] = useState("");
  const [details, setDetails] = useState<Individual>();
  const [activity, setActivity] = useState<Activity[]>([]);
  const [incidents, setIncidents] = useState<Activity[]>([]);
  const [accommodation, setAccommodation] = useState<LiveRow>();
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const accommodationDialog = useRef<HTMLDialogElement>(null);
  const [connection, setConnection] = useState("Connecting");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<typeof statuses[number]>("All candidates");
  const [department, setDepartment] = useState("");
  const [sort, setSort] = useState("name");
  const [now, setNow] = useState(Date.now());
  const [skew, setSkew] = useState(0);
  const [cameras, setCameras] = useState(showCameras);
  const selection = useRef("");
  const generation = useRef(0);

  const detail = useCallback(async (id: string) => {
    const sequence = ++generation.current;
    if (!id) return;
    try {
      const [candidate, events, signals] = await Promise.all([
        request<Individual>("admin/attempts/" + id), request<Activity[]>("admin/attempts/" + id + "/activity"),
        cameraRequired ? requestPages<Activity>("admin/attempts/" + id + "/activity?integrity=true", 200) : [],
      ]);
      if (sequence === generation.current) { setDetails(candidate); setActivity(events); setIncidents(signals); }
    } catch (failure) { if (sequence === generation.current) setError(message(failure)); }
  }, [cameraRequired]);

  useEffect(() => {
    selection.current = selected;
    setDetails(undefined); setActivity([]); setIncidents([]);
    void detail(selected);
  }, [selected, detail]);
  useEffect(() => {
    if (accommodation) accommodationDialog.current?.showModal();
    else accommodationDialog.current?.close();
  }, [accommodation]);

  useEffect(() => {
    let stopped = false;
    let reading = false;
    let dirty = false;
    let subscription = 0;
    let queue: ReturnType<typeof setTimeout> | undefined;
    let tokenRefresh: ReturnType<typeof setInterval> | undefined;
    let cleanup: (() => Promise<unknown>) | undefined;
    async function snapshot() {
      if (reading || stopped) { dirty = !stopped; return; }
      reading = true;
      dirty = false;
      try {
        const current = await requestPages<LiveRow>("admin/tests/" + testId + "/live", 500);
        if (stopped) return;
        setRows(current);
        if (current[0]) setSkew(Date.parse(current[0].serverTime) - Date.now());
        setError("");
        if (selection.current) void detail(selection.current);
      } catch (failure) { if (!stopped) setError(message(failure)); }
      finally {
        reading = false;
        if (dirty && !stopped) queue = setTimeout(snapshot, 200);
      }
    }
    function schedule() {
      clearTimeout(queue);
      queue = setTimeout(snapshot, 150);
    }
    function unsubscribe() {
      subscription++;
      clearInterval(tokenRefresh);
      if (cleanup) void cleanup();
      cleanup = undefined;
    }
    async function subscribe() {
      unsubscribe();
      const current = subscription;
      setConnection("Connecting");
      try {
        await snapshot();
        if (stopped || current !== subscription) return;
        const config = await request<RealtimeSession>("auth/realtime");
        if (stopped || current !== subscription) return;
        const supabase = realtimeClient ??= createClient(config.url, config.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
        await supabase.realtime.setAuth(config.token);
        if (stopped || current !== subscription) return;
        const channel = supabase.channel(`assessment:${testId}:${crypto.randomUUID()}`)
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "assessment_updates", filter: "test_id=eq." + testId }, schedule)
          .on("system", {}, ({ extension, status }) => {
            if (stopped || current !== subscription || extension !== "postgres_changes") return;
            setConnection(status === "ok" ? "Live" : "Reconnecting");
            if (status === "ok") schedule();
          })
          .subscribe((state) => {
            if (!stopped && current === subscription && state !== "SUBSCRIBED") setConnection("Reconnecting");
          });
        cleanup = () => supabase.removeChannel(channel);
        tokenRefresh = setInterval(() => {
          void request<RealtimeSession>("auth/realtime").then((identity) => {
            if (current === subscription) return supabase.realtime.setAuth(identity.token);
          }).catch((failure: unknown) => { if (current === subscription) setError(message(failure)); });
        }, 240_000);
      } catch (failure) {
        if (!stopped && current === subscription) { setConnection("Offline"); setError(message(failure)); }
      }
    }
    function online() { void subscribe(); }
    function offline() { unsubscribe(); clearTimeout(queue); setConnection("Offline"); }
    if (navigator.onLine) void subscribe();
    else offline();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      stopped = true;
      clearInterval(clock); clearTimeout(queue);
      window.removeEventListener("online", online); window.removeEventListener("offline", offline);
      unsubscribe();
    };
  }, [testId, detail]);

  async function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accommodation || saving) return;
    const id = accommodation.id;
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
    setSaving(true); setActionError("");
    try {
      await send(`admin/invitations/${id}/camera-accommodation`, { reason }, "PUT");
      setRows((current) => current.map((row) => row.id === id ? { ...row, camera: "accommodated" } : row));
      setAccommodation(undefined);
      if (selection.current) void detail(selection.current);
    } catch (failure) { setActionError(message(failure)); }
    finally { setSaving(false); }
  }
  async function review() {
    if (!selected || saving) return;
    const id = selected;
    setSaving(true); setActionError("");
    try {
      await send(`admin/attempts/${id}/integrity-review`, undefined, "PUT");
      setRows((current) => current.map((row) => row.attemptId === id ? { ...row, integrity: "reviewed" } : row));
      if (selection.current === id) await detail(id);
    } catch (failure) { setActionError(message(failure)); }
    finally { setSaving(false); }
  }

  const departments = [...new Set(rows.map((row) => row.department).filter(Boolean))];
  const candidates = useMemo(() => rows.filter((row) => (!department || row.department === department)
    && (filter === "All candidates" || status(row) === filter)
    && [row.name, row.employeeId].join(" ").toLowerCase().includes(search.toLowerCase())).sort((a, b) => {
    if (sort === "progress") return b.progress - a.progress;
    if (sort === "activity") return (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "");
    if (sort === "status") return status(a).localeCompare(status(b));
    return a.name.localeCompare(b.name);
  }), [rows, department, filter, search, sort]);

  const metrics: [string, number][] = [
    ["Invited", rows.length], ["Accepted", rows.filter((row) => row.acceptedAt).length],
    ["Not started", rows.filter((row) => status(row) === "Not started").length],
    ["Active", rows.filter((row) => status(row) === "Active").length],
    ["Completed", rows.filter((row) => status(row) === "Submitted").length],
    ["Expired", rows.filter((row) => status(row) === "Expired").length],
    ["Disconnected", rows.filter((row) => status(row) === "Disconnected").length],
  ];

  return <>
    <div className="row between">{cameraEnabled ? <div className="row" aria-label="Monitoring view">
      <button type="button" className={cameras ? "secondary" : undefined} aria-pressed={!cameras} onClick={() => setCameras(false)}>Progress and answers</button>
      <button type="button" className={cameras ? undefined : "secondary"} aria-pressed={cameras} onClick={() => setCameras(true)}>Live cameras</button>
    </div> : <p className="muted">Candidate progress and persisted answers</p>}<span className="pill" role="status">{connection}</span></div>
    <div className="grid monitoring-metrics">{metrics.map(([label, count]) => <div className="card metric" key={label}><span className="small muted">{label}</span><strong>{count}</strong></div>)}</div>
    {error && <p role="alert" className="alert">{error}</p>}
    {actionError && !accommodation && <p role="alert" className="alert">{actionError}</p>}
    {cameras && cameraEnabled ? <CameraWall testId={testId} candidates={rows.flatMap((row) =>
      row.attemptId && row.attemptStatus === "in_progress" && row.expiresAt && Date.parse(row.expiresAt) > now + skew
        ? [{ attemptId: row.attemptId, name: row.name }] : [])} /> : <><section className="card stack">
      <div className="grid">
        <label>Search name or ID<input value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <label>Status<select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
          {statuses.map((option) => <option key={option}>{option}</option>)}</select></label>
        <label>Department<select value={department} onChange={(event) => setDepartment(event.target.value)}>
          <option value="">All departments</option>{departments.map((option) => <option key={option}>{option}</option>)}</select></label>
        <label>Sort by<select value={sort} onChange={(event) => setSort(event.target.value)}>
          <option value="name">Name</option><option value="progress">Progress</option><option value="activity">Last activity</option><option value="status">Status</option></select></label>
      </div>
      <div className="table-wrap"><table><thead><tr><th>Candidate</th><th>Employee ID</th><th>Department</th><th>Status</th>
        {cameraRequired && <><th>Camera</th><th>Integrity</th></>}
        <th>Progress</th><th>Question</th><th>Last activity</th><th>Remaining</th><th>Score</th></tr></thead>
        <tbody>{candidates.map((row) => <tr key={row.id}>
          <td>{row.attemptId ? <button className="text-button" onClick={() => setSelected(row.attemptId!)}>{row.name}</button> : row.name}</td>
          <td>{row.employeeId || "—"}</td><td>{row.department || "—"}</td><td><span className="pill">{status(row)}</span></td>
          {cameraRequired && <>
            <td><div className="stack compact"><span>{row.camera ? cameraLabels[row.camera] : "—"}</span>
              {(row.camera === "waiting" || row.camera === "live" || row.camera === "lost") &&
                <button className="text-button" aria-label={`Approve accommodation for ${row.name}`}
                  onClick={() => { setAccommodation(row); setActionError(""); }}>Approve accommodation</button>}
            </div></td>
            <td>{row.integrity ? integrityLabels[row.integrity] : "—"}</td>
          </>}
          <td>{row.progress} / {row.total}</td><td>{row.currentQuestion ?? "—"}</td><td>{dateTime(row.lastActivity)}</td>
          <td className="numeric">{row.expiresAt && row.attemptStatus === "in_progress" ? formatRemaining(Date.parse(row.expiresAt) - now - skew) : "—"}</td>
          <td>{row.result?.score ?? "—"}</td></tr>)}</tbody></table></div>
      {!candidates.length && <p className="muted">No candidates match these filters.</p>}
    </section>
    <dialog ref={accommodationDialog} className="card" aria-labelledby="camera-accommodation-title"
      onCancel={(event) => { event.preventDefault(); if (!saving) { setAccommodation(undefined); setActionError(""); } }}>
    {accommodation && <form className="stack" onSubmit={approve}>
      <h3 id="camera-accommodation-title">Camera accommodation for {accommodation.name}</h3>
      <p className="muted">Allow this candidate to take the assessment without a camera. Their deadline stays the same.</p>
      <label>Approval reason<input name="reason" required maxLength={200} /></label>
      {actionError && <p role="alert" className="alert">{actionError}</p>}
      <div className="row"><button disabled={saving}>Approve camera accommodation</button>
        <button type="button" className="secondary" disabled={saving} onClick={() => { setAccommodation(undefined); setActionError(""); }}>Cancel</button></div>
    </form>}
    </dialog>
    {selected && <section className="card stack" aria-label="Individual candidate monitoring">
      <div className="row between"><h2>{details?.candidate ?? "Candidate activity"}</h2>
        <button className="secondary" onClick={() => setSelected("")}>Close details</button></div>
      {!details ? <p role="status">Loading saved answers…</p> : <>
        <div className="row"><span className="pill">{details.status === "in_progress" ? details.connected ? "Connected" : "Disconnected" : details.status}</span>
          <span>{details.questions.filter((q) => answerText(q, details.answers[q.id]?.value) !== "Unanswered").length} of {details.questions.length} answered</span>
          <span>Elapsed {formatRemaining(Math.min(Date.parse(details.expiresAt), now + skew) - Date.parse(details.startedAt))}</span>
          <span>Remaining {details.status === "in_progress" ? formatRemaining(Date.parse(details.expiresAt) - now - skew) : "—"}</span></div>
        <div className="table-wrap"><table><thead><tr><th>Question</th><th>Saved answer</th><th>Last change</th></tr></thead>
          <tbody>{details.questions.map((q, index) => <tr key={q.id}><td>{index + 1}. {q.text}{q.id === details.currentQuestion ? " (current)" : ""}</td>
            <td>{answerText(q, details.answers[q.id]?.value)}</td><td>{dateTime(details.answers[q.id]?.updatedAt)}</td></tr>)}</tbody></table></div>
        {cameraRequired && <>
          <h3>Integrity timeline</h3>
          <p className="small muted">Watermark · {selected}</p>
          {details.accommodatedAt && <p>Camera accommodation approved · {dateTime(details.accommodatedAt)}</p>}
          <Timeline events={incidents} questions={details.questions} />
          {details.reviewedAt ? <p className="good">Reviewed · {dateTime(details.reviewedAt)}</p>
            : details.status !== "in_progress" && <div><button disabled={saving} onClick={review}>Mark integrity reviewed</button></div>}
        </>}
        <details open={!cameraRequired}><summary>Activity timeline</summary>
          <Timeline events={cameraRequired ? activity.filter((event) => !event.event_type.startsWith("integrity.")) : activity}
            questions={details.questions} />
        </details>
      </>}
    </section>}</>}
  </>;
}

function Timeline({ events, questions }: { events: Activity[]; questions: SafeQuestion[] }) {
  if (!events.length) return <p className="muted">No events recorded.</p>;
  return <ol className="list">{events.map((event) => <li key={event.id}>{eventTime.format(new Date(event.created_at))} · {eventLabels[event.event_type]
    ?? event.event_type.replaceAll(".", " ").replaceAll("_", " ")}
    {event.question_id ? ` · Question ${questions.findIndex((q) => q.id === event.question_id) + 1}` : ""}</li>)}</ol>;
}
