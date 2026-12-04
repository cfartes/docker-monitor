# Docker Monitor

App web para monitorar containers Docker em VPS Linux com:
- visualizacao de status em tempo real
- triagem por health check, reinicios, falta de memoria e codigo de saida
- acoes manuais de start, stop e restart
- historico persistente de acoes (SQLite)
- autenticacao por token Bearer na API
- backend em Python (FastAPI)
- frontend em Node/React

## Arquitetura
- `backend`: API para listar containers, executar acoes e registrar historico.
- `frontend`: dashboard web consumindo a API.
- comunicacao interna via Docker Compose.

## Triagem de containers

O resumo conta os containers no escopo de “Exibir containers parados”. Clique em
“precisam de atenção” para filtrar a grade ou a lista. A busca também aceita
projeto e serviço do Docker Compose.

O filtro sinaliza containers reiniciando, encerrados por falta de memória,
com health check em falha, em estado `dead` ou encerrados com código diferente
de zero. Um encerramento com código zero fica fora do filtro. A contagem de
reinícios é a reportada pelo Docker para a instância atual do container.

## Linha do tempo de incidentes

A linha do tempo mostra os 50 registros mais recentes, em ordem decrescente:
ações manuais já registradas no SQLite e eventos de criação, remoção, início,
parada, reinício, saída, falta de memória e mudança de saúde do Docker. O
botão **Eventos** na grade ou na lista filtra pela instância do container.

O backend consulta o daemon a cada cinco segundos e grava os eventos no mesmo
banco das ações, com deduplicação ao consultar janelas sobrepostas. Na primeira
coleta ou após uma interrupção, a recuperação depende dos eventos que o daemon
ainda retém. O painel sinaliza quando a coleta está indisponível e exibe o que
já foi gravado.

## Diagnóstico de containers

Use **Analisar** na grade ou na lista para buscar sinais como reinícios,
falta de memória, falha de autenticação, erro de rede, porta em uso ou disco
cheio. O diagnóstico combina o estado do Docker, sinais dos logs recentes,
eventos salvos e a disponibilidade de serviços de banco do mesmo projeto
Compose. O painel exibe os sinais identificados e o próximo passo para cada
um. O diagnóstico é somente leitura e não envia os logs brutos ao navegador.

## Configuração da IA

Em **Configurar IA**, escolha OpenAI, Anthropic (Claude) ou Google Gemini,
informe uma chave de API e clique em **Buscar modelos**. Selecione um modelo
da lista e clique em **Salvar configuração**. O último provedor salvo fica
ativo. A chave e o modelo ficam salvos por provedor, e o campo de chave vazio
reutiliza a credencial já cadastrada.

A configuração exige o `API_AUTH_TOKEN` do painel. As chaves ficam em um SQLite
separado, junto ao banco de histórico no volume persistente do backend, com
permissão `0600` no Linux. A API do painel não devolve as chaves.

Em **Analisar → Analisar com IA**, o backend envia ao provedor ativo um resumo
dos sinais reconhecidos, com o nome do container e os eventos recentes. Logs
brutos e credenciais ficam fora do resumo. A recomendação aparece no painel
para revisão.

Para habilitar o reinício assistido em um serviço específico, adicione ao Compose
desse serviço:

```yaml
labels:
  com.docker-monitor.assisted-restart: "true"
```

O painel oferece **Confirmar reinício** quando o container autorizado está em
execução, a única falha identificada é o health check e a IA recomenda o reinício.
A proposta vale por cinco minutos e pode ser usada uma vez. O backend reconfirma
o estado do container antes de agir, limita os reinícios assistidos a um por
instância a cada 15 minutos e registra a execução na linha do tempo.

## Recursos da VPS

Os cards mostram o uso total de CPU, a RAM em uso e o espaço usado no
sistema de arquivos monitorado. O Compose monta os contadores do host Linux
e o sistema de arquivos raiz da VPS em modo somente leitura. Se o disco
principal estiver em outro ponto de montagem, defina `HOST_DISK_SOURCE` no
ambiente do Compose ou em `.env.prod` (por exemplo, `/mnt/dados`).

