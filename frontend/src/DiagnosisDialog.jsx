import { useEffect, useRef, useState } from "react";

export default function DiagnosisDialog({ container, token, eventLabels, onClose }) {
  const dialogRef = useRef(null);
  const [diagnosis, setDiagnosis] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadDiagnosis() {
      try {
        const headers = token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {};
        const response = await fetch(`/api/containers/${encodeURIComponent(container.id)}/diagnosis`, {
          headers,
          signal: controller.signal,
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          throw new Error(payload.detail || "Não foi possível analisar o container.");
        }
        const result = await response.json();
        if (!controller.signal.aborted) setDiagnosis(result);
      } catch (requestError) {
        if (!controller.signal.aborted) setError(requestError.message);
      }
    }

    loadDiagnosis();
    return () => controller.abort();
  }, [container.id, token]);

  return (
    <dialog ref={dialogRef} className="diagnosis-dialog panel" aria-labelledby="diagnosis-title" onClose={onClose}>
      <header className="diagnosis-header">
        <div>
          <h2 id="diagnosis-title">Diagnóstico do container</h2>
          <p className="meta">{diagnosis?.container_name ?? container.name} · {diagnosis?.state ?? container.state}</p>
        </div>
        <form method="dialog">
          <button type="submit" className="view-btn">Fechar</button>
        </form>
      </header>
      {!diagnosis && !error && <p role="status">Analisando o estado, os logs e os eventos do container...</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {diagnosis && (
        <>
          {diagnosis.findings.length > 0 ? (
            <ul className="diagnosis-findings">
              {diagnosis.findings.map((finding) => (
                <li key={finding.title} className="card">
                  <h3>{finding.title}</h3>
                  <p>{finding.evidence}</p>
                  <p><strong>Próximo passo</strong> {finding.recommendation}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p>Nenhuma causa identificada. Confira os eventos e se o estado atual é esperado para esse serviço.</p>
          )}
          {!diagnosis.logs_available && <p className="meta">Sem saída recente do container disponível para análise.</p>}
          <section className="diagnosis-events" aria-label="Eventos recentes">
            <h3>Eventos recentes</h3>
            {diagnosis.recent_events.length > 0 ? (
              <ul>
                {diagnosis.recent_events.map((event, index) => (
                  <li key={`${event.timestamp}:${index}`}>
                    <time dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleString("pt-BR")}</time>
                    {" · "}{event.source === "manual" ? `Ação manual · ${event.event.toUpperCase()}` : eventLabels[event.event] ?? event.event}
                  </li>
                ))}
              </ul>
            ) : <p className="meta">Sem eventos registrados para esta instância.</p>}
          </section>
        </>
      )}
    </dialog>
  );
}
