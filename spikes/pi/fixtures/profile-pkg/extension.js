export default function (pi) {
  pi.registerTool({
    name: "profile_tool",
    label: "Profile tool",
    description: "Tool registered by the spike profile package",
    parameters: { type: "object", properties: {} },
    async execute() {
      return {
        content: [{ type: "text", text: "profile_tool ran" }],
        details: {},
      };
    },
  });
}
