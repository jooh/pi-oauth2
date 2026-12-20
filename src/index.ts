import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getAgentDir,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { schema } from "./config.ts";
import { makeProvider, reserved } from "./provider.ts";

export default function activate(pi: ExtensionAPI) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(join(getAgentDir(), "oauth2.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw Error("Cannot read oauth2.json. Check permissions and JSON syntax.");
  }
  if (
    !raw?.providers ||
    typeof raw.providers !== "object" ||
    Array.isArray(raw.providers)
  )
    throw Error("Expected a providers object in oauth2.json");
  let notify = (message: string) => console.warn(message);
  pi.on("session_start", (_, ctx) => {
    if (ctx.hasUI) notify = (message) => ctx.ui.notify(message, "warning");
  });
  const providers: string[] = [];
  for (const [id, value] of Object.entries(raw.providers)) {
    const result = schema.safeParse(value);
    if (!/^[a-z][a-z0-9_-]*$/.test(id) || reserved.has(id) || !result.success) {
      notify(
        "Skipping invalid or reserved oauth2.json provider: " +
          JSON.stringify(id) +
          " " +
          (result.error?.issues.map((i) => i.path.join(".")).join(", ") ?? ""),
      );
      continue;
    }
    pi.registerProvider(
      makeProvider(id, result.data, (message) => notify(message)),
    );
    providers.push(id);
  }
  pi.registerCommand("oauth2-refresh", {
    description: "Reload OAuth model lists",
    async handler(_, ctx) {
      const result = await ctx.modelRegistry.refresh({
        providers,
        force: true,
        signal: AbortSignal.timeout(15000),
      });
      if (result.aborted || result.errors.size)
        notify("OAuth discovery incomplete. Check connectivity and /login.");
      else ctx.ui.notify("OAuth refresh finished. Check /model.", "info");
    },
  });
}
