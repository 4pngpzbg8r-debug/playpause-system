import { describe, expect, it } from "vitest";
import { isQueueableMutation, offlineOperationId } from "@/client/offlineOutbox";

describe("offline outbox eligibility", () => {
  const base = {
    actorId: "user-1",
    path: "/api/public/kids/tickets",
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify({ customerName: "Test" }),
    idempotencyKey: "operation-1",
    fingerprint: "request-fingerprint-1",
  };

  it("queues only account-scoped, idempotent public JSON mutations", () => {
    expect(isQueueableMutation(base)).toBe(true);
    expect(offlineOperationId("user-1", "request-fingerprint-1")).not.toBe(
      offlineOperationId("user-2", "request-fingerprint-1"),
    );
  });

  it.each([
    { ...base, actorId: null },
    { ...base, idempotencyKey: null },
    { ...base, method: "GET" },
    { ...base, path: "/api/auth/login" },
    { ...base, path: "/api/public/team/local-users" },
    { ...base, path: "/api/public/team/users/user-1/local-password" },
    { ...base, contentType: "multipart/form-data", body: new FormData() },
    { ...base, body: "not-json" },
    { ...base, body: " ".repeat(256_001) },
  ])("rejects unsupported queued requests", (input) => {
    expect(isQueueableMutation(input)).toBe(false);
  });
});
