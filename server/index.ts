/**
 * Server bootstrap.
 *
 * The boot order is the product: migrate, seed, recompute, then serve. By the
 * time the port is open the database is at the current schema, the project tree
 * exists on disk, every layer status has been re-derived and
 * `data/runtime/project-state.json` matches — so the first request the UI makes
 * already returns the truth, and the user never has to "go update the database".
 *
 * A migration failure is the one thing that stops all of that, and it is handled
 * explicitly: instead of a dead port, a minimal app answers every `/api` request
 * with the reason it could not start.
 */
import { drainFreeLane, startFreeLaneLoop } from './services/freeLane/worker.ts';
import { activityPath, beginActivity } from './db/infra.ts';
import { registerCommercialProviders } from './services/cash/providers/register.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { retryBoot } from './bootRetry.ts';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  closeDatabase,
  initDatabase,
  activeDatabaseConfig,
  databaseConnectionHeadroom,
} from './db/database.ts';
import { DatabaseConfigurationError } from './db/types.ts';
import { describePersistence, persistenceConfig } from './config.ts';
import type { MigrationReport } from './db/migrate.ts';
import {
  DATA_ROOT,
  DB_PATH,
  IS_PRODUCTION,
  PORT,
  REPO_ROOT,
  ensureDataDirs,
} from './env.ts';
import { getDefaultProject, listProjects } from './repos/projects.ts';
import { errorMiddleware, withRequestContext } from './routes/helpers.ts';
import { createApiRouter } from './routes/index.ts';
import { seedIfEmpty } from './seed.ts';
import { seedDesignKernel } from './services/design/kernel.ts';
import { initStorage, activeStorageConfig } from './services/storage/index.ts';
import { StorageConfigurationError } from './services/storage/types.ts';
import { serveStoredObject } from './routes/files.ts';
import { accessGate, accessGateConfig, describeAccessGate, AccessGateError, type AccessGateConfig } from './routes/access.ts';
import { requestContext, requireAuthentication } from './routes/guard.ts';
import { MCP_PATHS, mcpRouter } from './mcp/endpoint.ts';
import { OAUTH_BASE, oauthRouter, wellKnownRouter } from './routes/oauth.ts';
import { authRouter } from './routes/auth.ts';
import { bootstrapFirstAdmin, hasAnyAccount } from './services/identity/bootstrap.ts';
import { breakGlassArmed } from './services/identity/passwordDoor.ts';
import { writeProjectState, writesRuntimeSnapshot } from './services/runtimeState.ts';
import { recomputeProject } from './services/stateEngine.ts';
import { recoverInterruptedExtractions } from './services/documents/extraction.ts';
import { ocrStatus } from './services/documents/ocr.ts';
import { queueUnreadDocuments } from './services/documents/queue.ts';
import { recoverInterruptedResearch } from './services/research/queue.ts';
import { recoverDispatchAtBoot, startDispatcher } from './services/dispatch/loop.ts';
import { recordProcessStart, startInfraIncidentRecorder } from './services/infra/incidents.ts';
import { settleTokenTouches } from './services/identity/tokenTouch.ts';
import { afterBootGrace, BOOT_GRACE_STAGGER_MS, startRussell } from './services/russell/loop.ts';
import { provisionSystemCommercialDiscoveryAuthority } from './services/industry/systemCommercialAuthority.ts';
import { databasePressure } from './db/pressure.ts';
import { startConnectRefresh } from './services/connect/loop.ts';
import { startIntegrationsLoop } from './services/integrations/loop.ts';
import { startFactoryRemoteLoop } from './services/factory/remoteLoop.ts';
import { scanIfStale } from './services/selfmodel/refresh.ts';
import { repairLaunches } from './services/russell/launch.ts';
import { describeFireTarget } from './services/dispatch/fire.ts';
import { resumePulledPackets } from './services/research/packetRunner.ts';
import { recoverInterruptedImports } from './services/archive/import.ts';
import { bootFailureApp } from './bootFailure.ts';

/**
 * `node:sqlite` prints an experimental-feature warning the moment it is loaded.
 * The user did not choose that dependency and cannot act on the warning, so this
 * one message is filtered by name AND text — every other warning, including
 * future experimental ones, still reaches the console.
 */
function suppressSqliteExperimentalWarning(): void {
  const original = process.emit.bind(process) as (
    event: string | symbol,
    ...args: unknown[]
  ) => boolean;

  const patched = (event: string | symbol, ...args: unknown[]): boolean => {
    if (event === 'warning') {
      const warning = args[0];
      if (
        warning instanceof Error &&
        warning.name === 'ExperimentalWarning' &&
        warning.message.includes('SQLite is an experimental feature')
      ) {
        return false;
      }
    }
    return original(event, ...args);
  };

  process.emit = patched as unknown as typeof process.emit;
}

// Installed before anything opens the database, which is the only thing that
// loads `node:sqlite` (the driver requires it lazily).
suppressSqliteExperimentalWarning();

const CLIENT_DIST = path.join(REPO_ROOT, 'client', 'dist');
const CLIENT_INDEX = path.join(CLIENT_DIST, 'index.html');
/**
 * The Command Center (`command/`), a static export served at `/command`.
 *
 * Static, so it is still one process and one origin (the Dockerfile's reason):
 * every page is an HTML shell holding no data, and every row it shows is read
 * from `/api` with the person's own session, behind the same gate as the
 * console. Nothing about it is authoritative and nothing in it decides access.
 */
