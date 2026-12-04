import { useEffect, useMemo, useRef, useState } from "react";
import HostResources from "./HostResources.jsx";
import DiagnosisDialog from "./DiagnosisDialog.jsx";
import AISettingsDialog from "./AISettingsDialog.jsx";

const REFRESH_INTERVAL_MS = 10000;
const TOKEN_KEY = "docker_monitor_token";
const DOCKER_EVENT_LABELS = {
  create: "Container criado",
  destroy: "Container removido",
  start: "Container iniciado",
  stop: "Container parado",
  restart: "Reinício registrado",
  die: "Processo encerrado",
  oom: "Falta de memória",
  "health_status: healthy": "Health check saudável",
  "health_status: unhealthy": "Health check falhou",
};

function inferProjectName(containerName) {
  const parts = containerName.split("-");
  if (parts.length >= 3 && /^\d+$/.test(parts[parts.length - 1])) {
    return parts.slice(0, -2).join("-");
  }
  if (parts.length >= 2) {
    return parts.slice(0, -1).join("-");
  }
  return containerName;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5v14l11-7-11-7z" fill="currentColor" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
    </svg>
  );
}

function RestartIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 5a7 7 0 1 1-6.4 4.2 1 1 0 1 1 1.82.84A5 5 0 1 0 12 7h-1.59l1.3 1.29a1 1 0 1 1-1.42 1.42L6.59 6l3.7-3.71a1 1 0 0 1 1.42 1.42L10.41 5H12z"
        fill="currentColor"
      />
    </svg>
  );
}

function GridIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z"
        fill="currentColor"
      />
    </svg>
  );
}

function ListIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 6h14v2H5V6zm0 5h14v2H5v-2zm0 5h14v2H5v-2z" fill="currentColor" />
    </svg>
  );
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR");
}

function getStateClass(state) {
  if (state === "running") return "state running";
  if (state === "exited") return "state exited";
  return "state unknown";
}

function getContainerIssue(container) {
  if (container.state === "restarting") return "Reiniciando";
  if (container.oom_killed) return "Encerrado por falta de memória";
  if (container.state === "dead") return "Estado dead";
  if (container.state === "exited" && Number.isInteger(container.exit_code) && container.exit_code !== 0) {
    return `Saída com código ${container.exit_code}`;
  }
  if (container.health === "unhealthy") {
    return container.state === "running" ? "Health check falhou" : "Último health check falhou";
  }
  return "";
}

function ContainerDiagnostics({ container }) {
  const issue = getContainerIssue(container);
  return (
    <>
      {issue && <p className="diagnostic">{issue}</p>}
      {container.state === "running" && (
        <p className="meta">
          <strong>Health check:</strong>{" "}
          {{ healthy: "Saudável", starting: "Iniciando", unhealthy: "Falhou" }[container.health] ?? "Sem dados"}
        </p>
      )}
      {Number.isInteger(container.restart_count) && (
        <p className="meta"><strong>Reinícios:</strong> {container.restart_count}</p>
      )}
    </>
  );
}

function getAuthHeaders(token) {
  const normalized = (token || "").trim();
  if (!normalized) return {};
  return { Authorization: `Bearer ${normalized}` };
}

