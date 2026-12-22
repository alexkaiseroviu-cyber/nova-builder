import { loadDotEnvFile } from "./env.js";
import { createGatewayServer } from "./server.js";

loadDotEnvFile();

const host = process.env.NOVA_GATEWAY_HOST || "127.0.0.1";
const port = Number(process.env.NOVA_GATEWAY_PORT || 8787);

const { server, registry, runtimeManager, buildEngine, postgresAdapter, gitManager, verificationRunner, sandboxManager } =
  createGatewayServer({ host, port });

server.listen(port, host, () => {
  const providerIds = registry
    .list()
    .map((p) => p.id)
    .join(", ");
  console.log(
    `[NOVA Gateway] Listening on http://${host}:${port} (AI providers: ${providerIds} | Local Runtime Engine enabled)`
  );
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  buildEngine.disposeAll();
  gitManager.disposeAll();
  verificationRunner.disposeAll();
  void Promise.allSettled([
    runtimeManager.shutdownAll(),
    sandboxManager.shutdownAll(),
    postgresAdapter.disposeAll(),
  ]).finally(() => {
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
