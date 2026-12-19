"use client";

import { useState, type FormEvent } from "react";
import { dateTime, message, request, send, zonedInput, zonedTimestamp } from "../lib/client";
import type { Question, TestConfiguration } from "../lib/validation";

export type SavedQuestion = Question & { id: string };
export type TestRecord = {
  id: string; configuration: TestConfiguration & { totalMarks?: number }; status: "draft" | "published" | "archived";
  revision: number; question_count?: number; invited_count?: number; active_count?: number; completed_count?: number;
  publication?: { scheduled_at: string; published_at: string | null; cancelled_at: string | null; timezone: string; notify: boolean; review: boolean; simultaneous: boolean } | null;
};
export type TestDetail = TestRecord & { questions: SavedQuestion[] };

export function localDate(value: string) {
  const date = new Date(value);
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function defaultTest(): TestConfiguration {
  const start = new Date();
  start.setSeconds(0, 0);
  const end = new Date(start.valueOf() + 86_400_000);
  return { title: "", description: "", questionCount: 40, durationSeconds: 1800, passingMarks: 20,
    negativeMarking: false, mode: "one", randomization: "fixed", startsAt: start.toISOString(), endsAt: end.toISOString(),
    resultAt: new Date(end.valueOf() + 86_400_000).toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    simultaneous: true, notify: true, review: false, cameraMonitoring: false, requireCamera: false, questionSeconds: 0, scanShield: false };
}

export function TestForm({ test, onSaved, onCancel }: { test?: TestRecord; onSaved: (id: string) => void; onCancel: () => void }) {
  const [config] = useState(() => test?.configuration ?? defaultTest());
  const [requireCamera, setRequireCamera] = useState(Boolean(config.requireCamera));
  const [cameraMonitoring, setCameraMonitoring] = useState(Boolean(config.cameraMonitoring));
  const [mode, setMode] = useState(config.mode);
  const [randomization, setRandomization] = useState(config.randomization);
  const [questionSeconds, setQuestionSeconds] = useState(config.questionSeconds ?? 0);
  const timed = questionSeconds > 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "");
    const checked = (name: string) => data.has(name);
    setBusy(true);
    setError("");
    try {
      const configuration = {
        title: field("title"), description: field("description"), questionCount: Number(field("questionCount")),
        durationSeconds: Number(field("duration")) * 60, passingMarks: Number(field("passingMarks")),
        mode, randomization, negativeMarking: checked("negativeMarking"),
        startsAt: new Date(field("startsAt")).toISOString(), endsAt: new Date(field("endsAt")).toISOString(),
        resultAt: field("resultAt") ? zonedTimestamp(field("resultAt"), field("timezone")) : null, timezone: field("timezone"),
        simultaneous: checked("simultaneous"), notify: checked("notify"), review: checked("review"), cameraMonitoring, requireCamera,
        questionSeconds, scanShield: checked("scanShield"),
      };
      const result = test
        ? await send<{ id: string }>("admin/tests/" + test.id, { configuration, revision: test.revision }, "PATCH")
        : await send<{ id: string }>("admin/tests", configuration);
      onSaved(result.id);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <form className="card stack" onSubmit={save}>
    <h2>{test ? "Edit test settings" : "New test"}</h2>
    <label>Test name<input name="title" defaultValue={config.title} required maxLength={150} /></label>
    <label>Instructions and description<textarea name="description" defaultValue={config.description} maxLength={4000} /></label>
    <div className="grid">
      <label>Question count<input type="number" name="questionCount" defaultValue={config.questionCount} required min={1} max={200} /></label>
      <label>Duration (minutes)<input type="number" name="duration" defaultValue={config.durationSeconds / 60} required min={1} max={480} /></label>
      <label>Passing marks<input type="number" name="passingMarks" defaultValue={config.passingMarks} required min={0} step="any" /></label>
      <label>Seconds per question (0 = off)<input type="number" name="questionSeconds" value={questionSeconds} min={0} max={600}
        onChange={(event) => setQuestionSeconds(Math.max(0, Math.trunc(Number(event.target.value) || 0)))} /></label>
      <label>Question display<select name="mode" value={requireCamera || timed ? "one" : mode} disabled={requireCamera || timed}
        onChange={(event) => setMode(event.target.value as typeof mode)}><option value="one">One by one</option><option value="all">All at once</option></select></label>
      <label>Question order<select name="randomization" value={requireCamera ? "questions_options" : randomization} disabled={requireCamera}
        onChange={(event) => setRandomization(event.target.value as typeof randomization)}>
        <option value="fixed">Fixed order</option><option value="questions">Random questions</option><option value="questions_options">Random questions and choices</option>
      </select></label>
      <label className="check"><input type="checkbox" name="negativeMarking" defaultChecked={config.negativeMarking} /> Enable negative marking</label>
      <label>Opens (your device time)<input type="datetime-local" name="startsAt" defaultValue={localDate(config.startsAt)} required /></label>
      <label>Closes (your device time)<input type="datetime-local" name="endsAt" defaultValue={localDate(config.endsAt)} required /></label>
      <label>Result release (selected timezone)<input type="datetime-local" name="resultAt" defaultValue={config.resultAt ? zonedInput(config.resultAt, config.timezone) : ""} /></label>
      <label>Result release timezone<input name="timezone" defaultValue={config.timezone} required placeholder="Asia/Kolkata" /></label>
    </div>
    <div className="row">
      <label className="check"><input type="checkbox" name="requireCamera" checked={requireCamera}
        onChange={(event) => setRequireCamera(event.target.checked)} /> Require live camera</label>
      <label className="check"><input type="checkbox" name="cameraMonitoring" checked={requireCamera || cameraMonitoring} disabled={requireCamera}
        onChange={(event) => setCameraMonitoring(event.target.checked)} /> Allow live camera viewing</label>
      <label className="check"><input type="checkbox" name="simultaneous" defaultChecked={config.simultaneous} /> Release together after closing</label>
      <label className="check"><input type="checkbox" name="notify" defaultChecked={config.notify} /> Email results notification</label>
      <label className="check"><input type="checkbox" name="review" defaultChecked={config.review} /> Allow detailed answer review</label>
      <label className="check"><input type="checkbox" name="scanShield" defaultChecked={config.scanShield} /> Anti-scan protection</label>
    </div>
    {requireCamera && <p className="small muted">Required camera uses one question at a time and shuffles questions and choices. Approve individual camera accommodations in Live monitoring.</p>}
    {timed && <p className="small muted">Timed questions show one question at a time. When a question’s time ends the next one appears, and candidates cannot go back.</p>}
    <p className="small muted">Anti-scan protection adds faint decoy text, including a wrong “answer key”, behind each question. It is meant to mislead AI reading a photo of the screen. Answers that match the decoy are counted in Results.</p>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="row"><button disabled={busy}>{busy ? "Saving…" : "Save settings"}</button><button type="button" className="secondary" onClick={onCancel}>Cancel</button></div>
  </form>;
}

const choice = () => ({ id: crypto.randomUUID(), text: "", correct: false });

export function QuestionForm({ initial, onSave, onCancel }: {
  initial?: Question; onSave: (question: Question) => Promise<void>; onCancel: () => void;
}) {
  const [type, setType] = useState<Question["type"]>(initial?.type ?? "single");
  const [image, setImage] = useState(initial?.image ?? "");
  const [uploading, setUploading] = useState(false);
  const [options, setOptions] = useState(() => initial?.options.length ? initial.options : Array.from({ length: 4 }, choice));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "");
    setBusy(true);
    setError("");
    try {
      await onSave({ text: field("text"), type, marks: Number(field("marks")), negative: Number(field("negative")),
        image: image || null, explanation: field("explanation"), difficulty: field("difficulty") as Question["difficulty"],
        topic: field("topic"), options: type === "number" ? [] : options,
        value: type === "number" && field("value") !== "" ? Number(field("value")) : null,
        tolerance: Number(field("tolerance")), partial: type === "multiple" && data.has("partial") });
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <form className="card stack" onSubmit={save}>
    <h2>{initial ? "Edit question" : "New question"}</h2>
    <label>Question<textarea name="text" defaultValue={initial?.text} required maxLength={6000} /></label>
    <div className="grid">
      <label>Answer type<select value={type} onChange={(event) => {
        const next = event.target.value as Question["type"];
        if (next === "single") {
          const correct = options.find((option) => option.correct)?.id;
          setOptions(options.map((option) => ({ ...option, correct: option.id === correct })));
        }
        setType(next);
      }}><option value="single">Single choice</option><option value="multiple">Multiple select</option><option value="number">Numerical</option></select></label>
      <label>Difficulty<select name="difficulty" defaultValue={initial?.difficulty ?? "medium"}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label>
      <label>Topic<input name="topic" defaultValue={initial?.topic} maxLength={100} /></label>
      <label>Marks<input name="marks" type="number" defaultValue={initial?.marks ?? 1} min=".01" max={1000} step="any" required /></label>
      <label>Negative marks<input name="negative" type="number" defaultValue={initial?.negative ?? 0} min={0} max={1000} step="any" required /></label>
      <label>Image URL<input value={image} onChange={(event) => setImage(event.target.value)} placeholder="https://" /></label>
      <label>Upload question image<input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading}
        onChange={async (event) => {
          const input = event.currentTarget.files?.[0];
          if (!input) return;
          const data = new FormData();
          data.append("file", input);
          setUploading(true); setError("");
          try { setImage((await request<{ url: string }>("admin/media", { method: "POST", body: data })).url); }
          catch (failure) { setError(message(failure)); }
          finally { setUploading(false); }
        }} /></label>
    </div>
    {type === "number" ? <div className="grid">
      <label>Correct value<input name="value" type="number" defaultValue={initial?.value ?? ""} step="any" required /></label>
      <label>Accepted tolerance<input name="tolerance" type="number" defaultValue={initial?.tolerance ?? 0} min={0} step="any" required /></label>
    </div> : <fieldset className="stack compact"><legend>Choices</legend>
      {options.map((option, index) => <div className="choice-edit" key={option.id}>
        <label>Choice {index + 1}<input value={option.text} onChange={(event) => setOptions(options.map((item) =>
          item.id === option.id ? { ...item, text: event.target.value } : item))} required maxLength={1000} /></label>
        <label className="check"><input type={type === "single" ? "radio" : "checkbox"} name={type === "single" ? "correct" : undefined}
          checked={option.correct} onChange={(event) => setOptions(options.map((item) => ({
            ...item, correct: item.id === option.id ? event.target.checked : type === "single" ? false : item.correct,
          })))} /> Correct</label>
        <button type="button" className="secondary" aria-label={`Remove choice ${index + 1}`} disabled={options.length <= 2}
          onClick={() => setOptions(options.filter((item) => item.id !== option.id))}>Remove</button>
      </div>)}
      <div className="row"><button type="button" className="secondary" disabled={options.length >= 12}
        onClick={() => setOptions([...options, choice()])}>Add choice</button>
      {type === "multiple" && <label className="check"><input name="partial" type="checkbox" defaultChecked={initial?.partial} /> Allow partial marks for correct subsets</label>}</div>
    </fieldset>}
    <label>Answer explanation<textarea name="explanation" defaultValue={initial?.explanation} maxLength={6000} /></label>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="row"><button disabled={busy || uploading}>{uploading ? "Uploading…" : busy ? "Saving…" : "Save question"}</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button></div>
  </form>;
}

