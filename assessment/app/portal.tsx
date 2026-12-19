"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { message, RequestError, send } from "../lib/client";
import { demoCandidateLink, demoEmails, type DemoRole } from "../lib/demo";
import { Admin } from "./admin";
import { Candidate } from "./candidate";
import type { Profile } from "../lib/supabase";

export function Header({ children }: { children?: ReactNode }) {
  return <header className="appbar">
    <div className="brand"><span className="brand-mark" aria-hidden="true">A</span> Aptitude</div>
    {children}
  </header>;
}

export function Portal({ demo }: { demo: DemoRole | null }) {
  const [profile, setProfile] = useState<Profile | null | undefined>();
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function restore() {
      const enterCandidate = demo === "candidate" && window.location.hash === "#candidate-demo";
      try {
        let person = await send<Profile>("auth/session").catch((failure: unknown) => {
          if (failure instanceof RequestError && failure.status === 401) return null;
          throw failure;
        });
        if (enterCandidate && !person && !cancelled) person = await send<Profile>("auth/demo", {});
        if (!cancelled) setProfile(person);
      } catch (failure) {
        if (!cancelled) { setProfile(null); setError(message(failure)); }
      } finally {
        if (enterCandidate && !cancelled) window.history.replaceState(null, "", window.location.pathname);
      }
    }
    void restore();
    return () => { cancelled = true; };
  }, [demo]);

  async function openDemo() {
    setBusy(true); setError("");
    try { setProfile(await send<Profile>("auth/demo", {})); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try { await send("auth/request-link", { email: data.get("email") }); setSent(true); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  async function logout() {
    setError("");
    try { await send("auth/logout"); setProfile(null); setSent(false); }
    catch (failure) { setError(message(failure)); }
  }

  return <>
    <Header>{profile && <div className="row"><span>{profile.full_name}</span>
      {demo === "admin" && profile.role === "candidate" &&
        <button className="secondary" onClick={openDemo} disabled={busy}>Open admin demo</button>}
      {demo === "admin" &&
        <a className="button secondary" href={demoCandidateLink} target="_blank" rel="noopener">Open candidate demo</a>}
      <button type="button" className="secondary" onClick={logout}>Sign out</button></div>}</Header>
    {profile ? <>
      {error && <div className="wrap"><p className="alert" role="alert">{error}</p></div>}
      {profile.role === "admin" ? <Admin demo={demo === "admin" && profile.email === demoEmails.admin} /> : <Candidate profile={profile} />}
    </> : <main className="auth-wrap">
      <section className="auth-card card stack" aria-labelledby="sign-in-title">
        <p className="eyebrow">Employee assessments</p>
        <h1 id="sign-in-title">{demo ? "Try Aptitude" : "Sign in"}</h1>
        {profile === undefined ? <p role="status">Checking your session…</p> : <>
          {demo && <div className="stack compact demo-entry">
            <button type="button" onClick={openDemo} disabled={busy}>
              {busy ? "Opening demo…" : demo === "admin" ? "Open admin demo" : "Open candidate demo"}
            </button>
            {demo === "admin" && <a href={demoCandidateLink} target="_blank" rel="noopener" className="button secondary">Open candidate demo</a>}
          </div>}
          {sent ? <>
            <h2>Check your work email</h2>
            <p className="good" role="status">If this address has access, you’ll receive a secure sign-in link. Open the newest link to continue.</p>
            <button type="button" className="secondary" onClick={() => setSent(false)}>Use another email</button>
          </> : <form onSubmit={signIn} className="stack">
            {demo && <h2>Sign in with email</h2>}
            <p className="muted">Use the work email address on your invitation.</p>
            <label>Work email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
            <button disabled={busy}>{busy ? "Requesting link…" : "Send sign-in link"}</button>
          </form>}
          {error && <p className="alert" role="alert">{error}</p>}
          <p className="small"><a href="/guide">Candidate guide for the AIASA Core Member Assessment</a></p>
        </>}
      </section>
    </main>}
  </>;
}
