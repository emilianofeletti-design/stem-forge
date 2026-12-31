import React, { useEffect } from 'react';
import {
  ArrowUpLeft,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { LoopbackPermissionState } from '../audio/remoteBackend';

interface LocalAccessGuideModalProps {
  isOpen: boolean;
  permissionState: LoopbackPermissionState;
  checking: boolean;
  onRequestPermissionAndConnect: () => void;
  onSwitchToBrowserEngine: () => void;
  onClose: () => void;
}

export const LocalAccessGuideModal: React.FC<LocalAccessGuideModalProps> = ({
  isOpen,
  permissionState,
  checking,
  onRequestPermissionAndConnect,
  onSwitchToBrowserEngine,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isDenied = permissionState === 'denied';
  const hostname =
    typeof window !== 'undefined' && window.location.hostname
      ? window.location.hostname
      : 'emilianofeletti-design.github.io';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lna-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-lg border border-[#14171D] bg-[#2D323B] text-[#EEF2F7] shadow-2xl">
        {/* DAW Dialog Titlebar */}
        <div className="flex items-center justify-between gap-3 border-b border-[#181B21] bg-[#242830] px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#34D399]" />
            <div>
              <h2
                id="lna-modal-title"
                className="text-xs font-semibold text-[#F8FAFC]"
              >
                {isDenied
                  ? 'Sblocca il collegamento al tuo PC'
                  : 'Consenti il collegamento al tuo PC'}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi finestra"
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/[0.1] bg-[#323844] text-[#CBD5E1] transition-colors hover:bg-[#434B59] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5">
          {!isDenied ? (
            <div className="flex flex-col gap-3.5">
              <p className="text-xs leading-relaxed text-[#D8DFE9]">
                Per usare il motore AI installato sul tuo computer, il browser chiede una
                conferma di sicurezza la prima volta.
              </p>

              <div className="rounded border border-[#10B981]/40 bg-[#1F232B] p-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#A7F3D0]">
                  <ArrowUpLeft className="h-4 w-4 shrink-0 text-[#34D399]" />
                  Cosa succede appena clicchi il pulsante qui sotto:
                </div>
                <ol className="mt-2.5 space-y-2 text-xs leading-relaxed text-[#D8DFE9]">
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#10B981]/20 font-mono text-[11px] font-semibold text-[#6EE7B7]">
                      1
                    </span>
                    <span>
                      In alto a sinistra comparirà un piccolo riquadro di Chrome/Edge con
                      scritto <strong>&quot;Accesso alla rete locale&quot;</strong> o{' '}
                      <strong>&quot;App sul dispositivo&quot;</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#10B981]/20 font-mono text-[11px] font-semibold text-[#6EE7B7]">
                      2
                    </span>
                    <span>
                      Clicca <strong>Consenti</strong>: il browser lo ricorderà per sempre e
                      la separazione partirà in automatico.
                    </span>
                  </li>
                </ol>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              <p className="text-xs leading-relaxed text-[#D8DFE9]">
                In precedenza questo permesso era stato bloccato su Chrome/Edge. Bastano
                <strong> 2 clic</strong> in alto per riattivarlo:
              </p>

              <div className="rounded border border-[#181B21] bg-[#1F232B] p-3.5">
                <div className="text-[11px] font-medium text-[#AEB6C2]">
                  Guarda in alto nella barra degli indirizzi del browser:
                </div>
                <div className="mt-2 flex items-center gap-2 rounded-full border border-white/[0.14] bg-[#2B3039] px-3 py-1.5">
                  <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-[#E85D2A] text-white ring-2 ring-[#E85D2A]/50">
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate font-mono text-xs text-[#E2E8F0]">
                    https://{hostname}
                  </span>
                </div>
                <ol className="mt-3 space-y-2 text-xs leading-relaxed text-[#D8DFE9]">
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#E85D2A]/25 font-mono text-[11px] font-semibold text-[#FDBA74]">
                      1
                    </span>
                    <span>
                      Clicca l&apos;icona con i <strong>cursori</strong> (evidenziata in
                      arancione qui sopra) proprio a sinistra dell&apos;indirizzo del sito.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#E85D2A]/25 font-mono text-[11px] font-semibold text-[#FDBA74]">
                      2
                    </span>
                    <span>
                      Attiva l&apos;interruttore{' '}
                      <strong>&quot;Accesso alla rete locale&quot;</strong> (oppure{' '}
                      <strong>&quot;App sul dispositivo&quot;</strong>) su{' '}
                      <strong className="text-[#6EE7B7]">Consenti</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#10B981]/20 font-mono text-[11px] font-semibold text-[#6EE7B7]">
                      3
                    </span>
                    <span>
                      Appena lo attivi, questa finestra si chiuderà da sola (oppure clicca{' '}
                      <strong>Ho attivato, collega ora</strong>).
                    </span>
                  </li>
                </ol>
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={onSwitchToBrowserEngine}
              className="inline-flex h-9 items-center justify-center rounded border border-white/[0.12] bg-[#363C47] px-3.5 text-xs font-medium text-[#E5EBF3] transition-colors hover:bg-[#464E5C] hover:text-white"
            >
              Usa motore nel browser
            </button>

            <button
              type="button"
              disabled={checking}
              onClick={onRequestPermissionAndConnect}
              className="inline-flex h-9 items-center justify-center gap-2 rounded bg-[#16A34A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#15803D] disabled:opacity-60"
            >
              {checking ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verifica connessione...
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  {isDenied ? 'Ho attivato, collega ora' : 'Consenti e Connetti'}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
