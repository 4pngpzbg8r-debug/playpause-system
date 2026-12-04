export type OfflineOperationStatus = "pending" | "blocked";

export interface OfflineOperation {
  id: string;
  actorId: string;
  path: string;
  method: string;
  body: string;
  contentType: string;
  idempotencyKey: string;
  fingerprint: string;
  createdAt: number;
  attempts: number;
  status: OfflineOperationStatus;
  lastError: string | null;
}

const databaseName = "playpause-offline-outbox";
const databaseVersion = 1;
const storeName = "operations";
const maxBodyLength = 256_000;
const maxOperationsPerActor = 300;

export function offlineOperationId(actorId: string, fingerprint: string) {
  return `${actorId}:${fingerprint}`;
}

export function isQueueableMutation(input: {
  actorId: string | null;
  path: string;
  method: string;
  contentType: string;
  body: BodyInit | null | undefined;
  idempotencyKey: string | null;
  fingerprint: string | null;
}): input is typeof input & {
  actorId: string;
  body: string;
  idempotencyKey: string;
  fingerprint: string;
} {
  if (!input.actorId || !input.idempotencyKey || !input.path.startsWith("/api/public/"))
    return false;
  if (!input.fingerprint) return false;
  if (/^\/api\/public\/(?:auth|team)\//.test(input.path)) return false;
  if (["GET", "HEAD", "OPTIONS"].includes(input.method.toUpperCase())) return false;
  return (
    input.contentType.toLowerCase().includes("application/json") &&
    typeof input.body === "string" &&
    isJsonQueueableBody(input.body)
  );
}

export function isJsonQueueableBody(body: string) {
  if (!body.length || body.length > maxBodyLength) return false;
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined")
    return Promise.reject(new Error("IndexedDB is unavailable."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, databaseVersion);
    let settled = false;
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(storeName)) {
        const store = database.createObjectStore(storeName, { keyPath: "id" });
        store.createIndex("actorId", "actorId", { unique: false });
      }
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(request.error || new Error("Could not open offline storage."));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Offline storage upgrade is blocked by another open tab."));
    };
    request.onsuccess = () => {
      if (settled) request.result.close();
      else {
        settled = true;
        resolve(request.result);
      }
    };
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error || new Error("Offline storage transaction failed."));
    transaction.onabort = () =>
      reject(transaction.error || new Error("Offline storage transaction was aborted."));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Offline storage request failed."));
  });
}

function signalOutboxChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("playpause:outbox-changed"));
}

export async function enqueueOfflineOperation(input: {
  actorId: string;
  path: string;
  method: string;
  body: string;
  contentType: string;
  idempotencyKey: string;
  fingerprint: string;
}): Promise<OfflineOperation> {
  const operation: OfflineOperation = {
    ...input,
    id: offlineOperationId(input.actorId, input.fingerprint),
    createdAt: Date.now(),
    attempts: 0,
    status: "pending",
    lastError: null,
  };
  const database = await openDatabase();
  try {
    const read = database.transaction(storeName, "readonly");
    const readComplete = transactionComplete(read);
    const [existing] = await Promise.all([
      requestResult(read.objectStore(storeName).get(operation.id)) as Promise<
        OfflineOperation | undefined
      >,
      readComplete,
    ]);
    if (
      existing &&
      (existing.path !== input.path ||
        existing.method !== input.method ||
        existing.body !== input.body ||
        existing.contentType !== input.contentType)
    ) {
      throw new Error(
        "This idempotency key is already associated with a different offline operation.",
      );
    }
    if (!existing) {
      const count = database.transaction(storeName, "readonly");
      const countComplete = transactionComplete(count);
      const [actorOperations] = await Promise.all([
        requestResult(
          count.objectStore(storeName).index("actorId").getAll(input.actorId),
        ) as Promise<OfflineOperation[]>,
        countComplete,
      ]);
      if (actorOperations.length >= maxOperationsPerActor)
        throw new Error("The offline queue is full for this account.");
    }

    const transaction = database.transaction(storeName, "readwrite");
    const complete = transactionComplete(transaction);
    transaction.objectStore(storeName).put(existing || operation);
    await complete;
    signalOutboxChanged();
    return existing || operation;
  } finally {
    database.close();
  }
}

export async function listOfflineOperations(actorId: string): Promise<OfflineOperation[]> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(storeName, "readonly");
    const complete = transactionComplete(transaction);
    const [operations] = await Promise.all([
      requestResult(transaction.objectStore(storeName).index("actorId").getAll(actorId)) as Promise<
        OfflineOperation[]
      >,
      complete,
    ]);
    return operations.sort(
      (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
  } finally {
    database.close();
  }
}

export async function updateOfflineOperation(operation: OfflineOperation): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(storeName, "readwrite");
    const complete = transactionComplete(transaction);
    transaction.objectStore(storeName).put(operation);
    await complete;
    signalOutboxChanged();
  } finally {
    database.close();
  }
}

export async function removeOfflineOperation(id: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(storeName, "readwrite");
    const complete = transactionComplete(transaction);
    transaction.objectStore(storeName).delete(id);
    await complete;
    signalOutboxChanged();
  } finally {
    database.close();
  }
}
