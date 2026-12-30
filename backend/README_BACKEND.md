# Motore AI Locale On-Demand per StemForge

Motore locale leggero (`FastAPI + python-audio-separator`) che gira esclusivamente sul tuo computer su `http://127.0.0.1:8000`. Nessun server cloud esterno, nessun avvio automatico all'accensione del PC e auto-spegnimento dopo 20 minuti di inattività.

## Installazione in 1 clic (consigliata)

1. Apri StemForge nel browser → seleziona **PC Locale (AI)**.
2. Clicca **Installa Windows (.bat)**, **Installa Mac (.command)** o **Installa Linux (.sh)** ed esegui il file con doppio clic (una sola volta).
   - Su Windows con GPU NVIDIA abilita automaticamente **CUDA**.
   - Su Windows con GPU integrata Intel / AMD configura automaticamente **DirectML (`onnxruntime-directml`)** per accelerare i modelli ONNX con fallback sicuro su CPU.
   - Registra il protocollo `stemforge://` nel solo profilo utente (nessun privilegio admin, nessun servizio all'avvio).
3. Quando torni su StemForge clicca **Avvia PC Locale**: il motore si avvia al volo e si spegne da solo 20 minuti dopo la chiusura del browser.

## Disinstallazione completa

Dall'interfaccia web clicca **PC Locale (AI) → Disinstalla** e avvia lo script scaricato (oppure esegui `disinstalla-stemforge.*` nella cartella installata): arresta il motore locale, rimuove il protocollo `stemforge://`, elimina l'ambiente Python isolato e cancella tutti i modelli AI scaricati.
