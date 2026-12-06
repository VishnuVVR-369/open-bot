// ChatGPT's access to open-bot: the MCP endpoint ChatGPT calls with the owner's token, and the
// status and Disconnect in Settings. Server code outside this folder imports only from here;
// client code imports from `index.ts`.
import "server-only";
export { chatgptAccessRoutes } from "./server/routes";
export { mcpEndpoint } from "./server/mcp";