const COMMAND_DIST = path.join(REPO_ROOT, 'command', 'out');

/** True for any path the SPA fallback must not swallow. */
function isServerPath(requestPath: string): boolean {
  return (
    requestPath === '/api' ||
    requestPath.startsWith('/api/') ||
    requestPath.startsWith('/files') ||
    // Without this the SPA fallback would answer a stray GET /mcp with the
    // client bundle, and a dual-era client probing the endpoint would read HTML
    // where it expected either a JSON-RPC error or a 405.
    requestPath === '/mcp' ||
    requestPath.startsWith('/mcp/') ||
    requestPath.startsWith('/oauth/') ||
    requestPath.startsWith('/.well-known/')
  );
}

function buildApp(gate: AccessGateConfig): Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind a load balancer, which is where any deployed Brain lives. Without
  // this `req.protocol` reads http on a site served over https, and every
  // client address is the balancer's.
  app.set('trust proxy', 1);

  /**
   * Liveness, before the gate and before anything else.
   *
   * A hosting platform must be able to ask "is this process up?" without
   * holding a secret. The answer is a fixed string: it names no project, no
   * configuration and no version, so answering it to the whole internet gives
   * nothing away. Readiness — did the database answer, did the bucket answer —
   * is `/api/health`, and that is behind the gate because it says where this
   * Brain's data lives.
   */
  app.get('/healthz', (_req: Request, res: Response) => {
    res.type('text/plain').send('ok');
  });

  // The optional outer layer. Since Step 4 this is no longer what protects the
  // Brain — every API route and every document byte is behind real
  // authentication below — and it is off unless somebody sets a token. It stays
  // supported because a second, cruder lock in front of a deployment is a
  // reasonable thing to want, and because removing it would silently open any
  // installation that had been relying on it.
  app.use(accessGate(gate));

  // Every request gets a correlation id and a place to hang its principal,
  // before anything can try to read one. Ahead of the body parsers, so that a
  // request refused for its *size* still has an id in the log.
  app.use(requestContext());
  // Which request was in flight when the event loop stalled (db/infra.ts).
  app.use((req: Request, res: Response, next: () => void) => {
    const end = beginActivity(`http:${req.method} ${activityPath(req.path)}`);
    res.once('finish', end);
    res.once('close', end);
    next();
  });

  // The MCP endpoint, mounted before the application-wide body parser so that
  // it can enforce its own, much smaller, limit. It is deliberately outside
  // `/api`: it authenticates itself, bearer only, and answers a different
  // protocol.
  //
  // Mounted at every path in `MCP_PATHS`. They are the same endpoint: one
  // router, one authentication, one policy module. The extra path exists
  // because Claude refuses a second connector at a URL it already holds, and it
  // decides nothing — see the comment on `FACTORY_MCP_PATH`.
  //
  // Longest first. Express would fall through anyway today, because the router
  // only declares `/` and a request to `/mcp/factory` under the `/mcp` mount
  // matches none of it — but that is a property of the routes rather than of
  // the mounting, and one added `router.post('/:anything')` would quietly turn
  // the shorter mount into a shadow. Ordering costs nothing and does not
  // depend on it.
  for (const mcpPath of [...MCP_PATHS].sort((a, b) => b.length - a.length)) {
    app.use(mcpPath, mcpRouter());
  }

  // How a client discovers where to authenticate. Unauthenticated by
  // necessity — a caller with no token has to be able to find out how to get
  // one — and disclosing nothing but the endpoints already being served.
  app.use('/.well-known', wellKnownRouter(MCP_PATHS));

  // The authorization server. Its own body parsers, because the token endpoint
  // is form-encoded by specification and the consent screen posts a form, while
  // dynamic client registration is JSON.
  app.use(
    OAUTH_BASE,
    express.json({ limit: '64kb' }),
    express.urlencoded({ extended: false, limit: '64kb' }),
    oauthRouter(),
  );

  /*
   * `/operator` is gone, and is refused here rather than left to the SPA.
   *
   * The console was a browser page for the inside of the Brain, and every
   * legitimate thing on it now has a home: connecting a site, its credential
   * and its status are in Russell under Connected sites; what Russell may
   * spend and whether to approve a plan are in Needs You; identities and
   * capacity are in Who; the machinery and the recoveries are
   * `npm run admin`, on a terminal where reaching the shell is the
   * authentication.
   *
   * It is refused *identically to any other path that is not a route*, for
   * everybody, signed in or not. A page that answered differently to an
   * administrator would be the console again with an extra step, and a
   * redirect would be a working link somebody could still be told to follow.
   * Without this line the SPA fallback would serve the client bundle here,
   * which is a 200 and a Russell shell — not a console, but not an honest
   * answer either.
   */
  app.use(['/operator', '/operator/*'], (_req, res) => {
    res.status(404).type('application/json').send({ error: 'Not found.' });
  });

  // Prompts and pasted audit text are large; uploads go through multer instead.
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // The real gate. Mounted on both the API and the documents, because the bytes
  // are the thing most worth protecting and serving them from a route that
  // merely looked safe is exactly how that gets missed.
  app.use('/api', requireAuthentication());
  app.use('/files', requireAuthentication());

  app.use('/api', authRouter);
  app.use('/api', createApiRouter());

  // Read-only window onto the stored documents so one can be linked to directly.
  //
  // This used to be `express.static(PROJECTS_ROOT)`, which is exactly as correct
  // as the assumption that a document is a file on this machine. It goes through
  // the storage layer instead, so the same URL works whether the bytes are on
  // disk or in a bucket — and so the bucket is never addressed by the client.
  // Writes only ever happen through the import endpoints.
  app.use('/files', withRequestContext(serveStoredObject));

  if (fs.existsSync(path.join(COMMAND_DIST, 'index.html'))) {
    app.use(
      '/command',
      express.static(COMMAND_DIST, {
        index: 'index.html',
        redirect: true,
        setHeaders: (res, filePath) => {
          // Hashed assets are immutable; a page shell is re-read so a release shows at once.
          res.setHeader(
            'Cache-Control',
            filePath.includes(`${path.sep}_next${path.sep}static${path.sep}`)
              ? 'public, max-age=31536000, immutable'
              : 'no-cache',
          );
        },
      }),
    );
    app.use('/command', (_req: Request, res: Response) => {
      res.status(404).sendFile(path.join(COMMAND_DIST, '404.html'));
    });
  }

  if (IS_PRODUCTION) {
    const hasBuild = fs.existsSync(CLIENT_INDEX);
    if (hasBuild) {
      app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1h' }));
    }
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (isServerPath(req.path)) {
        next();
        return;
      }
      if (!hasBuild) {
        res
          .status(503)
          .type('text/plain')
          .send(
            'The client has not been built yet.\n\nRun `npm run build` and start the server again.\n',
          );
        return;
      }
      // Client-side routing: any unknown page is the app itself.
      res.sendFile(CLIENT_INDEX);
    });
  }

  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: `No route for ${req.method} ${req.originalUrl}.` });
  });
  app.use(errorMiddleware);

  return app;
}

