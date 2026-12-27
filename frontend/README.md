# Async Job Processing frontend

The shared shell uses React, TypeScript, Vite and React Router. The four routes currently display placeholders.

From the repository root in PowerShell:

```powershell
Set-Location frontend
npm ci
Copy-Item .env.example .env
npm run dev
```

Skip the copy command if you already have a frontend environment file. Open the URL printed by Vite.

`VITE_API_BASE_URL=/backend` routes development requests through Vite to `API_PROXY_TARGET`. Set the target to the running API address, such as `http://localhost:13000` for the Compose application. For deployment, configure `VITE_API_BASE_URL` at build time to the reachable API base path or URL. A same-origin reverse proxy can serve that path.

Run `npm run build` for TypeScript checks and the production bundle. Use `npm run preview` to preview the bundle locally. Vite's development proxy does not run in the production bundle.

The API client lives in `src/api/client.ts`. The `useAsync` hook accepts a stable loading function and cancels requests when the component unmounts. Page features will be added in later phases.

## Workload Generator

Run the backend API, publisher and workers with `DEMO_SIMULATION=true` before starting a simulation. Every submitted job includes a supported simulation scenario. The generator uses the monitoring overview and the single-job submission endpoint.

Run `npm test` for the frontend logic tests and `npm run build` for TypeScript and bundle checks. The tests use mocked HTTP responses.

Four submission lanes share a per-type 200-request rolling minute limit. Duplicate demonstrations also consume frontend request capacity. Large runs can take many minutes, especially with one job type. Other clients share the backend allowance, so a busy backend can pause a run. Resume uses the same idempotency keys. Run state is stored in browser session storage.

The flow animation reflects aggregate observed activity. The overview does not expose individual stage events. Processing progress counts confirmed terminal jobs, while submitted counts track acknowledged requests separately.
