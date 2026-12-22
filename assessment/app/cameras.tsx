"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createLocalVideoTrack, Room, RoomEvent, setLogLevel, Track, TrackEvent, VideoPresets,
  type LocalVideoTrack, type RemoteTrackPublication, type RemoteVideoTrack,
} from "livekit-client";
import { message, request, send } from "../lib/client";
import type { CameraStatus } from "../lib/camera";

setLogLevel("warn");

type CameraAccess = { url: string; token: string };
type CameraSession = { room: Room; track?: LocalVideoTrack };
type CameraCandidate = { attemptId: string; name: string };

function CameraVideo({ track, label }: { track: LocalVideoTrack | RemoteVideoTrack; label: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    track.attach(element);
    return () => { track.detach(element); };
  }, [track]);
  return <video ref={video} className="camera-video" aria-label={label} autoPlay muted playsInline />;
}

export function ShareCamera({ path, ended, onState }: {
  path: string; ended: boolean; onState?: (state: CameraStatus["state"]) => void;
}) {
  const active = useRef<CameraSession | undefined>(undefined);
  const invalidation = useRef<Promise<unknown> | undefined>(undefined);
  const [track, setTrack] = useState<LocalVideoTrack>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [state, setState] = useState<CameraStatus["state"]>("waiting");
  const accommodated = state === "accommodated";

  const release = useCallback(() => {
    const current = active.current;
    active.current = undefined;
    current?.track?.stop();
    if (current) void current.room.disconnect().catch(() => undefined);
    if (current && onState) invalidation.current = request(path, { method: "DELETE", keepalive: true }, false).catch(() => undefined);
  }, [onState, path]);
  const stop = useCallback(() => {
    release(); setTrack(undefined); setStarting(false); setState("waiting"); onState?.("waiting");
  }, [onState, release]);

  useEffect(() => {
    window.addEventListener("pagehide", stop);
    if (onState) window.addEventListener("offline", stop);
    return () => { window.removeEventListener("pagehide", stop); window.removeEventListener("offline", stop); release(); };
  }, [onState, release, stop]);
  useEffect(() => { if (ended) stop(); }, [ended, stop]);

  useEffect(() => {
    if (!onState || ended || accommodated) return;
    let cancelled = false;
    let check: ReturnType<typeof setTimeout>;
    let expiration: ReturnType<typeof setTimeout>;
    function report(next: CameraStatus["state"]) { setState(next); onState?.(next); }
    async function verify() {
      const started = performance.now();
      try {
        const result = await request<CameraStatus>(path, track ? { method: "PUT" } : {});
        if (cancelled || track && track !== active.current?.track) return;
        clearTimeout(expiration);
        const lease = track && result.state === "verified" ? result.leaseMs - (performance.now() - started) : 0;
        if (result.state === "accommodated") {
          release(); setTrack(undefined); setStarting(false); setError(""); report("accommodated");
          return;
        }
        if (lease > 0) {
          report("verified");
          expiration = setTimeout(() => report("waiting"), lease);
        } else report("waiting");
      } catch {
        if (cancelled) return;
        clearTimeout(expiration);
        report("waiting");
      }
      check = setTimeout(verify, 4000); // Must stay well inside the 10-second verification lease.
    }
    void verify();
    return () => { cancelled = true; clearTimeout(check); clearTimeout(expiration); };
  }, [onState, ended, path, track, release, accommodated]);

  async function start() {
    if (active.current || ended || state === "accommodated") return;
    const current: CameraSession = { room: new Room({ dynacast: true }) };
    active.current = current;
    setStarting(true); setError("");
    const interrupted = () => {
      if (active.current !== current) return;
      stop(); setError("Camera sharing ended. Select Share camera to reconnect.");
    };
    current.room.on(RoomEvent.Disconnected, interrupted);
    if (onState) current.room.on(RoomEvent.Reconnecting, interrupted);
    try {
      await invalidation.current;
      if (active.current !== current) return;
      const local = await createLocalVideoTrack({ resolution: VideoPresets.h360.resolution, facingMode: "user" });
      if (active.current !== current) { local.stop(); return; }
      current.track = local;
      local.on(TrackEvent.Ended, interrupted);
      if (onState) local.on(TrackEvent.Muted, interrupted);
      const access = await send<CameraAccess>(path);
      if (active.current !== current) return;
      await current.room.connect(access.url, access.token, { autoSubscribe: false });
      if (active.current !== current) { await current.room.disconnect(); return; }
      await current.room.localParticipant.publishTrack(local, { source: Track.Source.Camera });
      if (active.current === current) setTrack(local);
    } catch (failure) {
      if (active.current !== current) return;
      stop();
      setError(failure instanceof DOMException && failure.name === "NotAllowedError"
        ? "Camera permission is blocked. Allow camera access in your browser and try again."
        : failure instanceof DOMException && failure.name === "NotFoundError"
          ? "Connect a camera to share video."
          : message(failure));
    } finally { if (active.current === current) setStarting(false); }
  }

  if (ended) return null;
  return <section className={onState ? "card camera-check" : "card stack compact"} aria-label="Candidate camera">
    <div className="stack compact">
    <h2>{onState ? "Camera check" : "Camera"}</h2>
    {state === "accommodated" ? <p className="good" role="status">Camera accommodation approved</p> : track ? <>
      {onState
        ? <p className={state === "verified" ? "good" : "muted"} role="status">{state === "verified" ? "Camera verified" : "Verifying live camera…"}</p>
        : <p className="good" role="status">Camera sharing is on</p>}
      <div><button className="secondary" onClick={stop}>Stop sharing</button></div>
    </> : <>
      <p className="muted small">{onState ? "Share live video with your administrator. Only video is shared." : "Share live video with the exam administrator. You can stop sharing anytime."}</p>
      <div><button onClick={start} disabled={starting}>{starting ? "Connecting camera…" : "Share camera"}</button></div>
    </>}
    {error && <p className="alert" role="alert">{error}</p>}
    </div>
    {track && (
      <CameraVideo track={track} label="Your camera preview" />
    )}
  </section>;
}

