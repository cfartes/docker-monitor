export async function requestAI(path, token, signal, method = "GET", body) {
  const headers = { Authorization: `Bearer ${token.trim()}` };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/ai/${path}`, {
    headers, signal, method, body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) throw new Error("Confira o token da API do Docker Monitor.");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Falha ao acessar a IA.");
  return data;
}