/**
 * There is no usable database — but a dead port tells the user nothing. This app
 * stays up and says exactly what went wrong.
 *
 * The two reasons are different problems with different fixes, so they are
 * reported differently: a configuration error means cloud mode was asked for and
 * could not be delivered, and the one thing Brain must not do about that is
 * quietly serve the local file instead.
 */
function serveMigrationFailure(error: Error, options: { retrying?: boolean } = {}): Server {
  const app = bootFailureApp(error, { ...options, databasePath: DB_PATH, dataRoot: DATA_ROOT });
  const server = app.listen(PORT, () => {
    console.error(`[brain] Serving the migration error on http://localhost:${PORT} — nothing else will work.`);
  });
  server.on('error', onListenError);
  return server;
}

function onListenError(error: NodeJS.ErrnoException): void {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `[brain] Port ${PORT} is already in use. Stop the other process, or start Brain with a different PORT.`,
    );
  } else {
    console.error('[brain] The HTTP server failed to start:', error);
  }
  process.exit(1);
}

interface IdentityBanner {
  accounts: boolean;
  bootstrapped: string | null;
  /** An account that had never been used was reset from the deployment secret. */
  bootstrapReset: string | null;
  bootstrapNote: string | null;
}

function logBanner(
  migrations: MigrationReport,
  gate: AccessGateConfig,
  identity: IdentityBanner,
): void {
  const applied = migrations.applied;
  console.log('');
  console.log('  Brain is running.');
  console.log('');
  const persistence = describePersistence(persistenceConfig());
  console.log(`  URL             http://localhost:${PORT}`);
  console.log(`  Driver          ${migrations.driver}`);
  console.log(`  Schema version  ${migrations.schemaVersion}`);
  console.log(`  Database        ${persistence.database.provider} · ${persistence.database.target}`);
  console.log(`  Documents       ${persistence.storage.provider} · ${persistence.storage.target}`);
  /*
   * The pool's headroom, on every cloud boot rather than only when it runs out.
   *
   * Eight production deploys have now failed a post-restart verification at a
   * pool checkout, and §27 refused to raise the ceiling each time because the
   * server's own limit was unknown. Printing it here is the cheapest place it
   * could possibly go: a deploy log is already read after every release, and
   * the alternative is discovering the number from the failure it causes.
   * Null on SQLite, where there is no pool.
   */
  const headroom = databaseConnectionHeadroom();
  if (headroom) console.log(`  Connections     ${headroom}`);
  console.log(
    `  Sign-in         ${
      identity.accounts
        ? 'application accounts (email and password, server-side sessions)'
        : 'NO ACCOUNTS — nobody can sign in to this Brain yet'
    }`,
  );
  console.log(`  Outer gate      ${describeAccessGate(gate)}`);
  // Whether this Brain can start a worker by itself, said plainly.
  //
  // Names the routine and whether a credential is present, never the
  // credential — the same rule this banner already follows for the database and
  // the bucket. An unconfigured deployment is a normal state and says so: it
  // still serves workers that arrive by other means, it simply never starts
  // one.
  {
    const fire = describeFireTarget();
    console.log(
      `  Activation      ${
        fire.configured
          ? `routine ${fire.routineId} · token set${fire.routineVersion ? ` · prompt ${fire.routineVersion}` : ''}`
          : 'none — set BRAIN_ROUTINE_ID and BRAIN_ROUTINE_TOKEN to let Brain start its own workers'
      }`,
    );
  }
  console.log(`  Data root       ${DATA_ROOT}`);
  console.log(
    applied.length > 0
      ? `  Migrations      applied ${applied.length} (${applied
          .map((entry) => `${entry.version} ${entry.name}`)
          .join(', ')})`
      : `  Migrations      up to date (${migrations.alreadyApplied} already applied)`,
  );
  if (migrations.backupPath) console.log(`  Backup          ${migrations.backupPath}`);
  if (identity.bootstrapped) {
    console.log('');
    console.log(`    Created the first Brain administrator: ${identity.bootstrapped}`);
    console.log('    It must choose a new password before it can do anything else.');
    console.log('    Remove BRAIN_BOOTSTRAP_ADMIN_PASSWORD from this deployment now.');
  } else if (identity.bootstrapReset) {
    console.log('');
    console.log(`    Reset the password for ${identity.bootstrapReset}.`);
    console.log('    That account had been created but never used, so the deployment secret');
    console.log('    replaced its password. Every session it held has been ended.');
    console.log('');
    console.log('    Sign in with it now, then REMOVE BRAIN_BOOTSTRAP_ADMIN_PASSWORD and');
    console.log('    BRAIN_BOOTSTRAP_ADMIN_EMAIL: a password that lives in a deployment');
    console.log('    secret is a password two systems know.');
  } else if (identity.bootstrapNote) {
    console.log('');
    console.log(`    Bootstrap administrator not created: ${identity.bootstrapNote}`);
  }
  /*
   * An emergency switch that is on has to be loud.
   *
   * `BRAIN_BREAK_GLASS` re-opens the password door for every account, which is
   * exactly right while somebody is recovering an account whose device is gone
   * and exactly wrong for a minute longer than that. The banner names it so a
   * deployment that was left armed says so every time it starts, rather than
   * quietly keeping a second way in that nobody is looking at.
   */
  if (breakGlassArmed()) {
    console.log('');
    console.log('    BREAK-GLASS IS ARMED. Any account with a password can sign in with it,');
    console.log('    including accounts that ordinarily sign in with a device. Remove');
    console.log('    BRAIN_BREAK_GLASS as soon as the account it was set for is back.');
  }
  if (!identity.accounts) {
    console.log('');
    console.log('    This Brain has no accounts, so nobody can sign in. Create the first one by');
    console.log('    setting BRAIN_BOOTSTRAP_ADMIN_EMAIL and BRAIN_BOOTSTRAP_ADMIN_PASSWORD and');
    console.log('    restarting; both are read once, into an empty Brain, and never again.');
  }

  // The capability check happens at startup, not when the first scan arrives:
  // finding out halfway through a fifty-page import that OCR was never going to
  // work is the worst moment to learn it.
  const ocr = ocrStatus();
  console.log(
    `  OCR             ${
      ocr.available
        ? `${ocr.engineVersion} + ${ocr.rendererVersion} at ${ocr.dpi} dpi (${ocr.language})`
        : 'not available - scanned pages will be reported unreadable'
    }`,
  );
  if (!ocr.available && !ocr.disabled) {
    console.log('');
    for (const step of ocr.install) console.log(`    ${step}`);
  }
  console.log('');
}

