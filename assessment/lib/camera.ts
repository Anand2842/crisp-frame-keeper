import { randomUUID } from "node:crypto";
import { AccessToken, ParticipantInfo_State, RoomServiceClient, TrackSource, TrackType } from "livekit-server-sdk";
import { ApiError, rpc, setting } from "./supabase";

type CameraConfiguration = { cameraMonitoring?: boolean; requireCamera?: boolean; startsAt: string; endsAt: string };
export type CameraStatus = { state: "waiting" | "accommodated" } | { state: "verified"; leaseMs: number };
type CameraContext = CameraStatus & { attemptId?: string; expiresAt?: string; observedAt?: string };

function cameraUrl() {
  const url = new URL(setting("LIVEKIT_URL"));
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && url.hostname === "127.0.0.1"))
    throw new ApiError("SERVICE_NOT_CONFIGURED", 503);
  return url.toString();
}

export async function cameraAccess(actor: string, device: string, area: "admin" | "candidate", target: string) {
  let testId = target;
  let expiresAt: number;
  if (area === "candidate") {
    const attempt = await rpc<{ status: string; testId: string; expiresAt: string; test: CameraConfiguration }>("candidate", {
      actor, device, action: "resume", target, payload: {},
    });
    if (attempt.status !== "in_progress" || !attempt.test.cameraMonitoring || attempt.test.requireCamera)
      throw new ApiError("CAMERA_UNAVAILABLE", 409);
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
  return issueToken(testId, expiresAt, area === "candidate" ? target : null);
}

export async function requiredCamera(actor: string, device: string, target: string, action: "join" | "state" | "check" | "stop") {
  const args = { actor, device, target };
  const context = await rpc<CameraContext>("camera", { ...args, action: action === "check" ? "state" : action });
  if (action === "join") {
    if (!context.attemptId || !context.expiresAt) throw new ApiError("CAMERA_UNAVAILABLE", 409);
    return issueToken(target, Date.parse(context.expiresAt), context.attemptId);
  }
  if (action !== "check" || !context.attemptId || !context.observedAt) return { state: context.state };
  const rooms = new RoomServiceClient(cameraUrl(), setting("LIVEKIT_API_KEY"), setting("LIVEKIT_API_SECRET"),
    { requestTimeout: 2, failover: false });
  const participant = await rooms.getParticipant(`assessment-${target}`, `attempt-${context.attemptId}`).catch(() => null);
  const live = participant?.state === ParticipantInfo_State.ACTIVE
    && participant.tracks.some((track) => track.type === TrackType.VIDEO && track.source === TrackSource.CAMERA && !track.muted);
  return rpc<CameraStatus>("camera", { ...args, action: "update", observed: context.observedAt, live });
}

async function issueToken(testId: string, expiresAt: number, attemptId: string | null) {
  const ttl = Math.min(60, Math.floor((expiresAt - Date.now()) / 1000));
  if (!(ttl > 0)) throw new ApiError("CAMERA_UNAVAILABLE", 409);
  const url = cameraUrl();
  const publishing = attemptId !== null;
  const token = new AccessToken(setting("LIVEKIT_API_KEY"), setting("LIVEKIT_API_SECRET"), {
    identity: publishing ? `attempt-${attemptId}` : `observer-${randomUUID()}`,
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
  return { url, token: await token.toJwt() };
}
