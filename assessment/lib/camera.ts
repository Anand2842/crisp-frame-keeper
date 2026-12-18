import { randomUUID } from "node:crypto";
import { AccessToken, TrackSource } from "livekit-server-sdk";
import { ApiError, rpc, setting } from "./supabase";

type CameraConfiguration = { cameraMonitoring?: boolean; startsAt: string; endsAt: string };

export async function cameraAccess(actor: string, device: string, area: "admin" | "candidate", target: string) {
  let testId = target;
  let expiresAt: number;
  if (area === "candidate") {
    const attempt = await rpc<{ status: string; testId: string; expiresAt: string; test: CameraConfiguration }>("candidate", {
      actor, device, action: "resume", target, payload: {},
    });
    if (attempt.status !== "in_progress" || !attempt.test.cameraMonitoring) throw new ApiError("CAMERA_UNAVAILABLE", 409);
    testId = attempt.testId;
    expiresAt = Date.parse(attempt.expiresAt);
  } else {
    const test = await rpc<{ status: string; configuration: CameraConfiguration }>("admin", {
      actor, action: "test", target, payload: {},
    });
    if (test.status !== "published" || !test.configuration.cameraMonitoring || Date.now() < Date.parse(test.configuration.startsAt))
      throw new ApiError("CAMERA_UNAVAILABLE", 409);
    expiresAt = Date.parse(test.configuration.endsAt);
  }
  const ttl = Math.min(60, Math.floor((expiresAt - Date.now()) / 1000));
  if (!(ttl > 0)) throw new ApiError("CAMERA_UNAVAILABLE", 409);
  const url = new URL(setting("LIVEKIT_URL"));
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && url.hostname === "127.0.0.1"))
    throw new ApiError("SERVICE_NOT_CONFIGURED", 503);

  const publishing = area === "candidate";
  const token = new AccessToken(setting("LIVEKIT_API_KEY"), setting("LIVEKIT_API_SECRET"), {
    identity: publishing ? `attempt-${target}` : `observer-${randomUUID()}`,
    ttl,
  });
  token.addGrant({
    roomJoin: true,
    room: `assessment-${testId}`,
    canPublish: publishing,
    canSubscribe: !publishing,
    canPublishSources: publishing ? [TrackSource.CAMERA] : [],
    canPublishData: false,
    canUpdateOwnMetadata: false,
  });
  return { url: url.toString(), token: await token.toJwt() };
}