function installShutdown(server: Server): void {
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`[brain] ${signal} received — shutting down.`);
    // Stop accepting; do not wait for the callback, which a held-open
    // keep-alive connection can delay past the hard exit below.
    server.close();
    void (async () => {
      /*
       * Token uses held in memory are written before the database closes.
       * They were lost on every deploy: a rotated successor whose only uses
       * were still pending read afterwards as a reply nobody picked up, and
       * three quiet fires later as a client that stopped retrying — a
       * reconnect asked of a person because a restart dropped a write.
       * Bounded, so a database that cannot answer does not hold the exit.
       */
      /*
       * Beside them, the free lane hands back the leases it holds on items it
       * has not yet submitted (`drainFreeLane`). Production, 2026-11-20: with a
       * restart about every 22 minutes, 25% of free-lane items ended with their
       * lease EXPIRED — unowned for up to 20 minutes and charged an attempt.
       * Its own bound is inside this one, so neither holds the exit.
       */
      await Promise.race([
        Promise.all([
          settleTokenTouches().catch(() => undefined),
          drainFreeLane({ timeoutMs: 2500 }).catch(() => undefined),
          // The shared failure memory's held check counts (flushed at most once a minute): a restart every few
          // minutes dropped most of them, so a check that ran read as never invoked.
          import('./repos/failureMemory.ts').then((m) => m.flushChecks()).catch(() => undefined),
        ]),
        new Promise((resolve) => setTimeout(resolve, 3000).unref()),
      ]);
      try {
        await closeDatabase();
      } catch {
        // Closing a database that is already closed is not worth a crash on exit.
      }
      process.exit(0);
    })();
    // Whatever happens above, the process exits.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

/**
 * The cloud proof: the bucket answers, then the database answers and migrates.
 *
 * One function because boot runs it and so does the retry after a boot where
 * it failed — two copies of what counts as "the cloud answered" would be the
 * two-readers defect at the one check §18 rests on. It logs the reason and
 * throws; it never serves anything.
 */
