"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { message, RequestError, send } from "../lib/client";
import { demoCandidateLink, demoEmails, type DemoRole } from "../lib/demo";
import { Admin } from "./admin";
import { Candidate } from "./candidate";
import { Landing } from "./landing";
import type { Profile } from "../lib/supabase";

export function Header({ children }: { children?: ReactNode }) {
  return <header className="appbar">
    <a className="brand" href="/">
      <img src="/aiasa-emblem.jpg" alt="" width={42} height={42} />
      <span className="brand-name"><strong>AIASA</strong><span>All India Agricultural Students Association</span></span>
    </a>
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
    </> : <Landing>
      <section className="auth-card card stack" aria-labelledby="sign-in-title">
        <p className="eyebrow">Candidates and administrators</p>
        <h2 id="sign-in-title" className="auth-title">{demo ? "Try the demo" : "Sign in"}</h2>
        {profile === undefined ? <p role="status">Checking your session…</p> : <>
          {demo && <div className="stack compact demo-entry">
            <button type="button" onClick={openDemo} disabled={busy}>
              {busy ? "Opening demo…" : demo === "admin" ? "Open admin demo" : "Open candidate demo"}
            </button>
            {demo === "admin" && <a href={demoCandidateLink} target="_blank" rel="noopener" className="button secondary">Open candidate demo</a>}
          </div>}
          {sent ? <>
            <h3>Check your email</h3>
            <p className="good" role="status">If this address has access, you’ll receive a secure sign-in link. Open the newest link to continue.</p>
            <button type="button" className="secondary" onClick={() => setSent(false)}>Use another email</button>
          </> : <form onSubmit={signIn} className="stack">
            {demo && <h3>Sign in with email</h3>}
            <p className="muted">Enter the email address your invitation was sent to. We’ll email you a secure sign-in link.</p>
            <label>Email address<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
            <button disabled={busy}>{busy ? "Requesting link…" : "Send sign-in link"}</button>
          </form>}
          {error && <p className="alert" role="alert">{error}</p>}
          <p className="small muted">Invitations come from assessments@meetpass.live. Check your spam folder if you can’t find yours.</p>
        </>}
      </section>
    </Landing>}
  </>;
}
