import { Toast, showToast } from "@raycast/api";
import { plural } from "./ports";
import { killProcess, killProcessAsAdmin, PermissionDeniedError, type KillMode, type KillResult } from "./system";

export interface KillTarget {
  pid: number;
  processName: string;
  ports: number[];
}

export function describeTarget(target: KillTarget): string {
  const ports = target.ports.map((port) => `:${port}`).join(", ");
  return `${target.processName} (PID ${target.pid})${ports ? ` on ${ports}` : ""}`;
}

export function resultMessage(target: KillTarget, result: KillResult): string {
  switch (result) {
    case "terminated":
      return `Killed ${describeTarget(target)}`;
    case "force-killed":
      return `Force killed ${describeTarget(target)}`;
    case "not-found":
      return `${target.processName} (PID ${target.pid}) had already exited`;
  }
}

export async function killAsAdminWithToast(target: KillTarget, onDone?: () => void): Promise<void> {
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: `Killing ${target.processName} as administrator…`,
  });
  try {
    await killProcessAsAdmin(target.pid);
    toast.style = Toast.Style.Success;
    toast.title = `Killed ${describeTarget(target)}`;
  } catch (error) {
    toast.style = Toast.Style.Failure;
    toast.title = "Could not kill as administrator";
    toast.message = error instanceof Error ? error.message : String(error);
  } finally {
    onDone?.();
  }
}

/** Kills one process and reports the outcome with a toast. Returns true on success. */
export async function killWithToast(target: KillTarget, mode: KillMode, onDone?: () => void): Promise<boolean> {
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: `${mode === "force" ? "Force killing" : "Killing"} ${target.processName}…`,
  });
  try {
    const result = await killProcess(target.pid, mode);
    toast.style = Toast.Style.Success;
    toast.title = resultMessage(target, result);
    return true;
  } catch (error) {
    toast.style = Toast.Style.Failure;
    if (error instanceof PermissionDeniedError) {
      toast.title = `Permission denied for ${target.processName}`;
      toast.message = "The process belongs to another user.";
      toast.primaryAction = {
        title: "Kill as Administrator",
        onAction: () => killAsAdminWithToast(target, onDone),
      };
    } else {
      toast.title = `Could not kill ${target.processName}`;
      toast.message = error instanceof Error ? error.message : String(error);
    }
    return false;
  } finally {
    onDone?.();
  }
}

/** Kills several processes, reporting a single summary toast. */
export async function killManyWithToast(targets: KillTarget[], onDone?: () => void): Promise<void> {
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: `Killing ${plural(targets.length, "process", "processes")}…`,
  });
  const outcomes = await Promise.allSettled(targets.map((target) => killProcess(target.pid, "graceful")));
  const failed = targets.filter((_, index) => outcomes[index].status === "rejected");
  if (failed.length === 0) {
    toast.style = Toast.Style.Success;
    toast.title = `Killed ${plural(targets.length, "process", "processes")}`;
  } else {
    toast.style = Toast.Style.Failure;
    toast.title = `Killed ${targets.length - failed.length} of ${plural(targets.length, "process", "processes")}`;
    toast.message = `Failed: ${failed.map((target) => `${target.processName} (${target.pid})`).join(", ")}`;
  }
  onDone?.();
}
