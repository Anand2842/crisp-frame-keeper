"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { message, RequestError, send } from "../lib/client";
import { Admin } from "./admin";
import { Candidate } from "./candidate";
import type { Profile } from "../lib/supabase";

export function Header({ children }: { children?: ReactNode }) {
  return <header className="appbar">
    <div className="brand"><span className="brand-mark" aria-hidden="true">A</span> Aptitude</div>
    {children}
  </header>;
}

export function Portal() {
  const [profile, setProfile] = useState<Profile | null | undefined>();
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    send<Profile>("auth/session").then((person) => {
      if (!cancelled) setProfile(person);
    }).catch((failure: unknown) => {
      if (cancelled) return;
      setProfile(null);
      if (!(failure instanceof RequestError) || failure.status !== 401) setError(message(failure));
    });
    return () => { cancelled = true; };
  }, []);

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
      <button type="button" className="secondary" onClick={logout}>Sign out</button></div>}</Header>
    {profile ? <>
      {error && <div className="wrap"><p className="alert" role="alert">{error}</p></div>}
      {profile.role === "admin" ? <Admin /> : <Candidate profile={profile} />}
    </> : <main className="auth-wrap">
      <section className="auth-card card stack" aria-labelledby="sign-in-title">
        <p className="eyebrow">Employee assessments</p>
        <h1 id="sign-in-title">Sign in</h1>
        {profile === undefined ? <p role="status">Checking your session…</p> : <>
          {sent ? <>
            <p className="good" role="status">If this address has access, you’ll receive a secure sign-in link. Check your inbox.</p>
            <button type="button" className="secondary" onClick={() => setSent(false)}>Use another email</button>
          </> : <form onSubmit={signIn} className="stack">
            <p className="muted">Use the work email address on your invitation.</p>
            <label>Work email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
            <button disabled={busy}>{busy ? "Requesting link…" : "Send sign-in link"}</button>
          </form>}
          {error && <p className="alert" role="alert">{error}</p>}
        </>}
      </section>
    </main>}
  </>;
}
