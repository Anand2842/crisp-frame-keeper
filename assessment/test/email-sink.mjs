import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const messages = new Map();
const escape = (text) => text.replace(/[&<>"']/g, (item) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[item]);
const sink = createServer(async (request, response) => {
  if (request.url === "/health") { response.end("ok"); return; }
  if (request.method === "POST" && request.url === "/emails") {
    if (request.headers.authorization !== "Bearer local-test-only") { response.writeHead(403).end(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const key = request.headers["idempotency-key"];
    const email = JSON.parse(Buffer.concat(chunks).toString());
    if (!messages.has(key)) messages.set(key, { ...email, id: randomUUID() });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: messages.get(key).id }));
    return;
  }
  if (request.method === "GET" && request.url.startsWith("/inbox")) {
    const recipient = new URL(request.url, "http://127.0.0.1").searchParams.get("to");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify([...messages.values()].filter((email) => email.to.includes(recipient))));
    return;
  }
  if (request.method === "GET" && request.url.startsWith("/preview?")) {
    const recipient = new URL(request.url, "http://127.0.0.1").searchParams.get("to");
    const items = [...messages.values()].filter((email) => email.to.includes(recipient)).reverse();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.end(`<!doctype html><meta charset="utf-8"><title>Local assessment inbox</title>
      <h1>Local assessment inbox</h1><p>${escape(recipient ?? "")}</p>` +
      (items.length ? items.map((email) => {
        const link = email.text.match(/http:\/\/localhost:3000(?:\/confirm#token=[\w-]+)?/)?.[0];
        return `<article><h2>${escape(email.subject)}</h2><p>${escape(email.text.split("\n\n")[0])}</p>
          ${link ? '<a href="' + escape(link) + '">Open assessment</a>' : ''}</article>`;
      }).join("") : "<p>No email yet. Refresh after you request a link.</p>"));
    return;
  }
  response.writeHead(404).end();
});
sink.listen(43994, "127.0.0.1");

if (process.argv.includes("--worker")) {
  process.loadEnvFile(".env.local");
  if (process.env.APP_ORIGIN !== "http://localhost:3000" || process.env.SUPABASE_URL !== "http://127.0.0.1:54321")
    throw new Error("The local worker requires the dedicated local development stack.");
  async function tick() {
    try {
      const response = await fetch(process.env.APP_ORIGIN + "/api/v1/jobs/process", {
        method: "POST", headers: { Authorization: "Bearer " + process.env.CRON_SECRET }, signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) console.error("Local email worker returned", response.status);
    } catch {
      console.error("Local email worker is waiting for Aptitude at localhost:3000");
    } finally { setTimeout(tick, 5000); }
  }
  void tick();
}