async function proveCloud(): Promise<MigrationReport> {

  // The document store opens before the database, because it is the cheaper
  // failure to discover: a bucket that cannot be reached is a boot Brain must
  // not complete, and finding that out after migrating is finding it out late.
  //
  // `verify()` runs a real operation. Having SUPABASE_URL set is not the same
  // fact as the bucket answering, and only one of those may be reported.
  try {
    await initStorage();
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error('');
    console.error('  Brain could not use the document storage it was configured for.');
    console.error('');
    console.error(`  ${failure.message}`);
    if (failure instanceof StorageConfigurationError && failure.detail) {
      console.error(`  ${failure.detail}`);
    }
    console.error('');
    console.error(
      '  Nothing was written to local disk instead: cloud storage does not fall back, because ' +
        'documents saved to this machine by a server reporting itself as cloud-backed are ' +
        'documents nobody else can open.',
    );
    console.error('');
    throw failure;
  }

  try {
    return (await initDatabase()).migrations;
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error('');
    if (failure instanceof DatabaseConfigurationError) {
      console.error('  Brain could not use the database it was configured for.');
      console.error('');
      console.error(`  ${failure.message}`);
      if (failure.detail) console.error(`  ${failure.detail}`);
    } else {
      console.error('  Brain failed to migrate the database.');
      console.error('');
      console.error(`  ${failure.message}`);
      console.error('');
      console.error(`  Database  ${DB_PATH}`);
    }
    console.error(`  Data root ${DATA_ROOT}`);
    console.error('');
    throw failure;
  }
}

async function main(): Promise<void> {
  ensureDataDirs();

  let migrations: MigrationReport;
  try {
    migrations = await proveCloud();
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    const failureServer = serveMigrationFailure(failure, { retrying: true });
    // Asked again rather than served for ever: see bootRetry.ts. Every attempt
    // is the identical proof, and nothing but the error is served until one
    // holds — which is retrying, not the fallback §18 forbids.
    retryBoot({
      attempt: proveCloud,
      onFailed: (attempt, _error, nextDelayMs) =>
        console.error(
          `[brain] Boot proof attempt ${attempt} failed; asking again in ${Math.round(nextDelayMs / 1000)}s.`,
        ),
      onRecovered: async (recovered) => {
        console.log('[brain] The cloud answered. Replacing the error page with the Brain.');
        // A keep-alive socket would hold close() open, and the port with it.
        failureServer.closeAllConnections();
        await new Promise<void>((resolve) => failureServer.close(() => resolve()));
        await continueBoot(recovered);
      },
    });
    return;
  }
  await continueBoot(migrations);
}

/**
 * One boot step that runs after the port is open: timed, and caught.
 *
 * Timed because a slow boot has twice been diagnosed from the gap between two
 * log lines, and a gap does not say which step filled it. Caught because the
 * port is already open, so a step that fails is that step failing — its rows
 * stay exactly as the next tick or completion will find them — and never a
 * reason to stop the steps after it.
 */
/**
 * How long a boot step that stands in front of a loop may hold that loop back.
 *
 * Every step below is a derivation the loops would reach on their own, so a
 * step that is merely slow must not decide whether the dispatcher, the factory
 * loop or Russell ever start: on a starved pool one of them hung, nothing after
 * it ran, and a hosted campaign sat in PLANNING until somebody ran a manual
 * `remote-tick`. Past the bound the step keeps running in the background — it
 * is keyed by its rows, so finishing beside a loop converges — and the boot
 * moves on.
 */
const BOOT_STEP_WAIT_MS = 90_000;

async function afterListenStep<T>(name: string, run: () => Promise<T>): Promise<T | null> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let movedOn = false;
  try {
    const step = run();
    // A failure after the boot moved on is still logged, and never unhandled.
    step.catch((error: unknown) => {
      if (movedOn) console.error(`[brain] boot step "${name}" failed after the boot moved on:`, error);
    });
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        movedOn = true;
        console.warn(`[brain] boot step "${name}" still running after ${BOOT_STEP_WAIT_MS / 1000}s; continuing the boot beside it`);
        resolve(null);
      }, BOOT_STEP_WAIT_MS);
      timer.unref?.();
    });
    return await Promise.race([step, bound]);
  } catch (error) {
    console.error(`[brain] boot step "${name}" failed; serving on:`, error);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    const seconds = (Date.now() - started) / 1000;
    if (seconds >= 1) console.log(`  boot: ${name} took ${seconds.toFixed(1)}s`);
  }
}

/**
 * The boot's derived-state rebuild has finished in this process: a file on the
 * machine naming this process. The release check (goals.yml, via `goals.sh
 * ready`) waits for it, because a check's plan reads beside the rebuild put
 * three processes on the box and the kernel OOM-killed the app (2026-11-21,
 * 21:08:22Z). Machine-local and derived: it says nothing the rows do not.
 */
const DERIVED_STATE_MARKER = process.env['BRAIN_DERIVED_STATE_MARKER'] ?? path.join(os.tmpdir(), 'brain-derived-state-rebuilt');

function markDerivedStateRebuilt(): void {
  try {
    fs.writeFileSync(DERIVED_STATE_MARKER, `${process.pid} ${new Date().toISOString()}\n`);
  } catch (error) {
    console.warn(`[brain] could not mark the derived-state rebuild at ${DERIVED_STATE_MARKER}:`, error);
  }
}

