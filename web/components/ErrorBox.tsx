"use client";
/** What the box shows (lib/errors.ts ErrorView and lib/fund-errors.ts FundErrorView both fit). */
export type BoxView = {
  kind: string;
  title: string;
  body: string;
  action: string;
  actionLabel: string;
  actionDisabled?: boolean;
  link?: { href: string; label: string; testId: string };
  detail?: string;
};

/** Solid black box, white text, one clear next action. `boxTestId` / `testId`: test ids of the box and its button. */
export default function ErrorBox({ view, onAction, busy, testId, boxTestId = "error-message" }: { view: BoxView; onAction: () => void; busy?: boolean; testId?: string; boxTestId?: string }) {
  return (
    <div className="err" data-testid={boxTestId} data-kind={view.kind}>
      <b>{view.title}</b>
      <span>{view.body}</span>
      {view.detail && <small className="errd">Details: {view.detail}</small>}
      <div className="act" style={{ marginTop: 12 }}>
        <button
          type="button"
          className="plain"
          data-testid={testId ?? "error-action"}
          data-action={view.action}
          disabled={view.actionDisabled || busy}
          aria-disabled={view.actionDisabled || busy ? "true" : undefined}
          onClick={onAction}
        >
          {view.actionLabel}
        </button>
        {view.link && (
          <a className="plain lnk" data-testid={view.link.testId} href={view.link.href} target="_blank" rel="noreferrer">
            {view.link.label}
          </a>
        )}
      </div>
    </div>
  );
}
