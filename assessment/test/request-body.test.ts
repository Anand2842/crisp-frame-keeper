import { expect, test, vi } from "vitest";
import { readBytes } from "../lib/request-body";

test("reads multipart bodies without a declared content length", async () => {
  const form = new FormData();
  form.set("file", new File(["question"], "questions.csv"));
  const request = new Response(form);
  expect(request.headers.has("Content-Length")).toBe(false);
  const buffered = new Response(await readBytes(request, 1000), { headers: request.headers });
  const uploaded = (await buffered.formData()).get("file") as File;
  expect(await uploaded.text()).toBe("question");
});

test("cancels an oversized stream even when the declared length is small", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ pull(controller) { controller.enqueue(new Uint8Array(6)); }, cancel });
  await expect(readBytes({ body, headers: new Headers({ "Content-Length": "4" }) }, 8)).rejects.toMatchObject({ status: 413 });
  expect(cancel).toHaveBeenCalledOnce();
});
