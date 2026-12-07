import path from "node:path";

/** SQL migrations, applied at start-up. */
export const MIGRATIONS = path.join(process.cwd(), "drizzle");
/** Database image of the sample companies, built by `npm run demo:snapshot`. */
export const DEMO_SNAPSHOT = path.join(process.cwd(), "data", "demo.tar.gz");
