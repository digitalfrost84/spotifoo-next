import { useEffect, useId, useRef } from 'preact/hooks';
import { tooltipProps } from '../domain/tooltipPolicy';
import { CloseIcon } from './Icons';
import { useI18n } from './I18nContext';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  confirmTestId?: string;
  cancelTestId?: string;
  dialogTestId?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Accessible native `<dialog>` confirmation prompt for irreversible/destructive
 * actions: explicit verb buttons (never Yes/No) with the
 * safe Cancel action focused by default.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  detail,
  confirmLabel,
  cancelLabel,
  danger = true,
  confirmTestId,
  cancelTestId,
  dialogTestId,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const effectiveCancelLabel = cancelLabel ?? t('confirm.cancel');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmedRef = useRef(false);
  const headingId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      confirmedRef.current = false;
      dialog.showModal();
      cancelBtnRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Light-dismiss fallback when closedby is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const handleBackdropClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        dialog.close();
      }
    };

    dialog.addEventListener('click', handleBackdropClick);
    return () => dialog.removeEventListener('click', handleBackdropClick);
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="sf-dialog sf-confirm-dialog"
      data-testid={dialogTestId}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={headingId}
      aria-describedby={bodyId}
      onClose={() => {
        if (confirmedRef.current) {
          confirmedRef.current = false;
          return;
        }
        onCancel();
      }}
    >
      <div className="sf-dialog-inner">
        <div className="sf-dialog-head">
          <h2 id={headingId}>{title}</h2>
          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('confirm.closeDialog')}
            {...tooltipProps('icon-control', t('confirm.cancelEsc'))}
            onClick={() => dialogRef.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>

        <div id={bodyId} className="sf-dialog-body sf-confirm-body">
          <p className="sf-confirm-message">{message}</p>
          {detail && <p className="sf-confirm-detail">{detail}</p>}
        </div>

        <div className="sf-dialog-foot sf-confirm-foot">
          <button
            ref={cancelBtnRef}
            type="button"
            className="sf-btn-secondary"
            data-testid={cancelTestId}
            {...tooltipProps('labeled-plain')}
            onClick={() => dialogRef.current?.close()}
          >
            {effectiveCancelLabel}
          </button>
          <button
            type="button"
            className={danger ? 'sf-btn-danger' : 'sf-btn-primary'}
            data-testid={confirmTestId}
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              confirmedRef.current = true;
              dialogRef.current?.close();
              onConfirm();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
