"use client";

import { useState, type FormEvent } from "react";
import { Header } from "../portal";
import { message, RequestError, send } from "../../lib/client";

// Administrator sign-in with email and password. Candidates use the link in their invitation email instead.
export default function AdminLogin() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError(""); setBusy(true);
    try {
      await send("auth/password", { email: String(data.get("email") ?? ""), password: String(data.get("password") ?? "") });
      window.location.replace("/");
    } catch (failure) {
      setError(failure instanceof RequestError && failure.code === "AUTH_INVALID" ? "Incorrect email or password." : message(failure));
    } finally { setBusy(false); }
  }

  return <>
    <Header />
    <main className="auth-wrap">
      <section className="auth-card card stack" aria-labelledby="admin-sign-in">
        <p className="eyebrow">Administrators only</p>
        <h1 id="admin-sign-in" className="auth-title">Admin sign-in</h1>
        <form className="stack" onSubmit={signIn}>
          <label>Email address<input name="email" type="email" autoComplete="username" required maxLength={254} /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={200} /></label>
          <button disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
        {error && <p className="alert" role="alert">{error}</p>}
        <p className="small muted">Candidates do not sign in here. Use the link in your invitation email.</p>
      </section>
    </main>
  </>;
}
