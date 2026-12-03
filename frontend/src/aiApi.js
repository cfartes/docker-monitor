export async function requestAI(path, token, signal, method = "GET", body) {
  const headers = { Authorization: `Bearer ${token.trim()}` };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/ai/${path}`, {
    headers, signal, method, body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) throw new Error("Confira o token da API do Docker Monitor.");
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (typeof data?.detail === "string") throw new Error(data.detail);
    if ([502, 503, 504].includes(response.status)) {
      throw new Error(`O servidor não conseguiu completar a consulta à IA (HTTP ${response.status}). Tente novamente em instantes.`);
    }
    throw new Error(`A API do Docker Monitor retornou um erro ao consultar a IA (HTTP ${response.status}).`);
  }
  if (data === null) throw new Error("A API do Docker Monitor retornou uma resposta inválida ao consultar a IA.");
  return data;
}