export function ImportForm({ path, accept, description, testId, onSaved }: {
  path: string; accept: string; description: string; testId?: string; onSaved: () => void;
}) {
  const [upload, setUpload] = useState<File>();
  const [preview, setPreview] = useState<unknown[]>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  async function run(validate: boolean) {
    if (!upload) return;
    const data = new FormData();
    data.append("file", upload);
    if (testId) data.append("testId", testId);
    if (validate) data.append("preview", "true");
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await request<unknown[]>(path, { method: "POST", body: data });
      if (validate) setPreview(result);
      else {
        const queued = Array.isArray(result) ? result.filter((row) => (row as { queued?: boolean }).queued).length : null;
        setNotice(queued === null ? "Questions imported." : `${queued} invitations queued. ${result.length - queued} already existed.`);
        setPreview(undefined);
        setUpload(undefined);
        onSaved();
      }
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <div className="stack compact">
    <p className="small muted">{description}</p>
    <label>Import file<input type="file" accept={accept} onChange={(event) => {
      setUpload(event.target.files?.[0]); setPreview(undefined); setNotice(""); setError("");
    }} /></label>
    {preview && <div className="stack compact"><p>{preview.length} rows passed validation.</p>
      <details><summary>Preview imported rows</summary>
        <ol>{preview.slice(0, 30).map((row, index) => {
          const item = row as { text?: string; name?: string; email?: string };
          return <li key={index}>{item.text ?? [item.name, item.email].filter(Boolean).join(" · ")}</li>;
        })}</ol>
      </details>
    </div>}
    <div className="row"><button type="button" className="secondary" disabled={!upload || busy} onClick={() => run(true)}>Validate file</button>
      <button type="button" disabled={!preview || busy} onClick={() => run(false)}>Import validated rows</button></div>
    {notice && <p className="good" role="status">{notice}</p>}
    {error && <p className="alert" role="alert">{error}</p>}
  </div>;
}

export function TestEditor({ test, bank, onReload, onOpen }: {
  test: TestDetail; bank: SavedQuestion[]; onReload: () => Promise<void>; onOpen: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState<SavedQuestion | "new">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = "admin/tests/" + test.id;
  const editable = test.status === "draft";
  const [bankId, setBankId] = useState("");

  async function run(operation: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await operation(); await onReload(); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  async function saveQuestion(next: Question) {
    if (question && question !== "new") {
      await send("admin/questions/" + question.id, { testId: test.id, question: next,
        position: test.questions.findIndex((item) => item.id === question.id) }, "PATCH");
    } else await send(base + "/questions", next);
    setQuestion(undefined);
    await onReload();
  }

  return <>
    <section className="card stack">
      <div className="row between"><div className="stack compact"><h2>{test.configuration.title}</h2>
        <span className="pill">{test.status}</span></div>
        <div className="row">{editable && <>
          <button className="secondary" onClick={() => setEditing(!editing)}>Edit settings</button>
          <button disabled={busy} onClick={() => run(() => send(base + "/publish"))}>Publish test</button>
          <button className="danger" disabled={busy} onClick={() => {
            if (window.confirm("Delete this draft and its questions?")) void run(() => send(base, undefined, "DELETE")).then(() => onOpen(""));
          }}>Delete draft</button>
        </>}
          <button className="secondary" disabled={busy} onClick={() => run(async () => {
            const copy = await send<{ id: string }>(base + "/duplicate"); onOpen(copy.id);
          })}>Duplicate test</button>
          {test.status === "published" && Date.now() >= Date.parse(test.configuration.endsAt) &&
            <button className="secondary" disabled={busy} onClick={() => run(() => send(base + "/archive"))}>Archive test</button>}
        </div></div>
      <p className="muted">{test.questions.length} / {test.configuration.questionCount} questions · {test.configuration.durationSeconds / 60} minutes · {test.questions.reduce((sum, item) => sum + item.marks, 0)} marks</p>
      <p className="small muted">{dateTime(test.configuration.startsAt)} to {dateTime(test.configuration.endsAt)}</p>
      {error && <p className="alert" role="alert">{error}</p>}
    </section>
    {editing && <TestForm test={test} onSaved={() => { setEditing(false); void onReload(); }} onCancel={() => setEditing(false)} />}
    {question && <QuestionForm key={typeof question === "string" ? question : question.id} initial={question === "new" ? undefined : question}
      onSave={saveQuestion} onCancel={() => setQuestion(undefined)} />}
    <section className="card stack">
      <div className="row between"><h2>Questions</h2>{editable && <button onClick={() => setQuestion("new")}>Add question</button>}</div>
      {editable && <>
        {bank.length > 0 && <div className="row">
          <label>Question bank<select value={bankId} onChange={(event) => setBankId(event.target.value)}>
            <option value="">Select a question</option>{bank.map((item) => <option key={item.id} value={item.id}>{item.text.slice(0, 90)}</option>)}</select></label>
          <button className="secondary" disabled={!bankId || busy} onClick={() => run(async () => {
            const found = bank.find((item) => item.id === bankId);
            if (found) await send(base + "/questions", found);
          })}>Add from bank</button>
        </div>}
        <details><summary>Import questions</summary>
          <ImportForm path={base + "/import"} accept=".csv,.xlsx" onSaved={() => void onReload()}
            description="Columns: text, type, options, correct, marks, negative, topic, difficulty, explanation, image, tolerance, partial. Separate choices and correct choice numbers with |. Use the expected value in correct for numerical questions." />
        </details>
      </>}
      {test.questions.length === 0 && <p className="muted">No questions have been added.</p>}
      <ol className="list">
        {test.questions.map((item, index) => <li key={item.id}>
          <details><summary>{item.text}</summary>
            <p className="muted small">{item.type} · {item.difficulty} · {item.marks} marks</p>
            {item.type === "number" ? <p>Expected value {item.value} · Tolerance {item.tolerance}</p>
              : <ul>{item.options.map((option) => <li key={option.id}>{option.text}{option.correct ? " ✓" : ""}</li>)}</ul>}
            {item.image && <img className="question-image" src={item.image} alt="Question illustration" />}
            {item.explanation && <p>{item.explanation}</p>}
            {editable && <div className="row">
              <button className="secondary" onClick={() => setQuestion(item)}>Edit</button>
              <button className="secondary" disabled={busy} onClick={() => run(() => send(base + "/questions", item))}>Duplicate</button>
              <button className="secondary" disabled={busy} onClick={() => run(() => send("admin/question-bank", item))}>Save to bank</button>
              <button className="secondary" disabled={busy || !index} onClick={() => run(() =>
                send(base + "/questions/reorder", { ids: test.questions.map((q) => q.id).map((id, n, all) =>
                  n === index - 1 ? item.id : n === index ? all[index - 1] : id) }))}>Move up</button>
              <button className="danger" disabled={busy} onClick={() => {
                if (window.confirm("Delete this draft question?")) void run(() =>
                  send("admin/questions/" + item.id + "?testId=" + test.id, undefined, "DELETE"));
              }}>Delete</button>
            </div>}
          </details>
        </li>)}
      </ol>
    </section>
  </>;
}
