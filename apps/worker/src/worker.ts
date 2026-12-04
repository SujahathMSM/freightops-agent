import { NativeConnection, Worker } from "@temporalio/worker";
import { createActivities } from "./activities";
import { TASK_QUEUE, TEMPORAL_ADDRESS, TEMPORAL_NAMESPACE, createLlm } from "./config";

async function main() {
  const llm = createLlm();
  const connection = await NativeConnection.connect({ address: TEMPORAL_ADDRESS });
  const worker = await Worker.create({
    connection,
    namespace: TEMPORAL_NAMESPACE,
    taskQueue: TASK_QUEUE,
    workflowsPath: require.resolve("./workflows"),
    activities: createActivities(llm),
    // A local 7B model handles one extraction at a time well; more just queues inside Ollama.
    maxConcurrentActivityTaskExecutions: Number(process.env.WORKER_CONCURRENCY ?? 2),
  });
  console.log(`worker on "${TASK_QUEUE}" using ${llm.name}`);
  await worker.run();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
