import { LaunchProps, Toast, showHUD, showToast } from "@raycast/api";
import { parsePortArguments } from "./lib/ports";
import { killProcess, PermissionDeniedError, scanPorts } from "./lib/system";

export default async function KillPort(props: LaunchProps<{ arguments: Arguments.KillPort }>) {
  const { ports, invalid } = parsePortArguments(props.arguments.ports);
  if (ports.length === 0) {
    await showToast({
      style: Toast.Style.Failure,
      title: "Invalid port",
      message: `Enter port numbers between 1 and 65535, e.g. "3000 5173".${invalid.length ? ` Got: ${invalid.join(" ")}` : ""}`,
    });
    return;
  }

  const listening = (await scanPorts()).filter((info) => ports.includes(info.port));
  const pids = [...new Set(listening.map((info) => info.pid))];
  const killed: string[] = [];
  const failed: string[] = [];
  let permissionDenied = false;

  for (const pid of pids) {
    const owned = listening.filter((info) => info.pid === pid);
    const label = `${owned[0].processName} (${owned.map((info) => `:${info.port}`).join(", ")})`;
    try {
      await killProcess(pid, "graceful");
      killed.push(label);
    } catch (error) {
      if (error instanceof PermissionDeniedError) {
        permissionDenied = true;
        failed.push(`${label}: permission denied`);
      } else {
        failed.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  const idle = ports.filter((port) => !listening.some((info) => info.port === port));
  const parts = [
    killed.length ? `Killed ${killed.join(", ")}` : "",
    idle.length ? `Nothing listening on ${idle.map((port) => `:${port}`).join(", ")}` : "",
    invalid.length ? `Ignored ${invalid.join(" ")}` : "",
  ].filter(Boolean);

  if (failed.length) {
    await showToast({
      style: Toast.Style.Failure,
      title: `Could not kill ${failed.join("; ")}`,
      message: [...parts, permissionDenied ? "Use “List Ports” → Kill as Administrator." : ""]
        .filter(Boolean)
        .join(" · "),
    });
    return;
  }
  await showHUD(parts.join(" · "));
}
