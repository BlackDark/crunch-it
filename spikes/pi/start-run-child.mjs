import { createRunSession } from "./lib.mjs";

const input = JSON.parse(process.env.SPIKE_INPUT);
const { session, extensionsResult, resourceLoader } =
  await createRunSession(input);
let probe;
try {
  await fetch("http://127.0.0.1:59999/");
  probe = "network reachable";
} catch (error) {
  probe = String(error.cause?.message ?? error.message);
}
console.log(
  JSON.stringify({
    tools: extensionsResult.extensions.flatMap((e) => [...e.tools.keys()]),
    skills: resourceLoader.getSkills().skills.map((s) => s.name),
    errors: extensionsResult.errors,
    probe,
  }),
);
session.dispose();
