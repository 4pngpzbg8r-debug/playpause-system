import { authUserId } from "./authBridge.js";
import { ApiError, api } from "./api.js";
import {
  listOfflineOperations,
  removeOfflineOperation,
  updateOfflineOperation,
} from "./offlineOutbox.js";

export async function replayOfflineOutbox(actorId: string, retryBlocked = false) {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { synced: 0, blocked: 0, errors: [] as string[] };
  }

  const currentActorId = await authUserId();
  if (currentActorId !== actorId) return { synced: 0, blocked: 0, errors: [] as string[] };

  const operations = await listOfflineOperations(actorId);
  let synced = 0;
  const errors: string[] = [];

  for (const operation of operations) {
    if (operation.status === "blocked" && !retryBlocked) break;
    if ((await authUserId()) !== actorId) break;

    try {
      await api(operation.path, {
        method: operation.method,
        headers: {
          "Content-Type": operation.contentType,
          "Idempotency-Key": operation.idempotencyKey,
        },
        body: operation.body,
        expectedActorId: actorId,
        skipOfflineQueue: true,
      });
      await removeOfflineOperation(operation.id);
      synced += 1;
    } catch (error) {
      if (error instanceof ApiError && error.code === "offline_actor_mismatch") break;
      const message =
        error instanceof Error ? error.message : "The server did not confirm this operation.";
      const isPermanent =
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429;
      await updateOfflineOperation({
        ...operation,
        attempts: operation.attempts + 1,
        status: isPermanent ? "blocked" : "pending",
        lastError: message,
      });
      errors.push(message);
      break;
    }
  }

  const remaining = await listOfflineOperations(actorId);
  return {
    synced,
    blocked: remaining.filter((operation) => operation.status === "blocked").length,
    errors,
  };
}
