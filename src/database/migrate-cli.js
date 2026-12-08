import { runMigrations } from "./migrate.js";
import { closePool } from "./pool.js";
import { databaseErrorCode } from "./errors.js";

try {
  const result = await runMigrations();
  console.log(
    `Migrations complete: ${result.applied.length} applied, ${result.alreadyApplied} already applied.`,
  );
  for (const name of result.applied) console.log(`Applied ${name}`);
} catch (error) {
  // Runner-generated errors are sanitized; raw connection/filesystem errors are not.
  const safeMessage =
    /^(Migration run failed|Migration filenames must|Previously applied migration)/.test(
      error.message,
    );
  console.error(
    safeMessage
      ? error.message
      : `Migration command failed (${databaseErrorCode(error)}). Check configuration, database availability and migration directory.`,
  );
  process.exitCode = 1;
} finally {
  await closePool();
}
