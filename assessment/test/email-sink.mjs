import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const messages = new Map();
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
  response.writeHead(404).end();
});
sink.listen(43994, "127.0.0.1");
