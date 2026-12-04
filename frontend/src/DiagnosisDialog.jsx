import { useEffect, useRef, useState } from "react";
import { requestAI } from "./aiApi.js";

export default function DiagnosisDialog({ container, token, eventLabels, onRestart, onClose }) {
  const dialogRef = useRef(null);
  const aiRequest = useRef(null);
  const [diagnosis, setDiagnosis] = useState(null);
  const [error, setError] = useState("");
  const [ai, setAI] = useState({ pending: false, result: null, error: "" });
  const [restart, setRestart] = useState(null);
  const [restarting, setRestarting] = useState(false);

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
    return () => {
      controller.abort();
      aiRequest.current?.abort();
    };
  }, [container.id, token]);

  async function analyzeWithAI() {
    const controller = new AbortController();
    aiRequest.current = controller;
    setAI({ pending: true, result: null, error: "" });
    setRestart(null);
    try {
      const result = await requestAI(`diagnosis/${encodeURIComponent(container.id)}`, token, controller.signal, "POST");
      if (!controller.signal.aborted) setAI({ pending: false, result, error: "" });
    } catch (requestError) {
      if (!controller.signal.aborted) setAI({ pending: false, result: null, error: requestError.message });
    }
  }

  async function approveRestart(proposal) {
    setRestarting(true);
    const controller = new AbortController();
    aiRequest.current = controller;
    try {
      const result = await requestAI(`restart/${encodeURIComponent(container.id)}`, token, controller.signal, "POST", {
        proposal_id: proposal.id,
      });
      if (!controller.signal.aborted) {
        setRestart({ result });
        onRestart();
      }
    } catch (requestError) {
      if (!controller.signal.aborted) setRestart({ error: requestError.message });
    } finally {
      if (!controller.signal.aborted) setRestarting(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="diagnosis-dialog panel" aria-labelledby="diagnosis-title"
      onCancel={(event) => { if (restarting) event.preventDefault(); }} onClose={onClose}>
      <header className="diagnosis-header">
        <div>
          <h2 id="diagnosis-title">Diagnóstico do container</h2>
          <p className="meta">{diagnosis?.container_name ?? container.name} · {diagnosis?.state ?? container.state}</p>
        </div>
        <form method="dialog">
          <button type="submit" className="view-btn" disabled={restarting}>Fechar</button>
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
          <section className="diagnosis-events ai-recommendation" aria-label="Análise com IA">
            <button type="button" className="view-btn" disabled={ai.pending || restarting} onClick={analyzeWithAI}>
              {ai.pending ? "Consultando a IA..." : "Analisar com IA"}
            </button>
            <p className="meta">Envia um resumo do diagnóstico ao provedor configurado.</p>
            {ai.error && <p className="error" role="alert">{ai.error}</p>}
            {ai.result && (
              <div className="card">
                <h3>Recomendação da IA</h3>
                <p className="meta">{ai.result.model}</p>
                <p>{ai.result.analysis}</p>
                {ai.result.proposal && !restart && (
                  <div className="card">
                    <h3>Reinício proposto</h3>
                    <p>O serviço <strong>{ai.result.proposal.container_name}</strong> pode ficar indisponível por alguns instantes.</p>
                    <button type="button" disabled={restarting} onClick={() => approveRestart(ai.result.proposal)}>
                      {restarting ? "Reiniciando..." : "Confirmar reinício"}
                    </button>
                  </div>
                )}
                {restart?.error && <p className="error" role="alert">{restart.error}</p>}
                {restart?.result && (
                  <div role="status">
                    <p>O Docker concluiu o reinício.</p>
                    <p className="meta">
                      {restart.result.health === "healthy"
                        ? "O health check confirmou que o container voltou saudável."
                        : "A recuperação ainda não foi confirmada. Acompanhe o estado no painel."}
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>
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
