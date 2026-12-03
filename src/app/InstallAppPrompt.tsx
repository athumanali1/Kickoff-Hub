import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const INSTALL_PROMPT_STORAGE_KEY = "kickoff-hub-install-prompt-closed";

function hasClosedInstallPrompt(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_PROMPT_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function closeInstallPrompt(): void {
  try {
    window.localStorage.setItem(INSTALL_PROMPT_STORAGE_KEY, "true");
  } catch {
    // The prompt will still close for this page session.
  }
}

function isAppInstalled(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

function getInstallHelpText(): string {
  const isAppleMobile =
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return isAppleMobile
    ? "In Safari, tap Share, then choose Add to Home Screen."
    : "Open your browser menu and choose Install app or Add to Home screen.";
}

export default function InstallAppPrompt() {
  const [installEvent, setInstallEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (isAppInstalled() || hasClosedInstallPrompt()) return;

    const showTimer = window.setTimeout(() => setIsVisible(true), 1200);
    function handleBeforeInstallPrompt(event: Event) {
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
    }
    function handleAppInstalled() {
      closeInstallPrompt();
      setIsVisible(false);
      setInstallEvent(null);
    }

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
        setErrorMessage(
          error instanceof Error
            ? `The app could not finish setting up for installation: ${error.message}`
            : "The app could not finish setting up for installation.",
        );
      });
    }

    return () => {
      window.clearTimeout(showTimer);
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt,
      );
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  async function handleInstall() {
    setErrorMessage("");
    if (!installEvent) {
      if (showInstructions) {
        closeInstallPrompt();
        setIsVisible(false);
      } else {
        setShowInstructions(true);
      }
      return;
    }

    try {
      await installEvent.prompt();
      const { outcome } = await installEvent.userChoice;
      setInstallEvent(null);
      if (outcome === "accepted") {
        closeInstallPrompt();
        setIsVisible(false);
      } else {
        closeInstallPrompt();
        setIsVisible(false);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "The install prompt could not be opened. Try your browser menu.",
      );
    }
  }

  if (!isVisible || isAppInstalled()) return null;

  return (
    <aside className="install-app-prompt" aria-label="Install Kickoff Hub">
      <span className="install-app-icon" aria-hidden="true">KH</span>
      <div className="install-app-copy">
        <strong>Install Kickoff Hub</strong>
        <p>
          {showInstructions
            ? getInstallHelpText()
            : "Add it to your device for quick, app-like access to your tournaments."}
        </p>
        {errorMessage && (
          <p className="install-app-error" role="alert">{errorMessage}</p>
        )}
      </div>
      <div className="install-app-actions">
        <button
          className="button button-primary"
          type="button"
          onClick={() => void handleInstall()}
        >
          {installEvent
            ? "Install to Home Screen"
            : showInstructions
              ? "Got it"
              : "Install to Home Screen"}
        </button>
        <button
          className="button button-quiet"
          type="button"
          onClick={() => {
            closeInstallPrompt();
            setIsVisible(false);
          }}
        >
          Not now
        </button>
      </div>
    </aside>
  );
}
