import { describe, expect, test } from "vitest";
import {
  authedFetch,
  getBaseUrl,
  legacyAuthedFetch,
  register,
  registerLegacy,
} from "./helpers.ts";

describe("inbound attachment endpoint fails closed", () => {
  const base = getBaseUrl();
  const path = "/messages/unknown-message/attachments/unknown-attachment";

  test("rejects unauthenticated retrieval", async () => {
    const response = await fetch(`${base}${path}`);
    expect(response.status).toBe(401);
  });

  test("rejects legacy bearer-only retrieval", async () => {
    const legacy = await registerLegacy();
    const response = await legacyAuthedFetch(
      `${base}${path}`,
      { method: "GET" },
      legacy.apiKey,
    );
    expect(response.status).toBe(401);
  });

  test("signed unknown descriptors return 404 without provider access", async () => {
    const credentials = await register();
    const response = await authedFetch(
      `${base}${path}`,
      { method: "GET" },
      credentials,
    );
    expect(response.status).toBe(404);
  });
});
