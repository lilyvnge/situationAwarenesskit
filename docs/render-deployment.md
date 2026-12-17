# Render Deployment

This deployment publishes the existing React workspace and FastAPI API and runs
n8n in a separate schema within the managed PostgreSQL database. The
repository's `render.yaml` defines all services without committing credentials.

## 1. Create the Blueprint

1. Push this branch to GitHub.
2. In Render, select **New > Blueprint**.
3. Connect `lilyvnge/situationAwarenesskit` and select `main`.
4. Render will detect `render.yaml`. Review the resource names and region.
5. Provide the prompted secret values described below, then apply the Blueprint.

The default Blueprint uses free service and database plans for initial testing.
Free web services can sleep, and the free Render PostgreSQL database expires
after 30 days. Upgrade it before storing operational data.

## 2. Secret Values

### API

- `AUTH_USERS`: bootstrap users in
  `username:strong-password:role` format, separated by commas. Include an
  `admin`, `analyst`, `viewer`, and `submitter`. Do not use the local defaults.
- `MAXAR_API_KEY`: Maxar catalog API key.

Example structure only:

```text
admin:CHANGE_ME:admin,analyst:CHANGE_ME:analyst,viewer:CHANGE_ME:viewer,portal:CHANGE_ME:submitter
```

### Web

- `VITE_CARTO_BASEMAP_API_KEY`: browser-authorized CARTO basemap key.
- `VITE_MAXAR_API_KEY`: only set this if Maxar permits browser WMS access. Any
  `VITE_` value is embedded in the public JavaScript bundle.
- `VITE_MAXAR_TILE_URL`: optional tile template; leave blank if unused.

### n8n

- `CAMPAIGN_LINKER_PASSWORD`: must equal the analyst password in `AUTH_USERS`.
- `HUGGINGFACE_API_TOKEN`: token used by the ingestion workflow.

Do not change the generated `JWT_SECRET_KEY` or `N8N_ENCRYPTION_KEY` after the
services contain tokens or encrypted credentials. Application tables use the
`public` PostgreSQL schema; n8n's own tables use the separate `n8n` schema.

## 3. Initialize n8n

1. Open `https://situation-awarenesskit-n8n.onrender.com` and create the n8n
   owner account.
2. From the n8n UI, import the JSON files in `n8n/workflows/`.
3. Create a PostgreSQL credential named **Postgres account** using the internal
   connection details from the Render database `situation-awarenesskit-db`.
4. Assign that credential to every PostgreSQL node in the imported workflows.
5. Create the API credential expected by the classification workflow and assign
   it to the classification request node.
6. Activate `INT Ingestion`, `Cerebras Classification + Guardrails`, and
   `Campaign Event Linking` after testing each one manually.

Imported workflow JSON intentionally does not include credential secrets.

## 4. Verify the Deployment

Check these URLs after every service shows **Live**:

```text
https://situation-awarenesskit-api.onrender.com/health
https://situation-awarenesskit-web.onrender.com
https://situation-awarenesskit-web.onrender.com/portal
```

Verify these workflows end to end:

1. Sign in to the portal with the submitter account and submit one report.
2. Confirm the portal reports `processed` and that n8n shows an execution.
3. Confirm classification creates an event in the workspace.
4. Sign in as an analyst and run campaign linking.

## 5. Name Conflicts

The Blueprint assumes Render assigns URLs directly from the service names. If a
name is unavailable and Render changes it, update these environment variables:

- Web `VITE_API_BASE_URL`
- API `CORS_ORIGINS`
- API `N8N_INGEST_WEBHOOK_URL`
- n8n `N8N_HOST`, `N8N_WEBHOOK_URL`, `N8N_EDITOR_BASE_URL`, and `BACKEND_API_URL`

Redeploy the affected services after changing a build-time `VITE_` value.

## 6. Free-Tier n8n Limits

The Blueprint gives n8n a 384 MB JavaScript heap and disables the optional
internal task-runner process so it can start on Render's 512 MB free service.
Production workflow concurrency is limited to one execution at a time.

This is suitable for deployment testing, but free services sleep and scheduled
workflows do not run while n8n is asleep. For continuous ingestion and reliable
schedules, change the n8n service to Render's `1c-2g` plan or larger and remove
the low-memory constraints after monitoring usage.