function TimelineEntries({ containerId, token, revision }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "50" });
    if (containerId) params.set("container_id", containerId);
    let timer;

    async function refresh() {
      try {
        const response = await fetch(`/api/timeline?${params}`, {
          headers: getAuthHeaders(token),
          signal: controller.signal,
        });
        if (response.status === 401) {
          if (!controller.signal.aborted) setResult(null);
          throw new Error("Confira o token da API para acessar a linha do tempo.");
        }
        if (!response.ok) throw new Error(`Falha ao carregar a linha do tempo (${response.status})`);
        const payload = await response.json();
        if (!controller.signal.aborted) {
          setResult({ token, payload });
          setError("");
        }
      } catch (requestError) {
        if (!controller.signal.aborted) setError(requestError.message);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, REFRESH_INTERVAL_MS);
      }
    }

    refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [containerId, token, revision]);

  const timeline = result?.token === token ? result.payload : null;
  return (
    <>
      {error && <p className="error" role="status">{error}</p>}
      {!timeline && !error && <p className="meta">Carregando eventos...</p>}
      {timeline?.collector_status === "starting" && <p className="meta">Iniciando a coleta de eventos do Docker...</p>}
      {timeline?.collector_status === "unavailable" && (
        <p className="error" role="status">Coleta do Docker indisponível. O histórico salvo continua acessível.</p>
      )}
      {timeline?.entries.length === 0 && <p className="meta">Nenhum registro encontrado.</p>}
      {timeline?.entries.length > 0 && (
        <ol className="history-list">
          {timeline.entries.map((entry) => (
            <li key={entry.id} className="history-item">
              <p>
                <strong>{entry.source === "manual" ? entry.event.toUpperCase() : DOCKER_EVENT_LABELS[entry.event] ?? entry.event}</strong>
                {" · "}{entry.container_name}
              </p>
              <p className="meta">
                <time dateTime={entry.timestamp}>{formatDate(entry.timestamp)}</time>
                {" · "}{entry.source === "manual" ? (entry.success ? "Ação manual concluída" : "Ação manual falhou") : "Evento do Docker"}
                {" · "}{entry.container_id.slice(0, 12)}
              </p>
              {entry.message && <p className="meta">{entry.message}</p>}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export default function App() {
  const [containers, setContainers] = useState([]);
  const [timelineContainer, setTimelineContainer] = useState(null);
  const [diagnosisContainer, setDiagnosisContainer] = useState(null);
  const [showAISettings, setShowAISettings] = useState(false);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const timelineHeading = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [search, setSearch] = useState("");
  const [showStopped, setShowStopped] = useState(true);
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [viewMode, setViewMode] = useState("grid");
  const [expandedGroups, setExpandedGroups] = useState({});
  const [lastSync, setLastSync] = useState("");
  const [token, setToken] = useState(() => window.localStorage.getItem(TOKEN_KEY) || "");
  const [editingToken, setEditingToken] = useState(!token);
  const [tokenDraft, setTokenDraft] = useState("");

  const inventory = useMemo(() => containers.filter(
    (container) => showStopped || container.state === "running",
  ), [containers, showStopped]);
  const runningCount = inventory.filter((container) => container.state === "running").length;
  const attentionCount = inventory.filter(getContainerIssue).length;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return inventory.filter((container) => {
      if (onlyAttention && !getContainerIssue(container)) return false;
      if (!term) return true;
      return (
        container.name.toLowerCase().includes(term) ||
        container.image.toLowerCase().includes(term) ||
        container.short_id.toLowerCase().includes(term) ||
        (container.project || inferProjectName(container.name)).toLowerCase().includes(term) ||
        (container.service || "").toLowerCase().includes(term)
      );
    });
  }, [inventory, search, onlyAttention]);

  const grouped = useMemo(() => {
    const groupsMap = new Map();
    for (const container of filtered) {
      const groupName = container.project || inferProjectName(container.name);
      if (!groupsMap.has(groupName)) {
        groupsMap.set(groupName, []);
      }
      groupsMap.get(groupName).push(container);
    }

    return Array.from(groupsMap.entries())
      .map(([name, items]) => {
        const running = items.filter((item) => item.state === "running").length;
        const total = items.length;
        const attention = items.filter(getContainerIssue).length;
        const starting = items.some((item) => item.health === "starting");
        const health = running === 0 ? "down" : running < total || attention || starting ? "warn" : "ok";
        return { name, items, running, total, attention, health };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [filtered]);

  useEffect(() => {
    setExpandedGroups((current) => {
      const next = { ...current };
      for (const group of grouped) {
        if (!(group.name in next)) {
          next[group.name] = true;
        }
      }
      return next;
    });
  }, [grouped]);

  function saveToken(event) {
    event.preventDefault();
    const nextToken = tokenDraft.trim();
    if (!nextToken) return;
    setToken(nextToken);
    window.localStorage.setItem(TOKEN_KEY, nextToken);
    setTokenDraft("");
    setEditingToken(false);
  }

  async function fetchContainers(showSpinner = false, currentToken = token) {
    if (showSpinner) setLoading(true);

    try {
      const response = await fetch(`/api/containers?show_stopped=${showStopped}`, {
        headers: getAuthHeaders(currentToken),
      });
      if (response.status === 401) {
        throw new Error("Token invalido ou expirado. Confira o token da API.");
      }
      if (!response.ok) throw new Error(`Falha ao carregar containers (${response.status})`);

      setContainers(await response.json());
      setError("");
      setLastSync(new Date().toLocaleTimeString("pt-BR"));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }

  async function runAction(container, action) {
    setBusyId(`${container.id}:${action}`);

    try {
      const response = await fetch(`/api/containers/${container.id}/${action}`, {
        method: "POST",
        headers: getAuthHeaders(token),
      });

      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail || `Falha ao executar acao (${response.status})`);
      }

      await fetchContainers(false);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
      setRefreshRevision((current) => current + 1);
    }
  }

  useEffect(() => {
    fetchContainers(true);
  }, [showStopped, token]);

  function toggleGroup(groupName) {
    setExpandedGroups((current) => ({
      ...current,
      [groupName]: !current[groupName],
    }));
  }

  function renderActions(container, isRunning) {
    return (
      <div className="actions">
        <button
          type="button"
          className="icon-btn start"
          title="Start"
          aria-label={`Start ${container.name}`}
          disabled={isRunning || busyId === `${container.id}:start`}
          onClick={() => runAction(container, "start")}
        >
          <PlayIcon />
        </button>
        <button
          type="button"
          className="icon-btn stop"
          title="Stop"
          aria-label={`Stop ${container.name}`}
          disabled={!isRunning || busyId === `${container.id}:stop`}
          onClick={() => runAction(container, "stop")}
        >
          <StopIcon />
        </button>
        <button
          type="button"
          className="icon-btn restart"
          title="Restart"
          aria-label={`Restart ${container.name}`}
          disabled={busyId === `${container.id}:restart`}
          onClick={() => runAction(container, "restart")}
        >
          <RestartIcon />
        </button>
        <button
          type="button"
          className="view-btn timeline-btn"
          aria-label={`Ver eventos de ${container.name}`}
          onClick={() => {
            setTimelineContainer({ id: container.id, name: container.name });
            timelineHeading.current?.focus();
          }}
        >
          Eventos
        </button>
        <button
          type="button"
          className="view-btn timeline-btn"
          aria-label={`Analisar ${container.name}`}
          onClick={() => setDiagnosisContainer(container)}
        >
          Analisar
        </button>
      </div>
    );
  }

  useEffect(() => {
    const timer = window.setInterval(() => {
      fetchContainers(false);
    }, REFRESH_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [showStopped, token]);

  return (
    <main className="page">
      <section className="panel">
        <header className="topbar">
          <div>
            <h1>Docker Monitor</h1>
            <p>Monitoramento e controle operacional dos servicos Docker</p>
          </div>
          <div className="topbar-actions">
            <button type="button" className="view-btn" onClick={() => setShowAISettings(true)}>Configurar IA</button>
            <button
              type="button"
              className={viewMode === "grid" ? "view-btn active" : "view-btn"}
              onClick={() => setViewMode("grid")}
              title="Visualizacao em grade"
            >
              <GridIcon />
              <span>Grade</span>
            </button>
            <button
              type="button"
              className={viewMode === "list" ? "view-btn active" : "view-btn"}
              onClick={() => setViewMode("list")}
              title="Visualizacao em lista"
            >
              <ListIcon />
              <span>Lista</span>
            </button>
            <button type="button" onClick={() => {
              fetchContainers(true);
              setRefreshRevision((current) => current + 1);
            }}>Atualizar agora</button>
          </div>
        </header>

        <section className="auth-row">
          {editingToken ? (
            <form className="token-controls" onSubmit={saveToken}>
              <input
                type="password"
                aria-label="Token Bearer da API"
                placeholder="Token Bearer da API"
                value={tokenDraft}
                onChange={(event) => setTokenDraft(event.target.value)}
                required
              />
              <button type="submit" disabled={!tokenDraft.trim()}>Salvar token</button>
              {token && (
                <button type="button" className="view-btn" onClick={() => {
                  setTokenDraft("");
                  setEditingToken(false);
                }}>Cancelar</button>
              )}
            </form>
          ) : (
            <div className="token-controls">
              <span className="meta">Token da VPS salvo neste navegador</span>
              <button type="button" className="view-btn" onClick={() => setEditingToken(true)}>
                Trocar token
              </button>
            </div>
          )}
          <span>Ultima sincronizacao: {lastSync || "-"}</span>
        </section>

        <HostResources token={token} revision={refreshRevision} />

        <section className="filters">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por nome, projeto, serviço, imagem ou ID"
            aria-label="Buscar containers"
          />

          <label>
            <input
              type="checkbox"
              checked={showStopped}
              onChange={(event) => setShowStopped(event.target.checked)}
            />
            Exibir containers parados
          </label>
        </section>

        {error && <p className="error">{error}</p>}

        {loading ? (
          <p>Carregando dados...</p>
        ) : (
          <>
            <section className="overview" aria-label="Resumo dos containers">
              <span><strong>{inventory.length}</strong> containers</span>
              <span><strong>{runningCount}</strong> em execução</span>
              <button
                type="button"
                className={onlyAttention ? "view-btn active" : "view-btn"}
                aria-pressed={onlyAttention}
                onClick={() => setOnlyAttention((current) => !current)}
              >
                {attentionCount} {attentionCount === 1 ? "precisa" : "precisam"} de atenção
              </button>
            </section>
            {viewMode === "grid" ? (
              <div className="grid">
                {filtered.map((container) => {
                  const isRunning = container.state === "running";
                  return (
                    <article key={container.id} className="card">
                      <div className="card-head">
                        <h2>{container.name}</h2>
                        <span className={getStateClass(container.state)}>{container.state}</span>
                      </div>

                      <p className="meta"><strong>ID:</strong> {container.short_id}</p>
                      <p className="meta"><strong>Imagem:</strong> {container.image}</p>
                      <p className="meta"><strong>Criado em:</strong> {formatDate(container.created)}</p>
                      <p className="meta">
                        <strong>Portas:</strong>{" "}
                        {container.ports.length
                          ? container.ports
                              .map((port) => `${port.public_port || "-"}:${port.private_port}/${port.type}`)
                              .join(", ")
                          : "-"}
                      </p>

                      <ContainerDiagnostics container={container} />
                      {renderActions(container, isRunning)}
                    </article>
                  );
                })}
                {!filtered.length && <p>Nenhum container encontrado.</p>}
              </div>
            ) : (
              <div className="tree">
                {grouped.map((group) => (
                  <section key={group.name} className="group-box">
                    <button
                      type="button"
                      className="group-header"
                      aria-expanded={Boolean(expandedGroups[group.name])}
                      onClick={() => toggleGroup(group.name)}
                    >
                      <span className="group-title">
                        <span className="caret">{expandedGroups[group.name] ? "▾" : "▸"}</span>
                        {group.name}
                      </span>
                      <span className="group-right">
                        <span className={`health ${group.health}`} />
                        {group.running}/{group.total} em execucao
                        {group.attention > 0 && ` · ${group.attention} em atenção`}
                      </span>
                    </button>

                    {expandedGroups[group.name] && (
                      <div className="group-items">
                        {group.items.map((container) => {
                          const isRunning = container.state === "running";
                          return (
                            <article key={container.id} className="tree-item">
                              <div className="tree-item-main">
                                <span className={`health ${getContainerIssue(container) || container.health === "starting" ? "warn" : isRunning ? "ok" : "down"}`} />
                                <strong>{container.name}</strong>
                                <span className={getStateClass(container.state)}>{container.state}</span>
                              </div>
                              <p className="meta">
                                {container.image} | ID {container.short_id} | Portas{" "}
                                {container.ports.length
                                  ? container.ports
                                      .map((port) => `${port.public_port || "-"}:${port.private_port}/${port.type}`)
                                      .join(", ")
                                  : "-"}
                              </p>
                              <ContainerDiagnostics container={container} />
                              {renderActions(container, isRunning)}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                ))}
                {!grouped.length && <p>Nenhum container encontrado.</p>}
              </div>
            )}

          </>
        )}
        <section className="history" aria-labelledby="timeline-heading">
          <div className="history-heading">
            <h3 id="timeline-heading" ref={timelineHeading} tabIndex={-1}>Linha do tempo</h3>
            {timelineContainer && (
              <>
                <span className="meta">{timelineContainer.name}</span>
                <button type="button" className="view-btn" onClick={() => {
                  setTimelineContainer(null);
                  timelineHeading.current?.focus();
                }}>Todos os containers</button>
              </>
            )}
          </div>
          <TimelineEntries
            key={timelineContainer?.id ?? "all"}
            containerId={timelineContainer?.id}
            token={token}
            revision={refreshRevision}
          />
        </section>
      </section>
      {diagnosisContainer && (
        <DiagnosisDialog
          container={diagnosisContainer}
          token={token}
          eventLabels={DOCKER_EVENT_LABELS}
          onRestart={() => {
            fetchContainers();
            setRefreshRevision((current) => current + 1);
          }}
          onClose={() => setDiagnosisContainer(null)}
        />
      )}
      {showAISettings && <AISettingsDialog token={token} onClose={() => setShowAISettings(false)} />}
    </main>
  );
}
