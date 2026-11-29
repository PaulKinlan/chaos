// Conformance tests: GET /health
// Verifies the health endpoint returns expected status and version info.

import { expect, test } from "vitest";
import { getBaseUrl } from "./helpers.ts";

test("GET /health returns 200 with status ok and version", async () => {
  const base = getBaseUrl();
  const resp = await fetch(`${base}/health`);
  expect(resp.status).toBe(200);

  const data = (await resp.json()) as { status: string; version: string };
  expect(data.status).toBe("ok");
  expect(data.version).toBeDefined();
  expect(typeof data.version).toBe("string");
});

test("GET /health includes kv and websockets fields", async () => {
  const base = getBaseUrl();
  const resp = await fetch(`${base}/health`);
  expect(resp.status).toBe(200);

  const data = (await resp.json()) as {
    kv: boolean;
    websockets: number;
    uptime: number;
  };
  expect(typeof data.kv).toBe("boolean");
  expect(typeof data.websockets).toBe("number");
  expect(typeof data.uptime).toBe("number");
});
