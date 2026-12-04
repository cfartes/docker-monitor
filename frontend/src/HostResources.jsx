import { useEffect, useRef, useState } from "react";

const METRICS = [
  { key: "cpu", label: "CPU" },
  { key: "memory", label: "Memória" },
  { key: "disk", label: "Disco" },
];
const percent = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const hour = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const eventDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const GIB = 1024 ** 3;
const PLOT_PADDING = 4;
const PERIODS = [
  ["today", "Dia atual"],
  ["3", "3 dias"],
  ["7", "7 dias"],
  ["15", "15 dias"],
  ["30", "30 dias"],
];

function UsageChart({ label, metric, data, start, end, today }) {
  const canvasRef = useRef(null);
  const [selectedTime, setSelectedTime] = useState(null);
  const selected = data.find((point) => point.timestamp === selectedTime);
  const axisFormat = today ? hour : date;

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    if (!context) return;

    function draw() {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.scale(scale, scale);
      const styles = getComputedStyle(canvas);
      const padding = PLOT_PADDING;
      const plotHeight = height - 2 * padding;
      const xFor = (timestamp) => padding + Math.max(0, (timestamp - start) / Math.max(1, end - start)) * (width - 2 * padding);
      const yFor = (value) => padding + (1 - value / 100) * plotHeight;

      context.strokeStyle = styles.getPropertyValue("--border").trim();
      context.beginPath();
      for (const level of [0, 50, 100]) {
        context.moveTo(padding, yFor(level));
        context.lineTo(width - padding, yFor(level));
      }
      context.stroke();

      context.strokeStyle = styles.getPropertyValue("--primary").trim();
      context.fillStyle = context.strokeStyle;
      context.lineWidth = 2;
      context.beginPath();
      let previousTime = null;
      for (const point of data) {
        const x = xFor(point.timestamp);
        const y = yFor(point[metric]);
        if (previousTime === null || point.timestamp - previousTime > 3600) context.moveTo(x, y);
        else context.lineTo(x, y);
        previousTime = point.timestamp;
      }
      context.stroke();
      for (const [index, point] of data.entries()) {
        const before = data[index - 1];
        const after = data[index + 1];
        const isolated = (!before || point.timestamp - before.timestamp > 3600)
          && (!after || after.timestamp - point.timestamp > 3600);
        if (isolated || point === selected) {
          context.beginPath();
          context.arc(xFor(point.timestamp), yFor(point[metric]), 2.5, 0, 2 * Math.PI);
          context.fill();
        }
      }
    }

    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [data, end, metric, selected, start]);

  function inspectPoint(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const progress = (event.clientX - rect.left - PLOT_PADDING) / Math.max(1, rect.width - 2 * PLOT_PADDING);
    const timestamp = start + Math.max(0, Math.min(1, progress)) * (end - start);
    const nearest = data.reduce((match, point) => (
      !match || Math.abs(timestamp - point.timestamp) < Math.abs(timestamp - match.timestamp) ? point : match
    ), null);
    setSelectedTime(nearest && Math.abs(timestamp - nearest.timestamp) <= 2 * 3600 ? nearest.timestamp : null);
  }

  return (
    <>
      <div className="resource-chart">
        <div className="resource-chart-scale meta" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`Histórico de ${label}, médias por hora em uma escala de zero a cem por cento, ${data.length} horas com registros`}
          onPointerMove={inspectPoint}
          onPointerLeave={() => setSelectedTime(null)}
        />
      </div>
      <div className="resource-chart-dates meta">
        <span>{axisFormat.format(start * 1000)}</span>
        <span>{axisFormat.format(end * 1000)}</span>
      </div>
      <p className="meta">
        {selected
          ? `${eventDate.format(selected.timestamp * 1000)} · ${percent.format(selected[metric])}%`
          : data.length ? "Média por hora" : "Sem amostras no período"}
      </p>
    </>
  );
}

function ResourceCard({ metric, label, snapshot, period }) {
  const latest = snapshot?.current;
  const total = metric === "cpu" ? null : latest?.[`${metric}_total`];
  const used = metric === "cpu" ? null : latest?.[`${metric}_used`];
  const value = metric === "cpu" ? latest?.cpu : total ? 100 * used / total : null;
  return (
    <article className="card resource-card">
      <h2>{label}</h2>
      <p className="resource-value">{value == null ? "—" : `${percent.format(value)}%`}</p>
      <p className="meta">
        {total
          ? `${percent.format(used / GIB)} de ${percent.format(total / GIB)} GiB em uso`
          : metric === "cpu" ? "Uso total da VPS" : metric === "disk" ? "Sistema de arquivos monitorado" : "RAM da VPS"}
      </p>
      {snapshot && (
        <UsageChart key={period} label={label} metric={metric} data={snapshot.history}
          start={snapshot.window_start} end={snapshot.window_end} today={period === "today"} />
      )}
    </article>
  );
}

export default function HostResources({ token, revision }) {
  const [period, setPeriod] = useState("15");
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const snapshot = result?.token === token && result.period === period ? result.data : null;

  useEffect(() => {
    const controller = new AbortController();
    let timer;

    async function refresh() {
      try {
        const headers = token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {};
        const params = new URLSearchParams({ period });
        if (period === "today") {
          const midnight = new Date();
          midnight.setHours(0, 0, 0, 0);
          params.set("day_start", Math.floor(midnight.getTime() / 1000));
        }
        const response = await fetch(`/api/host/resources?${params}`, { headers, signal: controller.signal });
        if (response.status === 401) {
          if (!controller.signal.aborted) setResult(null);
          throw new Error("Confira o token da API para consultar os recursos da VPS.");
        }
        if (!response.ok) throw new Error("Falha ao atualizar os recursos da VPS.");
        const data = await response.json();
        if (!controller.signal.aborted) {
          setResult({ token, period, data });
          setError(null);
        }
      } catch (requestError) {
        if (!controller.signal.aborted) setError({ token, period, message: requestError.message });
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 30000);
      }
    }

    refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [token, revision, period]);

  const currentError = error?.token === token && error.period === period ? error.message : null;
  return (
    <section className="host-resources" aria-labelledby="host-resources-heading">
      <div className="host-resources-heading">
        <h2 id="host-resources-heading">Recursos da VPS</h2>
        {snapshot?.current && <span className="meta">Última amostra em {eventDate.format(snapshot.current.timestamp * 1000)}</span>}
        <label className="resource-period">
          <span className="meta">Período</span>
          <select value={period} onChange={(event) => setPeriod(event.target.value)}>
            {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {currentError && <p className="error" role="status">{currentError}</p>}
      {!snapshot && !currentError && <p className="meta">Carregando métricas...</p>}
      {snapshot?.status === "collecting" && <p className="meta">Aguardando a primeira amostra da VPS.</p>}
      {snapshot?.status === "unavailable" && <p className="error" role="status">Coleta de recursos da VPS indisponível.</p>}
      <div className="grid resource-grid">
        {METRICS.map((metric) => <ResourceCard key={metric.key} metric={metric.key} label={metric.label} snapshot={snapshot} period={period} />)}
      </div>
    </section>
  );
}
