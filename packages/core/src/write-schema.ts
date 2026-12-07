import { writeFileSync } from "node:fs";
import { configJsonSchema } from "./review-config.ts";

writeFileSync(
  new URL("../crunch-it.schema.json", import.meta.url),
  `${JSON.stringify(configJsonSchema(), null, 2)}\n`,
);
