import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ApiError, rpc, setting } from "./supabase";

const event = z.object({ type: z.string().max(80), data: z.object({ email_id: z.uuid() }) });

export async function acceptDelivery(request: Request) {
  const id = request.headers.get("svix-id") ?? "";
  const timestamp = request.headers.get("svix-timestamp") ?? "";
  const signature = request.headers.get("svix-signature") ?? "";
  if (!/^[\w-]{1,150}$/.test(id) || !/^\d{1,12}$/.test(timestamp) || signature.length > 2000
      || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) throw new ApiError("FORBIDDEN", 403);
  if (Number(request.headers.get("Content-Length")) > 64000) throw new ApiError("FILE_TOO_LARGE", 413);
  const raw = await request.text();
  if (raw.length > 64000) throw new ApiError("FILE_TOO_LARGE", 413);
  const key = Buffer.from(setting("RESEND_WEBHOOK_SECRET").replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${raw}`).digest();
  const valid = signature.split(/\s+/).some((item) => {
    if (!item.startsWith("v1,")) return false;
    const compare = Buffer.from(item.slice(3), "base64");
    return compare.length === expected.length && timingSafeEqual(expected, compare);
  });
  if (!valid) throw new ApiError("FORBIDDEN", 403);
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch { throw new ApiError("INVALID_JSON", 400); }
  const data = event.parse(decoded);
  // A webhook can arrive before the worker stores the provider ID.
  if (!await rpc("delivery", { event_key: id, provider: data.data.email_id, kind: data.type }))
    throw new ApiError("DELIVERY_NOT_RECORDED", 503);
  return { accepted: true };
}
