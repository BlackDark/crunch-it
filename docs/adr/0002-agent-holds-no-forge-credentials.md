# The agent holds no Forge credentials

pi runs in a child process that gets only the model API key. It reads the checkout and calls our custom tools (`get_diff`, `list_threads`, `submit_finding`). The worker owns every Forge call. A prompt injection in a Change Request can therefore corrupt a Review, but cannot post, approve, resolve or read other Projects. Features that need more access, such as cross-project context, add worker-mediated tools, never a token inside the agent.
