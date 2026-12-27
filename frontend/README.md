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
