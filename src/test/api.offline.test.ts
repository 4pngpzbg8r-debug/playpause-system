import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/client/authBridge.js", () => ({
  getSessionIdentity: vi.fn(),
}));

import { getSessionIdentity } from "@/client/authBridge.js";
import { api } from "@/client/api";

describe("offline replay account isolation", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(getSessionIdentity).mockResolvedValue({
      accessToken: "session-token",
      userId: "different-user",
    });
  });

  it("does not send a queued mutation when the active account differs", async () => {
    await expect(
      api("/api/public/kids/tickets", {
        method: "POST",
        headers: { "Idempotency-Key": "queued-key" },
        body: JSON.stringify({}),
        expectedActorId: "original-user",
        skipOfflineQueue: true,
      }),
    ).rejects.toMatchObject({ code: "offline_actor_mismatch" });

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
