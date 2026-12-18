import { randomUUID } from "node:crypto";
import { ApiError, rpc, setting } from "./supabase";

const bucket = "/storage/v1/object/assessment-images/";
const mime = (bytes: Uint8Array) => {
  const view = Buffer.from(bytes.subarray(0, 12));
  if (view.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (view[0] === 255 && view[1] === 216 && view[2] === 255) return "image/jpeg";
  if (view.toString("ascii", 0, 4) === "RIFF" && view.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  throw new ApiError("UNSUPPORTED_IMAGE", 422);
};

async function storage(path: string, init: RequestInit) {
  const key = setting("SUPABASE_SERVICE_ROLE_KEY");
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  if (!key.startsWith("sb_")) headers.set("Authorization", "Bearer " + key);
  const response = await fetch(setting("SUPABASE_URL").replace(/\/$/, "") + path,
    { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new ApiError(response.status === 404 ? "NOT_FOUND" : "STORAGE_ERROR", response.status === 404 ? 404 : 502);
  return response;
}

export async function uploadImage(file: File) {
  if (!file.size || file.size > 2_000_000) throw new ApiError("FILE_TOO_LARGE", 413);
  const data = await file.arrayBuffer();
  const type = mime(new Uint8Array(data));
  const id = randomUUID();
  await storage(bucket + id, { method: "POST", body: data, headers: { "Content-Type": type } });
  return { url: "/api/v1/media/" + id };
}

export async function readImage(actor: string, id: string, device: string) {
  if (!await rpc("image_access", { actor, target: id, device })) throw new ApiError("NOT_FOUND", 404);
  const source = await storage(bucket + id, { method: "GET" });
  const data = await source.arrayBuffer();
  return new Response(data, { headers: { "Content-Type": mime(new Uint8Array(data)), "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff" } });
}
