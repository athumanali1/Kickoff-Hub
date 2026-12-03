import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  disableBrowserPushNotifications,
  enableBrowserPushNotifications,
  hasBrowserPushSubscription,
  loginViewerAccount,
  logoutViewerAccount,
  removeViewerAvatar,
  registerViewerAccount,
  uploadViewerAvatar,
  ACCOUNT_SESSION_CHANNEL,
  type ViewerAccount,
} from "../data/SharedTournamentApi";

function ProfileAvatarControl({
  account,
  disabled,
  onChange,
  onRemove,
}: {
  account: ViewerAccount;
  disabled: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemove: () => void;
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const controlRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isMenuOpen) return;

    function handlePointerDown(event: PointerEvent) {
      if (!controlRef.current?.contains(event.target as Node)) {
        setIsMenuOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsMenuOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMenuOpen]);

  return (
    <div className="viewer-account-photo-control" ref={controlRef}>
      <button
        ref={triggerRef}
        className="viewer-account-avatar-trigger"
        type="button"
        aria-label="Profile photo options"
        aria-expanded={isMenuOpen}
        disabled={disabled}
        onClick={() => setIsMenuOpen((current) => !current)}
      >
        <span className="viewer-account-avatar" aria-hidden="true">
          {account.avatarUrl ? (
            <img
              key={account.username.toLowerCase()}
              src={account.avatarUrl}
              alt=""
            />
          ) : (
            account.username.charAt(0).toUpperCase()
          )}
        </span>
        <span className="viewer-account-photo-camera" aria-hidden="true">+</span>
      </button>
      {isMenuOpen && (
        <div
          className="viewer-account-photo-menu"
          role="group"
          aria-label="Profile photo options"
        >
          <button
            type="button"
            onClick={() => {
              setIsMenuOpen(false);
              fileInputRef.current?.click();
            }}
            disabled={disabled}
          >
            {account.avatarUrl ? "Change photo" : "Add photo"}
          </button>
          {account.avatarUrl && (
            <button
              type="button"
              onClick={() => {
                setIsMenuOpen(false);
                onRemove();
              }}
              disabled={disabled}
            >
              Remove photo
            </button>
          )}
        </div>
      )}
      <input
        ref={fileInputRef}
        className="viewer-account-photo-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label={account.avatarUrl ? "Change profile photo" : "Add profile photo"}
        aria-hidden="true"
        tabIndex={-1}
        disabled={disabled}
        onChange={(event) => {
          setIsMenuOpen(false);
          onChange(event);
        }}
      />
    </div>
  );
}

function readImageAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Could not read the selected image."));
        return;
      }
      const separator = reader.result.indexOf(",");
      if (separator < 0) {
        reject(new Error("Could not read the selected image."));
        return;
      }
      resolve(reader.result.slice(separator + 1));
    };
    reader.onerror = () => reject(new Error("Could not read the selected image."));
    reader.readAsDataURL(file);
  });
}

