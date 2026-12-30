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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg rounded-xl border border-white/[0.12] bg-[#14171C] p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#10B981]/15 text-[#34D399]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="lna-modal-title"
                className="text-base font-semibold text-[#F8FAFC]"
              >
                {isDenied
                  ? 'Sblocca il collegamento al tuo PC'
                  : 'Consenti il collegamento al tuo PC'}
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Richiesta di sicurezza del browser (una sola volta)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi finestra"
            className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        {!isDenied ? (
          <div className="mt-5 flex flex-col gap-4">
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              Per usare il motore AI installato sul tuo computer, il browser chiede una
              conferma di sicurezza la prima volta.
            </p>

            <div className="rounded-lg border border-[#10B981]/30 bg-[#0D0F12] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#A7F3D0]">
                <ArrowUpLeft className="h-4 w-4 shrink-0 text-[#34D399]" />
                Cosa succede appena clicchi il pulsante qui sotto:
              </div>
              <ol className="mt-2.5 space-y-2 text-xs leading-relaxed text-[#CBD5E1]">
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
          <div className="mt-5 flex flex-col gap-4">
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              In precedenza questo permesso era stato bloccato su Chrome/Edge. Bastano
              <strong> 2 clic</strong> in alto per riattivarlo:
            </p>

            {/* Visual mini mockup of Chrome's address bar showing exact button to click */}
            <div className="rounded-lg border border-white/[0.1] bg-[#0D0F12] p-3.5">
              <div className="text-[11px] font-medium text-[#94A3B8]">
                Guarda in alto nella barra degli indirizzi del browser:
              </div>
              <div className="mt-2 flex items-center gap-2 rounded-full border border-white/[0.12] bg-[#1A1F27] px-3 py-1.5">
                <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-[#E85D2A] text-white ring-2 ring-[#E85D2A]/50">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </span>
                <span className="truncate font-mono text-xs text-[#CBD5E1]">
                  https://{hostname}
                </span>
              </div>
              <ol className="mt-3 space-y-2 text-xs leading-relaxed text-[#CBD5E1]">
                <li className="flex items-start gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#E85D2A]/20 font-mono text-[11px] font-semibold text-[#FDBA74]">
                    1
                  </span>
                  <span>
                    Clicca l&apos;icona con i <strong>cursori</strong> (evidenziata in
                    arancione qui sopra) proprio a sinistra dell&apos;indirizzo del sito.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#E85D2A]/20 font-mono text-[11px] font-semibold text-[#FDBA74]">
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
        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            onClick={onSwitchToBrowserEngine}
            className="inline-flex h-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#181C22] px-3.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white"
          >
            Usa motore nel browser (solo browser)
          </button>

          <button
            type="button"
            disabled={checking}
            onClick={onRequestPermissionAndConnect}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#10B981] px-4 text-xs font-semibold text-[#062016] transition-colors hover:bg-[#34D399] disabled:opacity-60"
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
  );
};
