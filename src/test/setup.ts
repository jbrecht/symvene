import { beforeEach, vi } from "vitest";

// Unit tests must never reach the Anthropic or Voyage APIs (both go through fetch), so any
// network call fails instead of spending money on a real key. Stubbed at the top level too,
// because a client built at a test file's top level or in beforeAll captures fetch before
// any beforeEach runs; beforeEach then gives each test a fresh mock.
const blockedFetch = () =>
  vi.fn(() => Promise.reject(new Error("Network access is disabled in unit tests.")));

vi.stubGlobal("fetch", blockedFetch());
beforeEach(() => {
  vi.stubGlobal("fetch", blockedFetch());
});
