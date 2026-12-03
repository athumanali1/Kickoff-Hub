import { useEffect, useRef, useState } from "react";

interface ShareRequest {
  requestId: string;
  requesterId: string;
  requesterName: string;
}

interface LiveRoomProps {
  token: string;
  role: "admin" | "viewer";
  ownerToken?: string;
  displayName: string;
  tournamentFinished?: boolean;
}

const rtcConfiguration: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

function createLiveSocketUrl(token: string): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}/api/shares/${encodeURIComponent(token)}/live`;
}

export default function LiveRoom({
  token,
  role,
  ownerToken,
  displayName,
  tournamentFinished = false,
}: LiveRoomProps) {
  const [connection, setConnection] = useState<"connecting" | "connected" | "offline">(
    "connecting",
  );
  const [viewerCount, setViewerCount] = useState(0);
  const [activeBroadcasterId, setActiveBroadcasterId] = useState("");
  const [approvedBroadcasterId, setApprovedBroadcasterId] = useState("");
  const [activeBroadcasterName, setActiveBroadcasterName] = useState("");
  const [pendingRequests, setPendingRequests] = useState<ShareRequest[]>([]);
  const [requestStatus, setRequestStatus] = useState<
    "idle" | "pending" | "approved" | "waiting" | "streaming" | "denied"
  >("idle");
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [roomClosed, setRoomClosed] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const clientIdRef = useRef("");
  const displayNameRef = useRef(displayName);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef(new Map<string, RTCPeerConnection>());
  const pendingCandidatesRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const closeRoomSentRef = useRef(false);

  displayNameRef.current = displayName;

  function send(message: Record<string, unknown>) {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  function closePeer(peerId: string) {
    const peer = peerConnectionsRef.current.get(peerId);
    if (peer) {
      peer.close();
      peerConnectionsRef.current.delete(peerId);
    }
    pendingCandidatesRef.current.delete(peerId);
  }

  function closeAllPeers() {
    for (const peer of peerConnectionsRef.current.values()) peer.close();
    peerConnectionsRef.current.clear();
    pendingCandidatesRef.current.clear();
    setRemoteStream(null);
  }

  async function addPendingCandidates(peerId: string, peer: RTCPeerConnection) {
    const candidates = pendingCandidatesRef.current.get(peerId) ?? [];
    pendingCandidatesRef.current.delete(peerId);
    for (const candidate of candidates) {
      await peer.addIceCandidate(candidate);
    }
  }

  async function addCandidate(peerId: string, candidate: RTCIceCandidateInit) {
    const peer = peerConnectionsRef.current.get(peerId);
    if (!peer || !peer.remoteDescription) {
      const candidates = pendingCandidatesRef.current.get(peerId) ?? [];
      candidates.push(candidate);
      pendingCandidatesRef.current.set(peerId, candidates);
      return;
    }
    await peer.addIceCandidate(candidate);
  }

  async function createBroadcasterPeer(viewerId: string) {
    if (peerConnectionsRef.current.has(viewerId) || !localStreamRef.current) return;
    const peer = new RTCPeerConnection(rtcConfiguration);
    peerConnectionsRef.current.set(viewerId, peer);
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        send({
          type: "ice_candidate",
          targetId: viewerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };
    for (const track of localStreamRef.current.getTracks()) {
      peer.addTrack(track, localStreamRef.current);
    }
    try {
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      send({
        type: "offer",
        targetId: viewerId,
        description: peer.localDescription,
      });
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not connect to this viewer.",
      );
      closePeer(viewerId);
    }
  }

  async function receiveOffer(
    broadcasterId: string,
    description: RTCSessionDescriptionInit,
  ) {
    closePeer(broadcasterId);
    const peer = new RTCPeerConnection(rtcConfiguration);
    peerConnectionsRef.current.set(broadcasterId, peer);
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        send({
          type: "ice_candidate",
          targetId: broadcasterId,
          candidate: event.candidate.toJSON(),
        });
      }
    };
    peer.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      setRemoteStream(stream);
    };
    try {
      await peer.setRemoteDescription(description);
      await addPendingCandidates(broadcasterId, peer);
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      send({
        type: "answer",
        targetId: broadcasterId,
        description: peer.localDescription,
      });
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not connect to the live stream.",
      );
      closePeer(broadcasterId);
    }
  }

  function stopLocalStream() {
    for (const track of localStreamRef.current?.getTracks() ?? []) track.stop();
    localStreamRef.current = null;
    setLocalStream(null);
  }

  useEffect(() => {
    let active = true;
    closeRoomSentRef.current = false;
    setRoomClosed(false);
    setErrorMessage("");
    const socket = new WebSocket(createLiveSocketUrl(token));
    socketRef.current = socket;
    socket.onopen = () => {
      if (!active) return;
      setConnection("connected");
      socket.send(
        JSON.stringify({
          type: "join",
          role,
          name: displayNameRef.current,
          ...(role === "admin" ? { ownerToken } : {}),
        }),
      );
    };
    socket.onmessage = (event) => {
      if (!active) return;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        setErrorMessage("Received an invalid live room update.");
        return;
      }
      if (message.type === "connected" && typeof message.clientId === "string") {
        clientIdRef.current = message.clientId;
      } else if (message.type === "joined") {
        setConnection("connected");
        setActiveBroadcasterId(
          typeof message.activeBroadcasterId === "string"
            ? message.activeBroadcasterId
            : "",
        );
        setApprovedBroadcasterId(
          typeof message.approvedBroadcasterId === "string"
            ? message.approvedBroadcasterId
            : "",
        );
        setActiveBroadcasterName(String(message.activeBroadcasterName ?? ""));
      } else if (message.type === "room_state") {
        setViewerCount(Number(message.viewerCount) || 0);
        setActiveBroadcasterId(
          typeof message.activeBroadcasterId === "string"
            ? message.activeBroadcasterId
            : "",
        );
        setApprovedBroadcasterId(
          typeof message.approvedBroadcasterId === "string"
            ? message.approvedBroadcasterId
            : "",
        );
      } else if (message.type === "share_request" && role === "admin") {
        const request: ShareRequest = {
          requestId: String(message.requestId),
          requesterId: String(message.requesterId),
          requesterName: String(message.requesterName),
        };
        setPendingRequests((current) =>
          current.some((item) => item.requestId === request.requestId)
            ? current
            : [...current, request],
        );
      } else if (message.type === "request_received") {
        setRequestStatus("pending");
      } else if (message.type === "share_approved") {
        setApprovedBroadcasterId(clientIdRef.current);
        setRequestStatus("approved");
        setErrorMessage("");
      } else if (message.type === "share_approved_waiting") {
        setApprovedBroadcasterId(String(message.broadcasterId ?? ""));
        setActiveBroadcasterName(String(message.broadcasterName ?? "Finalist"));
        setRequestStatus("waiting");
      } else if (message.type === "share_denied") {
        setRequestStatus("denied");
      } else if (message.type === "request_unavailable" || message.type === "share_unavailable") {
        setErrorMessage("Another screen is already approved or streaming.");
        setRequestStatus("idle");
      } else if (message.type === "stream_started") {
        setApprovedBroadcasterId("");
        setActiveBroadcasterId(String(message.broadcasterId ?? ""));
        setActiveBroadcasterName(String(message.broadcasterName ?? "Finalist"));
        if (message.broadcasterId === clientIdRef.current) {
          setRequestStatus("streaming");
        }
      } else if (message.type === "stream_ended") {
        setActiveBroadcasterId("");
        setApprovedBroadcasterId("");
        setActiveBroadcasterName("");
        setPendingRequests([]);
        setRequestStatus("idle");
        closeAllPeers();
        stopLocalStream();
      } else if (message.type === "share_cancelled") {
        setApprovedBroadcasterId("");
        setRequestStatus("idle");
      } else if (message.type === "viewer_joined" && role === "viewer") {
        void createBroadcasterPeer(String(message.viewerId));
      } else if (message.type === "viewer_left" && role === "viewer") {
        closePeer(String(message.viewerId));
      } else if (message.type === "offer" && typeof message.fromId === "string") {
        void receiveOffer(
          message.fromId,
          message.description as RTCSessionDescriptionInit,
        );
      } else if (message.type === "answer" && typeof message.fromId === "string") {
        const peer = peerConnectionsRef.current.get(message.fromId);
        if (peer) {
          void peer
            .setRemoteDescription(message.description as RTCSessionDescriptionInit)
            .then(() => addPendingCandidates(message.fromId as string, peer))
            .catch((error: unknown) =>
              setErrorMessage(
                error instanceof Error ? error.message : "Could not finish connecting the stream.",
              ),
            );
        }
      } else if (
        message.type === "ice_candidate" &&
        typeof message.fromId === "string" &&
        message.candidate
      ) {
        void addCandidate(
          message.fromId,
          message.candidate as RTCIceCandidateInit,
        ).catch((error: unknown) =>
          setErrorMessage(
            error instanceof Error ? error.message : "Could not connect to a stream peer.",
          ),
        );
      } else if (message.type === "stream_stopped_by_admin") {
        stopLocalStream();
        closeAllPeers();
        setRequestStatus("idle");
      } else if (message.type === "room_closed") {
        setRoomClosed(true);
        setErrorMessage("");
        setConnection("offline");
        setActiveBroadcasterId("");
        setApprovedBroadcasterId("");
        setPendingRequests([]);
        setRequestStatus("idle");
        closeAllPeers();
        stopLocalStream();
      } else if (message.type === "error") {
        setErrorMessage(String(message.message ?? "The live room is unavailable."));
        setConnection("offline");
      }
    };
    socket.onerror = () => {
      if (active) {
        setConnection("offline");
        setErrorMessage("The live room connection was interrupted.");
      }
    };
    socket.onclose = () => {
      if (active) {
        setConnection("offline");
        setRequestStatus("idle");
        closeAllPeers();
        stopLocalStream();
      }
    };
    return () => {
      active = false;
      socketRef.current = null;
      socket.close();
      closeAllPeers();
      stopLocalStream();
    };
  }, [ownerToken, role, token]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  useEffect(() => {
    if (
      tournamentFinished &&
      role === "admin" &&
      connection === "connected" &&
      !closeRoomSentRef.current
    ) {
      closeRoomSentRef.current = true;
      send({ type: "close_room" });
    }
  }, [connection, role, tournamentFinished]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream]);

  async function startScreenShare() {
    if (!navigator.mediaDevices?.getDisplayMedia || !window.isSecureContext) {
      setErrorMessage("Screen sharing requires a supported browser and a secure HTTPS link.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: true,
      });
      localStreamRef.current = stream;
      setLocalStream(stream);
      setRequestStatus("streaming");
      stream.getVideoTracks()[0]?.addEventListener(
        "ended",
        () => send({ type: "stop_stream" }),
        { once: true },
      );
      send({ type: "stream_ready" });
    } catch (error) {
      send({ type: "cancel_share" });
      setRequestStatus("idle");
      setErrorMessage(
        error instanceof Error && error.name === "NotAllowedError"
          ? "Screen sharing was cancelled. You can request approval again when ready."
          : error instanceof Error
            ? error.message
            : "Could not start screen sharing.",
      );
    }
  }

  const screenSharingSupported =
    window.isSecureContext && Boolean(navigator.mediaDevices?.getDisplayMedia);

  if (roomClosed) return null;

  return (
    <section className="panel live-room-panel" aria-labelledby={`live-room-${role}-title`}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Live match room</p>
          <h2 id={`live-room-${role}-title`}>
            {role === "admin" ? "Stream controls" : "Watch live"}
          </h2>
        </div>
        <span className={`spectator-connection spectator-connection-${connection}`}>
          <span aria-hidden="true" />
          {connection === "connected" ? `${viewerCount} in room` : connection}
        </span>
      </div>

      {errorMessage && (
        <div className="message message-error" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="live-video-frame">
        {remoteStream ? (
          <video ref={remoteVideoRef} autoPlay controls playsInline />
        ) : localStream ? (
          <video ref={localVideoRef} autoPlay muted playsInline />
        ) : (
          <div className="live-video-placeholder">
            <span className="live-video-icon" aria-hidden="true">▶</span>
            <strong>
              {roomClosed
                ? "The live room has ended"
                : activeBroadcasterId
                ? `${activeBroadcasterName || "Finalist"} is preparing to share`
                : "The live screen will appear here"}
            </strong>
            <span>
              {roomClosed
                ? "Final results have closed the live stream."
                : "Only one finalist can stream at a time."}
            </span>
          </div>
        )}
      </div>

      {role === "admin" ? (
        <div className="live-room-admin">
          <p className="form-hint">
            Approve a finalist’s request before their phone screen is shown to viewers.
          </p>
          {pendingRequests.length > 0 ? (
            <div className="live-request-list">
              {pendingRequests.map((request) => (
                <article className="live-share-request" key={request.requestId}>
                  <strong>{request.requesterName}</strong>
                  <span>wants to share a screen</span>
                  <div className="live-request-actions">
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => {
                        send({ type: "approve_share", requestId: request.requestId });
                        setPendingRequests((current) =>
                          current.filter((item) => item.requestId !== request.requestId),
                        );
                      }}
                      disabled={Boolean(activeBroadcasterId || approvedBroadcasterId)}
                    >
                      Approve
                    </button>
                    <button
                      className="button button-secondary"
                      type="button"
                      onClick={() => {
                        send({ type: "deny_share", requestId: request.requestId });
                        setPendingRequests((current) =>
                          current.filter((item) => item.requestId !== request.requestId),
                        );
                      }}
                    >
                      Deny
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="empty-state">No finalist has requested to share yet.</p>
          )}
          {approvedBroadcasterId && !activeBroadcasterId && (
            <p className="form-hint" role="status">
              {activeBroadcasterName || "Finalist"} is approved and choosing a screen.
            </p>
          )}
          {(activeBroadcasterId || approvedBroadcasterId) && (
            <button
              className="button button-secondary button-danger"
              type="button"
              onClick={() => send({ type: "stop_stream" })}
            >
              Stop live screen share
            </button>
          )}
          {!roomClosed && (
            <button
              className="button button-secondary button-danger"
              type="button"
              onClick={() => {
                if (window.confirm("Close the live room for all viewers?")) {
                  send({ type: "close_room" });
                }
              }}
              disabled={connection !== "connected"}
            >
              Close live room
            </button>
          )}
        </div>
      ) : roomClosed ? (
        <div className="live-room-viewer">
          <p className="form-hint" role="status">
            The live room has ended after the tournament results were final.
          </p>
        </div>
      ) : (
        <div className="live-room-viewer">
          {requestStatus === "approved" ? (
            <>
              <p className="form-hint">The admin approved your request. Choose what to share.</p>
              <button className="button button-primary" type="button" onClick={() => void startScreenShare()}>
                Share my phone screen
              </button>
            </>
          ) : requestStatus === "pending" ? (
            <p className="form-hint" role="status">Screen-share request sent. Waiting for admin approval.</p>
          ) : requestStatus === "denied" ? (
            <p className="form-hint" role="status">The admin did not approve this screen-share request.</p>
          ) : requestStatus === "waiting" ? (
            <p className="form-hint" role="status">A finalist has been approved and is starting their screen share.</p>
          ) : requestStatus === "streaming" ? (
            <button
              className="button button-secondary button-danger"
              type="button"
              onClick={() => send({ type: "stop_stream" })}
            >
              Stop sharing my screen
            </button>
          ) : !activeBroadcasterId ? (
            <>
              <p className="form-hint">
                Finalists can request to share. Screen sharing works on supported browsers over HTTPS.
              </p>
              <button
                className="button button-primary"
                type="button"
                onClick={() => send({ type: "request_share" })}
                disabled={
                  connection !== "connected" ||
                  role !== "viewer" ||
                  !screenSharingSupported
                }
              >
                Request screen-share approval
              </button>
            </>
          ) : (
            <p className="form-hint" role="status">
              {activeBroadcasterName || "A finalist"} is live now. You are watching as a spectator.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
