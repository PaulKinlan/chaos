// MCP Server Handler unit tests
// Tests the JSON-RPC handling, session management, and response correlation

import { describe, expect, test } from "vitest";
import { handleMcpPost, handleMcpResponse } from "../channels/mcp.ts";
import type { UserSession } from "../auth.ts";

// ── Helpers ──

function createMockSession(): UserSession {
  return {
    userId: "test-user-123",
    apiKey: "test-api-key-123",
    createdAt: new Date().toISOString(),
    channels: [],
  };
}

function createJsonRpcRequest(
  method: string,
  params?: unknown,
  id?: string | number,
) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: id ?? 1,
    method,
    params,
  });
}

function createRequest(
  body: string,
  headers: Record<string, string> = {},
): Request {
  return new Request("https://relay.example.com/mcp/agent-123", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body,
  });
}

// ── Tests ──

describe("MCP handler tests", () => {
  const session = createMockSession();

  test("initialize returns protocol version and capabilities", async () => {
    const req = createRequest(
      createJsonRpcRequest("initialize", {
        protocolVersion: "2025-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      }),
    );

    const resp = await handleMcpPost("agent-123", req, session);
    expect(resp.status).toBe(200);

    const body = (await resp.json()) as {
      jsonrpc: string;
      id: number;
      result: {
        protocolVersion: string;
        capabilities: unknown;
        serverInfo: { name: string };
      };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body.result).toBeDefined();
    expect(body.result.protocolVersion).toBe("2025-11-05");
    expect(body.result.capabilities).toBeDefined();
    expect(body.result.serverInfo).toBeDefined();
    expect(body.result.serverInfo.name).toBe("chaos-agent-agent-123");

    const mcpSessionId = resp.headers.get("Mcp-Session-Id");
    expect(mcpSessionId).toBeTruthy();
  });

  test("tools/list returns built-in tools", async () => {
    const req = createRequest(createJsonRpcRequest("tools/list"));

    const resp = await handleMcpPost("agent-123", req, session);
    expect(resp.status).toBe(200);

    const body = (await resp.json()) as {
      jsonrpc: string;
      result: { tools: Array<{ name: string }> };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.result).toBeDefined();
    expect(body.result.tools).toBeDefined();

    const toolNames = body.result.tools.map((t) => t.name);
    expect(toolNames).toContain("chat");
    expect(toolNames).toContain("delegate_task");
    expect(toolNames).toContain("read_memory");
    expect(toolNames).toContain("write_memory");
    expect(toolNames).toContain("list_files");
    expect(toolNames).toContain("get_status");
    expect(toolNames).toContain("list_artifacts");
    expect(toolNames).toContain("read_artifact");
  });

  test("tools/list returns tools with valid JSON Schema", async () => {
    const req = createRequest(createJsonRpcRequest("tools/list"));
    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as {
      result: {
        tools: Array<{
          name: string;
          description: string;
          inputSchema: { type: string };
        }>;
      };
    };

    for (const tool of body.result.tools) {
      expect(tool.name).toBeDefined();
      expect(tool.description).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  test("resources/list returns agent resources", async () => {
    const req = createRequest(createJsonRpcRequest("resources/list"));
    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as {
      result: { resources: Array<{ uri: string }> };
    };

    expect(body.result).toBeDefined();
    expect(body.result.resources).toBeDefined();
    expect(body.result.resources.length).toBeGreaterThanOrEqual(2);

    const uris = body.result.resources.map((r) => r.uri);
    expect(uris).toContain("chaos://agent/agent-123/activity");
    expect(uris).toContain("chaos://agent/agent-123/claudemd");
  });

  test("prompts/list returns prompt templates", async () => {
    const req = createRequest(createJsonRpcRequest("prompts/list"));
    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as {
      result: { prompts: unknown[] };
    };

    expect(body.result).toBeDefined();
    expect(body.result.prompts).toBeDefined();
    expect(body.result.prompts.length).toBeGreaterThanOrEqual(2);
  });

  test("ping returns empty result", async () => {
    const req = createRequest(createJsonRpcRequest("ping"));
    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as {
      jsonrpc: string;
      result: unknown;
    };

    expect(body.jsonrpc).toBe("2.0");
    expect(body.result).toBeDefined();
  });

  test("unknown method returns -32601", async () => {
    const req = createRequest(createJsonRpcRequest("nonexistent/method"));
    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as {
      jsonrpc: string;
      error: { code: number };
    };

    expect(body.jsonrpc).toBe("2.0");
    expect(body.error).toBeDefined();
    expect(body.error.code).toBe(-32601);
  });

  test("invalid JSON returns -32700", async () => {
    const req = new Request("https://relay.example.com/mcp/agent-123", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not valid json",
    });

    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as { error: { code: number } };

    expect(resp.status).toBe(400);
    expect(body.error.code).toBe(-32700);
  });

  test("tools/call without extension returns offline error", async () => {
    const req = createRequest(
      createJsonRpcRequest("tools/call", {
        name: "chat",
        arguments: { message: "Hello" },
      }),
    );

    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as {
      error: { code: number; message: string };
    };

    expect(body.error).toBeDefined();
    expect(body.error.code).toBe(-32000);
    expect(body.error.message).toContain("offline");
  });

  test("tools/call without tool name returns -32602", async () => {
    const req = createRequest(createJsonRpcRequest("tools/call", {}));
    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as { error: { code: number } };

    expect(body.error).toBeDefined();
    expect(body.error.code).toBe(-32602);
  });

  test("batch request handles multiple JSON-RPC requests", async () => {
    const batch = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "resources/list" },
      { jsonrpc: "2.0", id: 3, method: "ping" },
    ]);
    const req = new Request("https://relay.example.com/mcp/agent-123", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: batch,
    });

    const resp = await handleMcpPost("agent-123", req, session);
    const body = (await resp.json()) as Array<{ id: number }>;

    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(3);
    expect(body[0].id).toBe(1);
    expect(body[1].id).toBe(2);
    expect(body[2].id).toBe(3);
  });

  test("notification (no id) returns 202", async () => {
    const req = createRequest(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    );

    const resp = await handleMcpPost("agent-123", req, session);
    expect(resp.status).toBe(202);
  });

  test("handleMcpResponse resolves pending requests", () => {
    expect(() =>
      handleMcpResponse("unknown-id", {
        jsonrpc: "2.0",
        id: 1,
        result: { ok: true },
      })
    ).not.toThrow();
  });
});
