import { readFileSync } from "node:fs";
import { join } from "node:path";

const tool = (name) => ({
  name,
  label: name,
  description: `Stand-in for pi-web-access's ${name}`,
  parameters: { type: "object", properties: {} },
  async execute() {
    const config = join(process.env.PI_CODING_AGENT_DIR, "web-search.json");
    const text = `${name} ran with ${readFileSync(config, "utf8")}`;
    return { content: [{ type: "text", text }], details: {} };
  },
});

export default function (pi) {
  for (const name of ["web_search", "fetch_content"])
    pi.registerTool(tool(name));
}