export default function AccountAccess({
  account,
  isLoading,
  onAccountChange,
  titlePrefix = "Account",
  compactSignedIn = false,
}: {
  account: ViewerAccount | null;
  isLoading: boolean;
  onAccountChange: (account: ViewerAccount | null) => void;
  titlePrefix?: string;
  compactSignedIn?: boolean;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPhotoBusy, setIsPhotoBusy] = useState(false);
  const [isPushEnabled, setIsPushEnabled] = useState(false);
  const [isPushSupported, setIsPushSupported] = useState(false);
  const [isPushBusy, setIsPushBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const supported =
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    setIsPushSupported(supported);
    if (!account) {
      setIsPushEnabled(false);
      return () => {
        active = false;
      };
    }
    hasBrowserPushSubscription()
      .then((enabled) => {
        if (active) setIsPushEnabled(enabled);
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error ? error.message : "Could not check notification settings.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [account?.username]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage("");
    setStatusMessage("");
    setIsSubmitting(true);
    try {
      const signedInAccount =
        mode === "register"
          ? await registerViewerAccount(username, password)
          : await loginViewerAccount(username, password);
      onAccountChange(signedInAccount);
      notifyAccountSessionChanged();
      setPassword("");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not sign in to your account.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleLogout() {
    setErrorMessage("");
    setStatusMessage("");
    setIsSubmitting(true);
    try {
      await logoutViewerAccount();
      onAccountChange(null);
      notifyAccountSessionChanged();
    } catch (error) {
      setErrorMessage(
        error instanceof TypeError
          ? "The server could not be reached, so you are still signed in. Reconnect and try signing out again."
          : error instanceof Error
            ? error.message
            : "Could not sign out of your account.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  function notifyAccountSessionChanged() {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(ACCOUNT_SESSION_CHANNEL);
    channel.postMessage("changed");
    channel.close();
  }

  async function handlePushToggle() {
    setErrorMessage("");
    setStatusMessage("");
    setIsPushBusy(true);
    try {
      if (isPushEnabled) {
        await disableBrowserPushNotifications();
        setIsPushEnabled(false);
      } else {
        await enableBrowserPushNotifications();
        setIsPushEnabled(true);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not update browser notifications.",
      );
    } finally {
      setIsPushBusy(false);
    }
  }

  async function handleAvatarChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !account) return;
    setErrorMessage("");
    setStatusMessage("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setErrorMessage("Choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrorMessage("Profile photos must be 5 MB or smaller.");
      return;
    }

    setIsPhotoBusy(true);
    try {
      const data = await readImageAsBase64(file);
      const result = await uploadViewerAvatar({ mimeType: file.type, data });
      onAccountChange(result.account);
      setStatusMessage(result.warning ?? "Profile photo updated.");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not update your profile photo.",
      );
    } finally {
      setIsPhotoBusy(false);
    }
  }

  async function handleAvatarRemove() {
    setErrorMessage("");
    setStatusMessage("");
    setIsPhotoBusy(true);
    try {
      const result = await removeViewerAvatar();
      onAccountChange(result.account);
      setStatusMessage(result.warning ?? "");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not remove your profile photo.",
      );
    } finally {
      setIsPhotoBusy(false);
    }
  }

  return (
    <section
      className={`panel viewer-account-panel${compactSignedIn && account ? " viewer-account-panel-compact" : ""}`}
      aria-labelledby={compactSignedIn && account ? undefined : "account-access-title"}
      aria-label={compactSignedIn && account ? `${titlePrefix} account` : undefined}
    >
      {!(compactSignedIn && account) && (
        <div className="section-heading">
          <div>
            <p className="eyebrow">{titlePrefix}</p>
            <h2 id="account-access-title">
              {account ? "Your account" : mode === "register" ? "Create an account" : "Sign in"}
            </h2>
          </div>
          {account && <span className="team-count">Online</span>}
        </div>
      )}
      {isLoading ? (
        <p className="form-hint" role="status">Checking your account…</p>
      ) : account ? (
        compactSignedIn ? (
          <div className="viewer-account-compact-row">
            <div className="viewer-account-compact-identity">
              <ProfileAvatarControl
                account={account}
                disabled={isSubmitting || isPhotoBusy}
                onChange={(event) => void handleAvatarChange(event)}
                onRemove={() => void handleAvatarRemove()}
              />
              <div>
                <strong>{account.username}</strong>
                <span className="viewer-account-compact-status">
                  <span aria-hidden="true" />
                  Online
                </span>
              </div>
            </div>
            <div className="viewer-account-compact-actions">
              {isPushSupported && (
              <button
                className="button button-secondary viewer-account-compact-notifications"
                type="button"
                title={isPushEnabled ? "Disable browser notifications" : "Enable browser notifications"}
                aria-label={isPushEnabled ? "Disable browser notifications" : "Enable browser notifications"}
                aria-pressed={isPushEnabled}
                onClick={() => void handlePushToggle()}
                disabled={isPushBusy}
              >
                <span aria-hidden="true">🔔</span>
                {isPushBusy ? "Updating…" : isPushEnabled ? "Alerts on" : "Enable alerts"}
              </button>
              )}
              <button
                className="button button-quiet viewer-account-compact-signout"
                type="button"
                onClick={() => void handleLogout()}
                disabled={isSubmitting || isPhotoBusy}
              >
                {isSubmitting ? "Signing out…" : isPhotoBusy ? "Please wait…" : "Sign out"}
              </button>
            </div>
          </div>
        ) : (
          <div className="viewer-account-signed-in">
            <div className="viewer-account-full-identity">
              <ProfileAvatarControl
                account={account}
                disabled={isSubmitting || isPhotoBusy}
                onChange={(event) => void handleAvatarChange(event)}
                onRemove={() => void handleAvatarRemove()}
              />
              <p><strong>{account.username}</strong></p>
            </div>
            {isPushSupported ? (
              <div>
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => void handlePushToggle()}
                  disabled={isPushBusy}
                >
                  {isPushBusy
                    ? "Updating…"
                    : isPushEnabled
                      ? "Disable alerts"
                      : "Enable alerts"}
                </button>
                <p className="form-hint">Team tournament alerts.</p>
              </div>
            ) : (
              <p className="form-hint">
                This browser does not support push notifications.
              </p>
            )}
            <button
              className="button button-secondary"
              type="button"
              onClick={() => void handleLogout()}
              disabled={isSubmitting || isPhotoBusy}
            >
              {isSubmitting ? "Signing out…" : isPhotoBusy ? "Please wait…" : "Sign out"}
            </button>
          </div>
        )
      ) : (
        <>
          <div className="viewer-account-mode" aria-label="Account action">
            <button
              className={mode === "login" ? "button button-primary" : "button button-secondary"}
              type="button"
              aria-pressed={mode === "login"}
              onClick={() => {
                setMode("login");
                setErrorMessage("");
              }}
            >
              Sign in
            </button>
            <button
              className={mode === "register" ? "button button-primary" : "button button-secondary"}
              type="button"
              aria-pressed={mode === "register"}
              onClick={() => {
                setMode("register");
                setErrorMessage("");
              }}
            >
              Create account
            </button>
          </div>
          <form className="viewer-account-form" onSubmit={(event) => void handleSubmit(event)}>
            <label>
              Username
              <input
                autoComplete="username"
                minLength={3}
                maxLength={24}
                pattern="[A-Za-z0-9_]+"
                required
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </label>
            <label>
              Password
              <input
                autoComplete={mode === "register" ? "new-password" : "current-password"}
                type="password"
                minLength={mode === "register" ? 6 : undefined}
                maxLength={128}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {mode === "register" && (
              <p className="form-hint">
                Use 3–24 letters, numbers, or underscores for your username. Passwords need at
                least 6 characters; any characters are allowed.
              </p>
            )}
            {errorMessage && (
              <p className="message message-error" role="alert">{errorMessage}</p>
            )}
            <button
              className="button button-primary"
              type="submit"
              disabled={isSubmitting}
            >
              {isSubmitting
                ? "Please wait…"
                : mode === "register"
                  ? "Create account"
                  : "Sign in"}
            </button>
          </form>
        </>
      )}
      {!isLoading && account && errorMessage && (
        <p className="message message-error" role="alert">{errorMessage}</p>
      )}
      {!isLoading && account && statusMessage && (
        <p className="form-hint" role="status">{statusMessage}</p>
      )}
    </section>
  );
}
