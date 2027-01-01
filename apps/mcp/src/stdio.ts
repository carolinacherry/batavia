import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createContext } from "./context";
import { createMcpServer } from "./mcp";
import { agentService } from "./service";

const ctx = createContext();
const auth = ctx.authAgent(process.env.AGENT_TOKEN);
if ("refused" in auth) {
  console.error(auth.refused.startsWith("This key expired") ? auth.refused : "AGENT_TOKEN is missing, unknown or revoked. Make a key in the app under Agents, then: claude mcp add batavia -e AGENT_TOKEN=<key> -- node apps/mcp/dist/stdio.js");
  process.exit(1);
}
const agent = auth.agent;
// The key is checked again on every call, as over HTTP: a pause, revocation or expiry in the app stops a session that is already running.
const svc = agentService(ctx, agent.id);
const checked = new Proxy(svc, {
  get: (target, name) => {
    const value = Reflect.get(target, name);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => {
      const now = ctx.authAgent(process.env.AGENT_TOKEN);
      if ("refused" in now) throw new Error(now.refused);
      return value.apply(target, args);
    };
  },
});
const server = createMcpServer(checked, agent.name);
await server.connect(new StdioServerTransport());
console.error("Batavia MCP (stdio) ready as " + agent.name);
