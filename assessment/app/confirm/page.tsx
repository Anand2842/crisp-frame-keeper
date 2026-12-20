"use client";

import { useEffect, useState } from "react";
import { Header } from "../portal";
import { message, send } from "../../lib/client";

export default function ConfirmLink() {
  const [token, setToken] = useState<{ key: string } | { token: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const key = hash.get("key"), single = hash.get("token");
    setToken((previous) => previous ?? (key ? { key } : single ? { token: single } : null));
    setReady(true);
  }, []);

  async function confirm() {
    setError("");
    setBusy(true);
    try {
      await send("auth/callback", token);
      window.location.replace("/");
    } catch (failure) {
      setError(message(failure));
    } finally { setBusy(false); }
  }

  return <>
    <Header />
    <main className="auth-wrap">
      <section className="auth-card card stack">
        <h1>Confirm sign-in</h1>
        {!ready ? <p role="status">Reading your link…</p> : token
          ? <button onClick={confirm} disabled={busy}>{busy ? "Signing in…" : "Continue to AIASA Assessments"}</button>
          : <p>This sign-in link is incomplete.</p>}
        {error && <p role="alert" className="alert">{error}</p>}
        <p className="small muted">You can use this link again if you are signed out. Opening it in another browser continues your exam there and signs the old browser out.</p>
      </section>
    </main>
  </>;
}
