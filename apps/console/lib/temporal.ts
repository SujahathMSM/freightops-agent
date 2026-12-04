import { Client, Connection } from "@temporalio/client";

// One connection per server process. Next dev reloads modules, so park it on globalThis.
const g = globalThis as unknown as { temporalClient?: Promise<Client> };

export function temporal(): Promise<Client> {
  g.temporalClient ??= Connection.connect({ address: process.env.TEMPORAL_ADDRESS ?? "localhost:7233" }).then(
    (connection) => new Client({ connection, namespace: process.env.TEMPORAL_NAMESPACE ?? "default" }),
  );
  return g.temporalClient;
}

export const TASK_QUEUE = "invoices";
