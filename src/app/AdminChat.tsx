import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  deleteAdminViewerChatMessage,
  postAdminChatMessage,
  setShareChatLocked,
  type ShareCredentials,
  type ViewerChatMessage,
} from "../data/SharedTournamentApi";

export default function AdminChat({
  chatLocked,
  credentials,
  hasViewerLink,
  messages,
  status,
}: {
  chatLocked: boolean;
  credentials?: ShareCredentials;
  hasViewerLink: boolean;
  messages: ViewerChatMessage[];
  status: "idle" | "connecting" | "live" | "reconnecting";
}) {
  const messageList = useRef<HTMLDivElement>(null);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [adminMessage, setAdminMessage] = useState("");
  const [isPosting, setIsPosting] = useState(false);
  const [isUpdatingLock, setIsUpdatingLock] = useState(false);

  useEffect(() => {
    if (messageList.current) {
      messageList.current.scrollTop = messageList.current.scrollHeight;
    }
  }, [messages]);

  const statusLabel =
    status === "live"
      ? "Live conversation"
      : status === "reconnecting"
        ? "Reconnecting…"
        : "Connecting…";

  async function deleteMessage(message: ViewerChatMessage) {
    if (
      !credentials ||
      !window.confirm(`Remove ${message.name}'s message? This cannot be undone.`)
    ) {
      return;
    }

    setDeletingMessageId(message.id);
    setErrorMessage("");
    try {
      await deleteAdminViewerChatMessage(credentials, message.id);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The chat message could not be removed.",
      );
    } finally {
      setDeletingMessageId(null);
    }
  }

  async function submitAdminMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credentials || !adminMessage.trim()) return;

    setIsPosting(true);
    setErrorMessage("");
    try {
      await postAdminChatMessage(credentials, adminMessage.trim());
      setAdminMessage("");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The admin message could not be sent.",
      );
    } finally {
      setIsPosting(false);
    }
  }

  async function toggleChatLock() {
    if (!credentials) return;

    setIsUpdatingLock(true);
    setErrorMessage("");
    try {
      await setShareChatLocked(credentials, !chatLocked);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The chat setting could not be updated.",
      );
    } finally {
      setIsUpdatingLock(false);
    }
  }

  return (
    <section className="panel spectator-chat" aria-labelledby="admin-chat-title">
      <header className="spectator-chat-header">
        <div className="spectator-chat-brand">
          <span className="spectator-chat-brand-icon" aria-hidden="true">⚽</span>
          <div>
            <p className="spectator-chat-kicker">SPECTATOR CHAT</p>
            <h2 id="admin-chat-title">Viewer conversation</h2>
            <p className="spectator-chat-presence">
              <span aria-hidden="true" />
              {hasViewerLink
                ? chatLocked
                  ? "Locked · Admin only"
                  : statusLabel
                : "Viewer link not created"}
            </p>
          </div>
        </div>
        <span className="spectator-chat-count">
          {messages.length} {messages.length === 1 ? "message" : "messages"}
        </span>
      </header>
      {credentials && (
        <div className="spectator-chat-admin-controls">
          <p>{chatLocked ? "Only you can send messages." : "Viewers can send messages."}</p>
          <button
            type="button"
            aria-pressed={chatLocked}
            onClick={() => void toggleChatLock()}
            disabled={isUpdatingLock || status !== "live"}
          >
            {isUpdatingLock
              ? "Updating…"
              : chatLocked
                ? "Unlock chat"
                : "Lock chat"}
          </button>
        </div>
      )}
      <div
        className="spectator-chat-list"
        ref={messageList}
        role="log"
        aria-label="Viewer chat messages"
        aria-live="polite"
      >
        {!hasViewerLink ? (
          <div className="spectator-chat-empty">
            <span aria-hidden="true">✦</span>
            <strong>Chat is not available yet</strong>
            <p>Create a viewer link to see its conversation here.</p>
          </div>
        ) : status !== "live" ? (
          <div className="spectator-chat-empty">
            <span aria-hidden="true">✦</span>
            <strong>
              {status === "reconnecting" ? "Reconnecting to chat" : "Connecting to chat"}
            </strong>
            <p>Viewer messages will appear here when the connection is ready.</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="spectator-chat-empty">
            <span aria-hidden="true">✦</span>
            <strong>No messages yet</strong>
            <p>Messages from viewers will appear here in real time.</p>
          </div>
        ) : (
          messages.map((entry) => (
            <div className="spectator-chat-row" key={entry.id}>
              <span className="spectator-chat-avatar">
                {entry.avatarUrl ? (
                  <img src={entry.avatarUrl} alt="" />
                ) : (
                  entry.name.charAt(0).toUpperCase()
                )}
              </span>
              <article className="spectator-chat-message">
                <div className="spectator-chat-message-heading">
                  <strong>{entry.name}</strong>
                  <time
                    dateTime={entry.createdAt}
                    title={new Date(entry.createdAt).toLocaleString()}
                  >
                    {new Date(entry.createdAt).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                  {entry.editedAt && (
                    <span className="spectator-chat-edited">edited</span>
                  )}
                </div>
                {entry.content && <p>{entry.content}</p>}
                {entry.imageUrl && (
                  <img
                    src={entry.imageUrl}
                    alt={`Image shared by ${entry.name}`}
                    loading="lazy"
                  />
                )}
                {credentials && (
                  <div className="spectator-chat-admin-actions">
                    <button
                      type="button"
                      aria-label={`Remove message from ${entry.name}`}
                      onClick={() => void deleteMessage(entry)}
                      disabled={deletingMessageId !== null}
                    >
                      {deletingMessageId === entry.id ? "Removing…" : "Remove"}
                    </button>
                  </div>
                )}
              </article>
            </div>
          ))
        )}
      </div>
      {errorMessage && (
        <p className="message message-error" role="alert">
          {errorMessage}
        </p>
      )}
      {credentials && (
        <form
          className="spectator-chat-admin-compose"
          onSubmit={(event) => void submitAdminMessage(event)}
        >
          <label htmlFor="admin-chat-message">Send as tournament admin</label>
          <div className="spectator-chat-composer">
            <textarea
              id="admin-chat-message"
              aria-label="Write an admin chat message"
              maxLength={1000}
              rows={1}
              value={adminMessage}
              onChange={(event) => setAdminMessage(event.target.value)}
              placeholder="Message the viewers..."
            />
            <button
              className="spectator-chat-send"
              type="submit"
              aria-label={isPosting ? "Sending admin message" : "Send admin message"}
              disabled={isPosting || !adminMessage.trim()}
            >
              <span aria-hidden="true">{isPosting ? "…" : "↑"}</span>
            </button>
          </div>
        </form>
      )}
      <p className="spectator-chat-hint">
        {credentials
          ? "Admins can remove messages · Updates automatically"
          : "Read-only · Updates automatically"}
      </p>
    </section>
  );
}
