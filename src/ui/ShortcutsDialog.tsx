import { useEffect, useRef } from 'preact/hooks';
import { SHORTCUT_GROUPS } from '../domain/shortcuts';
import { tooltipProps } from '../domain/tooltipPolicy';
import { CloseIcon } from './Icons';
import { useI18n } from './I18nContext';

interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
  onOpenHostPreferences?: () => void;
}

export function ShortcutsDialog({
  open,
  onClose,
  onOpenHostPreferences,
}: ShortcutsDialogProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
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
      className="sf-dialog sf-shortcuts-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="sf-shortcuts-heading"
      onClose={onClose}
    >
      <div className="sf-dialog-inner">
        <div className="sf-dialog-head">
          <h2 id="sf-shortcuts-heading">{t('shortcuts.heading')}</h2>
          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('shortcuts.closeLabel')}
            {...tooltipProps('icon-control', t('shortcuts.closeTitle'))}
            onClick={() => dialogRef.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="sf-dialog-body">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.titleKey} className="sf-settings-section">
              <h3>{t(group.titleKey)}</h3>
              <dl className="sf-shortcut-list">
                {group.items.map((item) => (
                  <div key={item.id} className="sf-shortcut-row">
                    <dt>
                      <kbd>{t(item.keyLabelKey)}</kbd>
                    </dt>
                    <dd>{t(item.descKey)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <p className="sf-settings-hint sf-shortcuts-host-note" data-testid="shortcuts-host-note">
            {t('shortcuts.hostNote')}
          </p>
        </div>

        <div className="sf-dialog-foot">
          <div className="sf-dialog-foot-left">
            {onOpenHostPreferences && (
              <button
                type="button"
                className="sf-btn-secondary"
                data-testid="btn-shortcuts-host-prefs"
                {...tooltipProps('labeled-extra', t('shortcuts.btnHostPrefsTitle'))}
                onClick={() => {
                  dialogRef.current?.close();
                  onOpenHostPreferences();
                }}
              >
                {t('shortcuts.btnHostPrefs')}
              </button>
            )}
          </div>
          <button
            type="button"
            className="sf-btn-primary"
            {...tooltipProps('labeled-plain')}
            onClick={() => dialogRef.current?.close()}
          >
            {t('shortcuts.btnClose')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
