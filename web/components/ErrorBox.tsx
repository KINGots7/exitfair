"use client";
import type { ErrorView } from "@/lib/errors";

/** Solid black box, white text, one clear next action. */
export default function ErrorBox({ view, onAction, busy, testId }: { view: ErrorView; onAction: () => void; busy?: boolean; testId?: string }) {
  return (
    <div className="err" data-testid="error-message" data-kind={view.kind}>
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
