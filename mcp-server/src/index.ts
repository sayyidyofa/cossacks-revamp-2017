#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createCossacksMcpServer } from "./server";

async function main() {
  const server = createCossacksMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[cossacks-mcp] Fatal error:", err);
  process.exit(1);
});
