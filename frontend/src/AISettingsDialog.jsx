import { useEffect, useRef, useState } from "react";
import { requestAI } from "./aiApi.js";

const PROVIDERS = {
  openai: "OpenAI",
  anthropic: "Anthropic (Claude)",
  gemini: "Google Gemini",
};

export default function AISettingsDialog({ token, onClose }) {
  const dialogRef = useRef(null);
  const operation = useRef(null);
  const [settings, setSettings] = useState(null);
  const [provider, setProvider] = useState("openai");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState([]);
  const [busy, setBusy] = useState("opening");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
    const controller = new AbortController();

    requestAI("settings", token, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setSettings(data);
        const initial = data.active_provider ?? "openai";
        setProvider(initial);
        setModel(data.providers[initial]?.model ?? "");
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) setError(requestError.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy("");
      });

    return () => {
      controller.abort();
      operation.current?.abort();
    };
  }, [token]);

  const saved = settings?.providers[provider];
  const options = model && !models.some((option) => option.id === model)
    ? [{ id: model, label: model }, ...models]
    : models;

  function updateProvider(value) {
    setProvider(value);
    setApiKey("");
    setModels([]);
    setModel(settings.providers[value]?.model ?? "");
    setError("");
    setNotice("");
  }

  async function submit(save) {
    const controller = new AbortController();
    operation.current = controller;
    setBusy(save ? "saving" : "listing");
    setError("");
    setNotice("");
    const body = { provider, api_key: apiKey.trim() || null };
    try {
      if (save) {
        const data = await requestAI("settings", token, controller.signal, "PUT", { ...body, model });
        if (controller.signal.aborted) return;
        setSettings(data);
        setApiKey("");
        setNotice("Configuração salva. O modelo selecionado está ativo.");
      } else {
        const data = await requestAI("models", token, controller.signal, "POST", body);
        if (controller.signal.aborted) return;
        setModels(data);
        setModel((current) => data.some((option) => option.id === current) ? current : "");
        if (data.length === 0) setNotice("O provedor não retornou modelos compatíveis para esta chave.");
      }
    } catch (requestError) {
      if (!controller.signal.aborted) setError(requestError.message);
    } finally {
      if (!controller.signal.aborted) setBusy("");
    }
  }

  return (
    <dialog ref={dialogRef} className="diagnosis-dialog panel" aria-labelledby="ai-settings-title" onClose={onClose}>
      <header className="diagnosis-header">
        <div>
          <h2 id="ai-settings-title">Configurar IA</h2>
          {settings?.active_provider && (
            <p className="meta">
              Ativo · {PROVIDERS[settings.active_provider]} · {settings.providers[settings.active_provider]?.model}
            </p>
          )}
        </div>
        <form method="dialog"><button type="submit" className="view-btn">Fechar</button></form>
      </header>

      {busy === "opening" && <p role="status">Carregando configuração...</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="meta ai-notice" role="status">{notice}</p>}

      {settings && (
        <form className="ai-settings-form" onSubmit={(event) => { event.preventDefault(); submit(true); }}>
          <label htmlFor="ai-provider">Provedor</label>
          <select id="ai-provider" value={provider} disabled={Boolean(busy)} onChange={(event) => updateProvider(event.target.value)}>
            {Object.entries(PROVIDERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>

          <label htmlFor="ai-key">Chave de API do provedor</label>
          <input
            id="ai-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            disabled={Boolean(busy)}
            placeholder={saved?.has_key ? "Chave salva · digite apenas para trocar" : "Insira a chave de API"}
            onChange={(event) => {
              const value = event.target.value;
              setApiKey(value);
              setModels([]);
              setModel(value.trim() ? "" : saved?.model ?? "");
              setNotice("");
            }}
          />
          <button className="view-btn" type="button" disabled={Boolean(busy) || !(apiKey.trim() || saved?.has_key)} onClick={() => submit(false)}>
            {busy === "listing" ? "Buscando modelos..." : "Buscar modelos"}
          </button>

          <label htmlFor="ai-model">Modelo</label>
          <select id="ai-model" value={model} onChange={(event) => setModel(event.target.value)} disabled={Boolean(busy) || !options.length}>
            <option value="">{options.length ? "Selecione um modelo" : "Busque os modelos disponíveis"}</option>
            {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>

          <button type="submit" disabled={Boolean(busy) || !model}>{busy === "saving" ? "Salvando..." : "Salvar configuração"}</button>
        </form>
      )}
    </dialog>
  );
}