O backend coleta a cada 30 segundos e mantém os últimos 30 dias no SQLite.
O seletor vale para os três gráficos e oferece dia atual, 3, 7, 15 e 30 dias.
O dia atual começa à meia-noite no horário local do navegador. Os gráficos
usam médias por hora e exibem lacunas quando não há amostras.
O histórico começa a ser preenchido quando o backend com a coleta entra no ar.
No Docker Desktop, as leituras são do ambiente Linux do Docker.

## Requisitos
- Docker Engine + Docker Compose plugin
- acesso ao socket Docker em `/var/run/docker.sock`

## Deploy unico na VPS (Traefik + HTTPS)
Use o script `deploy_vps.sh`:

1. `chmod +x deploy_vps.sh`
2. `./deploy_vps.sh`

Arquivos usados no deploy:
- `.env.prod` (criado automaticamente de `.env.prod.example`)
- `docker-compose.yml`
- `docker-compose.traefik.yml`

Variaveis de `.env.prod`:
- `MONITOR_DOMAIN` (padrao: `monitor.nexusdataanalytics.tech`)
- `MONITOR_TRAEFIK_CONTAINER` (padrao: `traefik-1vlh-traefik-1`)
- `MONITOR_TRAEFIK_NETWORK` (padrao: `traefik-public`)
- `MONITOR_TRAEFIK_CERTRESOLVER` (padrao: `letsencrypt`)
- `BACKEND_PORT` (padrao: `18000`, bind local)

Depois do deploy:
- Dashboard: `https://MONITOR_DOMAIN`
- API health local: `http://127.0.0.1:BACKEND_PORT/api/health`

## Atualização da VPS

No diretório do projeto na VPS, execute `bash update_vps.sh`. Se a cópia
ainda não tiver o script, execute `git pull --ff-only origin main` primeiro.

O script atualiza a branch `main` apenas por fast-forward, valida o Compose,
reconstrói a stack existente e verifica a saúde da API. A configuração em
`.env.prod`, o token existente em `backend/.env` e o SQLite em
`backend/data` são reaproveitados.

## Variaveis de ambiente (backend/.env)
- `APP_NAME`: nome da aplicacao
- `ENVIRONMENT`: ambiente (ex.: production)
- `CORS_ORIGINS`: lista JSON de origens permitidas
- `DOCKER_BASE_URL`: opcional; para daemon remoto (`tcp://host:2375`)
- `CONTAINERS_SHOW_STOPPED`: `true/false`
- `API_AUTH_TOKEN`: token Bearer para proteger a API (vazio desativa auth)
- `ACTION_HISTORY_DB_PATH`: caminho do SQLite de historico

## Endpoints principais
- `GET /api/health`
- `GET /api/containers?show_stopped=true`
- `GET /api/actions?limit=20`
- `GET /api/host/resources?period=15`
- `GET /api/timeline?limit=50` (aceita `container_id` para filtrar)
- `GET /api/containers/{container_id}/diagnosis`
- `GET /api/ai/settings` e `PUT /api/ai/settings`
- `POST /api/ai/models` e `POST /api/ai/diagnosis/{container_id}`
- `POST /api/ai/restart/{container_id}` (confirma uma proposta de reinício)
- `POST /api/containers/{container_id}/start`
- `POST /api/containers/{container_id}/stop`
- `POST /api/containers/{container_id}/restart`

## Desenvolvimento local
### Backend
1. `cd backend`
2. `python -m venv .venv`
3. `.venv\\Scripts\\activate` (Windows) ou `source .venv/bin/activate` (Linux)
4. `pip install -r requirements.txt`
5. `uvicorn app.main:app --reload --port 8000`

### Frontend
1. `cd frontend`
2. `npm install`
3. `npm run dev`
4. abra `http://localhost:5177` (ou proxima porta livre)

## Seguranca recomendada
- restringir acesso ao painel (VPN, IP allowlist ou autenticacao)
- nao expor Docker daemon remoto sem TLS
