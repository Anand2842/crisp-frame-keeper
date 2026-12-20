"use client";

import { useEffect, useState } from "react";
import { Header } from "../portal";
import { message, send } from "../../lib/client";

export default function ConfirmLink() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken((previous) => previous ?? new URLSearchParams(window.location.hash.slice(1)).get("token"));
    setReady(true);
  }, []);

  async function confirm() {
    setError("");
    setBusy(true);
    try {
      await send("auth/callback", { token });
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
        <p className="small muted">Link expired? Ask the AIASA coordinator to resend your invitation.</p>
      </section>
    </main>
  </>;
}
