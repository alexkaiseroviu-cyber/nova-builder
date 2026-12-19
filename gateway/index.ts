import { loadDotEnvFile } from "./env.js";
import { createGatewayServer } from "./server.js";

loadDotEnvFile();

const host = process.env.NOVA_GATEWAY_HOST || "127.0.0.1";
const port = Number(process.env.NOVA_GATEWAY_PORT || 8787);

const { server, registry } = createGatewayServer({ host, port });

server.listen(port, host, () => {
  const providerIds = registry
    .list()
    .map((p) => p.id)
    .join(", ");
  console.log(
    `[NOVA AI Gateway] Listening on http://${host}:${port} (providers: ${providerIds})`
  );
});

function shutdown() {
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