async function continueBoot(migrations: MigrationReport): Promise<void> {
  const bootStarted = Date.now();
  // The gate, decided the moment cloud persistence is a proven fact and before
  // any of the work below. A deployment missing its token should cost a failed
  // boot in seconds — which somebody notices — rather than an open Brain.
  let gate: AccessGateConfig;
  try {
    gate = accessGateConfig({
      cloud:
        activeDatabaseConfig()?.provider === 'postgres' ||
        activeStorageConfig()?.provider === 'supabase',
    });
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error('');
    console.error('  Brain will not start unprotected.');
    console.error('');
    console.error(`  ${failure.message}`);
    if (failure instanceof AccessGateError && failure.detail) {
      console.error(`  ${failure.detail}`);
    }
    console.error('');
    serveMigrationFailure(failure);
    return;
  }

  // First boot creates Deal Dispatch; later boots only backfill missing layers
  // and re-create the folder tree.
  await seedIfEmpty();

  // The owner's intents (§128): written from the preserved owner release files the registry pins, verified by digest
  // chain, and every artifact bound to a superseded version recorded INVALIDATED. A failure is reported, never fatal:
  // a gate with no governing intent refuses claims rather than letting them through.
  try {
    const { seedOwnerIntents } = await import('./services/intent/gate.ts');
    const seeded = await seedOwnerIntents();
    console.log(`  Owner intents: ${seeded.inserted.length ? `inserted ${seeded.inserted.join(', ')}` : 'current'}; ${seeded.invalidated} artifact(s) newly invalidated${seeded.problems.length ? `; PROBLEMS: ${seeded.problems.join('; ')}` : ''}.`);
  } catch (error) {
    console.log(`  Owner intents could not be seeded: ${error instanceof Error ? error.message : String(error)}`);
  }

  /*
   * The design kernel's seed: what can be looked at, what is already known about
   * interfaces, and what this kernel can and cannot do.
   *
   * Idempotent by key on every boot, and it writes **no capability state** — only
   * a reading moves one of those, which is the separation `capabilities.ts`
   * exists to keep. A failure here is reported and does not stop the boot: a
   * kernel that could not seed is a design surface that cannot be evaluated,
   * never a Brain that cannot serve.
   */
  try {
    const design = await seedDesignKernel();
    console.log(
      `  Design kernel: ${design.surfaces} surface(s), ${design.patterns} pattern(s), ` +
        `${design.capabilities} declared capability(ies).`,
    );
  } catch (error) {
    console.log(
      `  Design kernel could not be seeded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // An extraction still marked in-flight was interrupted by a crash or a
  // restart. Mark it so, before anything can mistake a half-read document for a
  // readable one, and leave it available to reprocess.
  const interrupted = await recoverInterruptedExtractions();
  if (interrupted > 0) {
    console.log(
      `  ${interrupted} extraction run(s) were interrupted by the last shutdown and are ` +
        'marked INTERRUPTED. Reprocess those documents to read them.',
    );
  }

  // Same rule for research: a job that says RESEARCHING with no process behind
  // it is a lie, so it is closed as INTERRUPTED with its completed passes and
  // accepted fragments intact. Nothing restarts on its own — research spends the
  // user's quota, so resuming is their decision.
  const interruptedResearch = await recoverInterruptedResearch();
  if (interruptedResearch > 0) {
    console.log(
      `  ${interruptedResearch} research run(s) were interrupted by the last shutdown and are ` +
        'marked INTERRUPTED. Resume them to continue from the last completed pass.',
    );
  }

  // A folder import interrupted by the shutdown is paused rather than left
  // looking live. Nothing already imported is re-read when it resumes.
  const pausedImports = await recoverInterruptedImports();
  if (pausedImports > 0) {
    console.log(
      `  ${pausedImports} archive import(s) were interrupted and are paused. Resume them to ` +
        'continue with the files that were not reached.',
    );
  }

  // The first administrator, if this Brain has never had one. Runs before the
  // port opens, so an installation that cannot be signed into says so in the
  // boot log rather than at the first person who tries.
  const bootstrap = await bootstrapFirstAdmin();
  const identity: IdentityBanner = {
    accounts: await hasAnyAccount(),
    bootstrapped: bootstrap.created ? bootstrap.email : null,
    bootstrapReset: bootstrap.reset ? bootstrap.email : null,
    bootstrapNote: bootstrap.created || bootstrap.reset ? null : bootstrap.reason,
  };

  /*
   * The commercial providers this deployment selected (§54). Registering one
   * reads only whether it was chosen; whether it is usable is asked again on
   * every capability reading, and nothing here touches the network.
   */
  const providers = registerCommercialProviders();
  console.log(
    `  boot: commercial providers — messaging ${providers.messaging ?? 'none selected'}, ` +
      `billing ${providers.billing ?? 'none selected'}`,
  );

  console.log(`  boot: opening the port ${((Date.now() - bootStarted) / 1000).toFixed(1)}s after the cloud answered`);
  const server = buildApp(gate).listen(PORT, () => logBanner(migrations, gate, identity));
  server.on('error', onListenError);
  installShutdown(server);

  /*
   * Derived state is rebuilt at boot, so a file deleted or added while the
   * server was down is accounted for — and it is rebuilt *after* the port
   * opens, not before it.
   *
   * It used to gate the port. A recompute asks the document store about every
   * document in every project, and on 2026-09-24 Supabase Storage was degraded:
   * the database answered at 04:18:56, the boot then sat in this loop behind a
   * closed port, and the Brain served 503 for another quarter of an hour with
   * nothing wrong on its side. Every route that reads derived state already
   * recomputes the rows it needs (§6), and in cloud mode the runtime file is
   * not written at all (§18), so opening first costs a stale reading for the
   * length of this pass and nothing else. One project's failure is logged and
   * does not stop the rest.
   */
  /*
   * Everything below re-derives work from rows, and none of it is needed to
   * answer a request — so it runs after the port opens rather than before it.
   *
   * Deploy 342, 2026-09-24: the cloud proof held at 04:59:50, the design kernel
   * seeded at 05:00:01, and the port was still closed when flyctl gave up at
   * 05:04:12, with the recompute already moved behind the listen. What was left
   * between them was this: advancing every pending packet, re-driving every
   * dispatchable bin, repairing every launch — each a pass over rows, and each
   * slow on a degraded database. The order among them is unchanged, each is
   * timed so the next slow boot names itself, and one failing is logged rather
   * than stopping the rest: a step that cannot run leaves its rows exactly as
   * the next tick or completion will find them.
   */
  void (async () => {
    /*
     * The window the previous process left unserved, written first so the
     * no-show pass never charges a surface for a fire that arrived while the
     * machine was being replaced (`services/infra/incidents.ts`), and the
     * recorder that turns every later infrastructure failure into a row.
     */
    startInfraIncidentRecorder();
    const restart = await afterListenStep('record the restart window', () => recordProcessStart());
    if (restart?.gapMs !== null && restart?.gapMs !== undefined) {
      console.log(`  the previous process was last alive ${(restart.gapMs / 1000).toFixed(0)}s before this one listened`);
    }

    // Worker-driven packets resume differently, and the difference is the point.
    // A push-model research run needs a process to continue it, so an interrupted
    // one is closed and left for a person. A pulled packet's next step is a
    // function of its rows, so re-deriving it *is* resuming it — and if the
    // shutdown happened between a completion and the enqueue that should have
    // followed, this is what closes that gap.
    //
    // Nothing is spent by this. It queues work; a worker still has to claim it,
    // and a plan a person has not approved stays exactly where it is.
    // Start the deliverable proof now, so capability readings have it settled
    // before any page asks (they never wait on it). Not awaited.
    void import('./services/cash/deliverables/capabilities.ts')
      .then((module) => module.proveCapabilities())
      .catch((error) => console.error('[brain] the deliverable proof failed:', error));
    //
    // After the boot grace, not now (2026-11-14): on a restart this pass ran
    // past its 90 s bound in exactly the window the release's after-restart
    // verification measures, and it held the event loop the /healthz check
    // waits on. Its result is a function of rows, so later converges.
    afterBootGrace('resume worker-driven packets', () => {
      void afterListenStep('resume worker-driven packets', resumePulledPackets).then((resumed) => {
        if ((resumed ?? 0) > 0) {
          console.log(`  ${resumed} worker-driven research packet(s) picked back up from their rows`);
        }
      });
    });

    // Dispatch intent the last shutdown never sent.
    //
    // The outbox is the reason a crash between "this bin is ready" and "a worker
    // was started for it" loses nothing: the intent is a row, it is still there,
    // and the first tick after boot sends it. This call only makes that visible
    // in the telemetry, so a restart appears in the record rather than being
    // inferred from a gap in it.
    const redriven = (await afterListenStep('re-drive dispatch', recoverDispatchAtBoot)) ?? 0;
    if (redriven > 0) {
      console.log(`  ${redriven} ready bin(s) had no dispatch intent and now do`);
    }

    // The dispatcher itself. A plain interval, no model, and nothing waiting on a
    // socket: it reads two indexed tables and occasionally makes one HTTP call.
    // An idle Brain spends essentially nothing here.
    startDispatcher();

    /*
     * The factory's own loop, beside the dispatcher.
     *
     * It creates no workers and runs no commands: each tick reads what a worker
     * finished, believes the forge rather than the worker about what is in the
     * repository, and makes the next stage available as a bin. That is why it is
     * safe on a machine with no checkout, and why a campaign keeps moving while the
     * session that submitted it is long gone.
     *
     * Twenty seconds matters more than it looks: a worker's activation lasts minutes,
     * so a stage that becomes ready inside one is taken by the worker that is still
     * there — which is how a whole campaign finishes inside one firing instead of one
     * stage per firing.
     */
    startFactoryRemoteLoop();

    /*
     * The free research lane (§85): commercial research Claude routines no
     * longer take, answered by the cheap lane's free models through the same
     * queue, tools and gates. Off when no cheap lane is configured.
     */
    startFreeLaneLoop();

    /*
     * One reading of Brain's own parts, if the last one is no longer about this
     * system.
     *
     * Derived rather than hooked: `scanIfStale` compares the running revision and
     * the applied schema against the last recorded reading, so a deployment and a
     * migration both make it due without either of them having to remember to
     * call anything. That is the correction §24, §27 and §30 all record — a hook
     * fixes one entrance, and the rows reach every entrance plus the ones already
     * stale.
     *
     * Deliberately not awaited and deliberately not fatal. It walks the source
     * tree, which is fast and is not worth delaying the first request for, and a
     * Brain whose self-model could not be read must still serve — a self-model is
     * a reading *about* the system and never a precondition of it.
     */
    /*
     * Deliberately after a delay rather than immediately.
     *
     * The scan walks the source tree and writes a row per component — around six
     * hundred statements on this Brain — and §27 records six production failures
     * whose common feature is the database being busy during or just after a
     * restart. None of them was caused by this, and adding six hundred statements
     * to the boot window of a system with that history is a risk with no upside:
     * the reading is just as true a minute later, and the deploy's own
     * verification runs in exactly the window this stays out of.
     *
     * `unref` so it never holds the process open — a Brain shutting down should
     * not wait to find out about itself.
     */
    // Since 2026-11-14 the delay is the boot grace rather than a minute: a
    // minute in was still inside the after-restart verification, and the
    // scan's thousand-odd row updates were the costliest statements of the
    // restarted process's first five minutes.
    afterBootGrace('the self-model scan', () => {
      void scanIfStale()
        .then((report) => {
          if (report && report.drift.length > 0) {
            console.log(
              `  Self-model      ${report.drift.length} level(s) moved since the last reading`,
            );
          }
        })
        .catch((error: unknown) => {
          console.warn(
            `  Self-model      could not be read: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
    }, 2 * BOOT_GRACE_STAGGER_MS);

    /*
     * Russell's loop, beside the dispatcher and after recovery.
     *
     * Here rather than anywhere else because the requirement is that Russell
     * keeps working while nobody is on the site and the laptop is closed — so it
     * has to belong to the server process, not to a browser tab, a coding
     * session or a cron on somebody's machine.
     *
     * A half-built launch is finished before it starts ticking. `repairLaunches`
     * is the same function the launcher uses, re-entered: whichever step a crash
     * left missing is the step that runs, and a second implementation of a
     * recovery path is the one nobody tests.
     */
    await afterListenStep('GB2 initialization', provisionSystemCommercialDiscoveryAuthority);
    const repaired = (await afterListenStep('repair launches', repairLaunches)) ?? {
      completed: [],
      orphaned: [],
    };
    if (repaired.completed.length > 0 || repaired.orphaned.length > 0) {
      console.log(
        `  Russell: ${repaired.completed.length} mission(s) finished launching, ` +
          `${repaired.orphaned.length} orphaned`,
      );
    }
    startRussell(`brain:${process.pid}`);

    /*
     * Commercial knowledge (§122): public datasets read into the world model
     * and filed where plans read them, on its own clock after the boot grace.
     */
    afterBootGrace('commercial knowledge', () => {
      void import('./services/knowledge/pipeline.ts').then(({ startCommercialKnowledgeLoop }) =>
        startCommercialKnowledgeLoop(() => databasePressure().state === 'SHEDDING'),
      );
    }, BOOT_GRACE_STAGGER_MS * 2);

    /*
     * The connected site's delta feed.
     *
     * Beside Russell's loop rather than inside it, and for the reason the
     * dispatcher is separate too: this is two indexed queries on a five-second
     * cadence, and folding it into a claimed thirty-second cycle would make a
     * site's view of its own records as slow as the slowest thing in that cycle.
     * It writes nothing when nothing has changed.
     */
    startConnectRefresh();

    /*
     * The integration registry's clock (§103): an hourly health check and an
     * hourly Neighbor Card pass, cadenced from their last recorded rows so a
     * restart neither skips nor repeats them.
     */
    startIntegrationsLoop();

    // Documents that have never been read are queued now, so a folder dropped in
    // while the server was down becomes auditable without anyone asking.
    const unread = (await afterListenStep('queue unread documents', queueUnreadDocuments)) ?? 0;
    if (unread > 0) console.log(`  reading ${unread} document(s) in the background`);

    // After the boot grace (2026-11-14): 88 s of recomputing every project in
    // the after-restart verification's window. Every route that reads derived
    // state recomputes the rows it needs (§6), so nothing waits on this.
    afterBootGrace('rebuild derived state', () => {
      void afterListenStep('rebuild derived state', async () => {
        for (const project of await listProjects()) {
          try {
            await recomputeProject(project.id);
            if (writesRuntimeSnapshot()) await writeProjectState(project.id);
          } catch (error) {
            console.error(`[brain] boot recompute of ${project.id} failed; serving on:`, error);
          }
        }
        // One runtime file, so it describes the project the app opens on.
        const primary = await getDefaultProject();
        if (primary && writesRuntimeSnapshot()) await writeProjectState(primary.id);
        markDerivedStateRebuilt();
      });
    }, BOOT_GRACE_STAGGER_MS);
  })().catch((error: unknown) => {
    console.error('[brain] the after-listen recovery could not run; serving on:', error);
  });
}

// A rejection nothing caught is one request's failure, not the Brain's. Node 22
// ends the process on one, and on 2026-09-24 that turned a pool timeout inside
// one OAuth request into an exit mid-deploy and a reboot into a 544. Every
// route catches its own now (routes/escape.ts); this is the backstop, and it
// logs loudly rather than swallowing, because a rejection reaching it is a
// missing catch somebody should add.
process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[brain] an unhandled rejection reached the process; serving on:', reason);
});

await main();
