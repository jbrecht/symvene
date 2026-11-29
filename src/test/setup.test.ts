import { describe, expect, it } from "vitest";
import { makeClient } from "../engine/client";
import { embed } from "../engine/voyage";

// Built before any beforeEach runs, so this captures whatever fetch the file was imported with.
const moduleScopeClient = makeClient("fake-key");

const ping = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };

describe("test setup", () => {
  it("blocks Voyage calls", async () => {
    await expect(embed("fake-key", ["hello"], "query")).rejects.toThrow(/Network access is disabled/);
  });

  it("blocks Anthropic calls", async () => {
    const client = makeClient("fake-key");
    await expect(client.messages.create(ping, { maxRetries: 0 })).rejects.toThrow();
    expect(fetch).toHaveBeenCalled();
  });

  it("blocks Anthropic calls from a client built at a test file's top level", async () => {
    const err = await moduleScopeClient.messages.create(ping, { maxRetries: 0 }).catch((e) => e);
    expect(String(err?.cause ?? err)).toMatch(/Network access is disabled/);
  });
});
