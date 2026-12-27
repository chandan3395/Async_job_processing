# Report workload

`processor.js` generates CSV from bounded flat JSON rows, escapes CSV quotes and spreadsheet formula prefixes, and atomically replaces a deterministic run-scoped artifact. `src/workers/report.js` is the independent process (default concurrency 1). Outputs remain internal; no download endpoint was added.
