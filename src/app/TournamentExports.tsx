function getSafeFilenamePart(value: string): string {
  return (
    value
      .trim()
      .replace(/[^a-z0-9_-]+/gi, "-")
      .replace(/^-+|-+$/g, "") || "tournament"
  );
}

export default function TournamentExports({
  tournamentName,
  reportName,
}: {
  tournamentName: string;
  reportName: "Fixtures" | "Standings";
}) {
  function printReport() {
    const previousTitle = document.title;
    document.title = `${getSafeFilenamePart(tournamentName)}-${reportName.toLowerCase()}`;
    window.addEventListener(
      "afterprint",
      () => {
        document.title = previousTitle;
      },
      { once: true },
    );
    window.print();
  }

  return (
    <div className="export-actions" role="group" aria-label={`${reportName} print options`}>
      <button
        className="button button-secondary"
        type="button"
        onClick={printReport}
        title="Choose Save as PDF in the print dialog to download a PDF."
      >
        Print / Save as PDF
      </button>
    </div>
  );
}
