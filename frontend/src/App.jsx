import { useEffect, useMemo, useState } from "react";

const REFRESH_INTERVAL_MS = 10000;
const TOKEN_KEY = "docker_monitor_token";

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

function getAuthHeaders(token) {
  const normalized = (token || "").trim();
  if (!normalized) return {};
  return { Authorization: `Bearer ${normalized}` };
}

export default function App() {
  const [containers, setContainers] = useState([]);
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [search, setSearch] = useState("");
  const [showStopped, setShowStopped] = useState(true);
  const [viewMode, setViewMode] = useState("grid");
  const [expandedGroups, setExpandedGroups] = useState({});
  const [lastSync, setLastSync] = useState("");
  const [token, setToken] = useState(() => window.localStorage.getItem(TOKEN_KEY) || "");

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return containers.filter((container) => {
      if (!showStopped && container.state !== "running") return false;
      if (!term) return true;
      return (
        container.name.toLowerCase().includes(term) ||
        container.image.toLowerCase().includes(term) ||
        container.short_id.toLowerCase().includes(term)
      );
    });
  }, [containers, search, showStopped]);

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
        const health = running === total ? "ok" : running > 0 ? "warn" : "down";
        return { name, items, running, total, health };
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

  function saveToken(nextToken) {
    setToken(nextToken);
    window.localStorage.setItem(TOKEN_KEY, nextToken);
  }

  async function fetchActions(currentToken) {
    const response = await fetch("/api/actions?limit=20", {
      headers: getAuthHeaders(currentToken),
    });
    if (response.status === 401) {
      throw new Error("Token invalido ou expirado. Confira o token da API.");
    }
    if (!response.ok) {
      throw new Error(`Falha ao carregar historico (${response.status})`);
    }
    setActions(await response.json());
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
      await fetchActions(currentToken);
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
            <button type="button" onClick={() => fetchContainers(true)}>Atualizar agora</button>
          </div>
        </header>

        <section className="auth-row">
          <input
            type="password"
            value={token}
            onChange={(event) => saveToken(event.target.value)}
            placeholder="Token Bearer da API"
          />
          <span>Ultima sincronizacao: {lastSync || "-"}</span>
        </section>

        <section className="filters">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por nome, imagem ou ID"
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
                      onClick={() => toggleGroup(group.name)}
                    >
                      <span className="group-title">
                        <span className="caret">{expandedGroups[group.name] ? "▾" : "▸"}</span>
                        {group.name}
                      </span>
                      <span className="group-right">
                        <span className={`health ${group.health}`} />
                        {group.running}/{group.total} em execucao
                      </span>
                    </button>

                    {expandedGroups[group.name] && (
                      <div className="group-items">
                        {group.items.map((container) => {
                          const isRunning = container.state === "running";
                          return (
                            <article key={container.id} className="tree-item">
                              <div className="tree-item-main">
                                <span className={`health ${isRunning ? "ok" : "down"}`} />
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

            <section className="history">
              <h3>Historico de acoes</h3>
              {!actions.length ? (
                <p className="meta">Nenhuma acao registrada.</p>
              ) : (
                <div className="history-list">
                  {actions.map((item) => (
                    <article key={item.id} className="history-item">
                      <p>
                        <strong>{item.action.toUpperCase()}</strong> em <strong>{item.container_name}</strong>
                      </p>
                      <p className="meta">
                        {formatDate(item.timestamp)} | {item.success ? "sucesso" : "falha"} | {item.container_id.slice(0, 12)}
                      </p>
                      <p className="meta">{item.message}</p>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </section>
    </main>
  );
}