function CameraTile({ name, publication }: { name: string; publication?: RemoteTrackPublication }) {
  const tile = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = tile.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !publication) return;
    publication.setSubscribed(true);
    return () => { publication.setSubscribed(false); };
  }, [publication, visible]);
  const video = visible && !publication?.isMuted ? publication?.videoTrack : undefined;
  return <article ref={tile} className="card stack compact" aria-label={name}>
    <h3>{name}</h3>
    {video ? <CameraVideo track={video} label={`${name}'s live camera`} /> :
      <div className="camera-placeholder"><span>{publication?.isMuted ? "Camera paused" : publication ? "Connecting video…" : "Camera off"}</span></div>}
  </article>;
}

export function CameraWall({ testId, candidates }: { testId: string; candidates: CameraCandidate[] }) {
  const [publications, setPublications] = useState(new Map<string, RemoteTrackPublication>());
  const [state, setState] = useState("Connecting cameras…");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let disposed = false;
    let frame = 0;
    const room = new Room({ adaptiveStream: true });
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = new Map<string, RemoteTrackPublication>();
        for (const participant of room.remoteParticipants.values()) {
          const camera = participant.getTrackPublication(Track.Source.Camera);
          if (camera) next.set(participant.identity, camera);
        }
        if (!disposed) setPublications(next);
      });
    }
    room.on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.TrackPublished, refresh).on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.TrackSubscribed, refresh).on(RoomEvent.TrackUnsubscribed, refresh)
      .on(RoomEvent.TrackMuted, refresh).on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.Reconnecting, () => { if (!disposed) setState("Reconnecting cameras…"); })
      .on(RoomEvent.Reconnected, () => { if (!disposed) { setState("Cameras ready"); refresh(); } })
      .on(RoomEvent.Disconnected, () => {
        if (!disposed) { setPublications(new Map()); setError("Camera connection ended. Reconnect to continue watching."); }
      });
    setError(""); setState("Connecting cameras…"); setPublications(new Map());
    void (async () => {
      try {
        const access = await send<CameraAccess>(`admin/tests/${testId}/camera`);
        if (disposed) return;
        await room.connect(access.url, access.token, { autoSubscribe: false });
        if (disposed) { await room.disconnect(); return; }
        setState("Cameras ready"); refresh();
      } catch (failure) { if (!disposed) setError(message(failure)); }
    })();
    return () => { disposed = true; cancelAnimationFrame(frame); void room.disconnect().catch(() => undefined); };
  }, [testId, retry]);

  return <section className="stack" aria-label="Live participant cameras">
    {error ? <div className="card row"><p className="alert" role="alert">{error}</p>
      <button className="secondary" onClick={() => setRetry(retry + 1)}>Reconnect cameras</button></div> :
      <p className="muted" role="status">{state} · {candidates.length} in exam</p>}
    {candidates.length ? <div className="grid camera-grid">{candidates.map(({ attemptId, name }) =>
      <CameraTile key={attemptId} name={name} publication={publications.get(`attempt-${attemptId}`)} />)}</div> :
      <p className="card muted">Cameras appear when candidates start the exam and share their video.</p>}
  </section>;
}
