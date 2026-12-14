'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useAgentName } from './agent-names.ts';
import { STATUS_LABELS } from './format.ts';
import type { PostStatus } from './types.ts';

export function StatusBadge({ status }: { status: PostStatus }) {
  return (
    <span className="dash-badge" data-status={status}>
      {STATUS_LABELS[status]}
    </span>
  );
}

export function AuthorKindBadge({
  kind,
  clientId,
}: {
  kind: 'human' | 'agent';
  clientId?: string | null;
}) {
  const name = useAgentName(kind === 'agent' ? clientId : null);
  return (
    <span className="dash-badge" data-kind={kind} title={clientId ?? undefined}>
      {kind === 'agent' ? `AI${name ? `: ${name}` : ''}` : '人間'}
    </span>
  );
}

export function ErrorText({ error }: { error: string | null | undefined }) {
  return error ? (
    <p className="dash-error" role="alert">
      {error}
    </p>
  ) : null;
}

/** Modal <dialog>; closing with Escape calls onClose. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  dismissible = true,
}: {
  dismissible?: boolean;
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dash-dialog"
      onClose={onClose}
      onCancel={(e) => {
        if (!dismissible) e.preventDefault();
      }}
      aria-label={title}
    >
      <div>
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
