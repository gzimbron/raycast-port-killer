import {
  Clipboard,
  Icon,
  Keyboard,
  LaunchType,
  MenuBarExtra,
  getPreferenceValues,
  launchCommand,
  open,
  openCommandPreferences,
  showHUD,
  showInFinder,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useState } from "react";
import { useFavorites } from "./lib/favorites";
import { localUrl, plural, revealPath, type PortInfo } from "./lib/ports";
import { killProcess, PermissionDeniedError, scanPorts, type KillMode } from "./lib/system";
import { resultMessage } from "./lib/feedback";

async function killFromMenu(info: PortInfo, mode: KillMode) {
  const target = { pid: info.pid, processName: info.processName, ports: [info.port] };
  try {
    await showHUD(resultMessage(target, await killProcess(info.pid, mode)));
  } catch (error) {
    await showHUD(
      error instanceof PermissionDeniedError
        ? `Permission denied for ${info.processName}. Use List Ports → Kill as Administrator.`
        : error instanceof Error && error.message.startsWith("Refusing")
          ? error.message
          : `Could not kill ${info.processName}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export default function MenuBar() {
  const { showCount } = getPreferenceValues<Preferences.MenuBar>();
  // Cached so the count does not flicker each time the command is relaunched.
  const { data: ports = [], isLoading, revalidate } = useCachedPromise(scanPorts);
  const { favorites, isLoading: favoritesLoading } = useFavorites();
  // Keeps the command loaded until a kill (SIGTERM → wait → SIGKILL) and its HUD finish.
  const [killing, setKilling] = useState(false);

  function kill(info: PortInfo, mode: KillMode) {
    setKilling(true);
    killFromMenu(info, mode)
      .then(revalidate)
      .finally(() => setKilling(false));
  }

  const favoritePorts = ports.filter((info) => favorites.includes(info.port));
  const otherPorts = ports.filter((info) => !favorites.includes(info.port));

  function portItem(info: PortInfo) {
    return (
      <MenuBarExtra.Submenu
        key={`${info.port}-${info.pid}`}
        title={`:${info.port}   ${info.processName} · PID ${info.pid}`}
        icon={Icon.CircleFilled}
      >
        <MenuBarExtra.Item
          title="Kill Process"
          icon={Icon.XMarkCircle}
          onAction={() => kill(info, "graceful")}
          alternate={
            <MenuBarExtra.Item title="Force Kill Process" icon={Icon.Bolt} onAction={() => kill(info, "force")} />
          }
        />
        <MenuBarExtra.Item title="Open in Browser" icon={Icon.Globe} onAction={() => open(localUrl(info.port))} />
        <MenuBarExtra.Item title="Copy Port" icon={Icon.Clipboard} onAction={() => Clipboard.copy(String(info.port))} />
        <MenuBarExtra.Item title="Copy PID" icon={Icon.Clipboard} onAction={() => Clipboard.copy(String(info.pid))} />
        {info.executable ? (
          <MenuBarExtra.Item
            title="Show Executable in Finder"
            icon={Icon.Finder}
            onAction={() => showInFinder(revealPath(info.executable!))}
          />
        ) : null}
        {info.cwd ? (
          <MenuBarExtra.Item
            title="Show Working Directory"
            icon={Icon.Folder}
            onAction={() => showInFinder(info.cwd!)}
          />
        ) : null}
      </MenuBarExtra.Submenu>
    );
  }

  return (
    <MenuBarExtra
      icon={Icon.Network}
      title={showCount ? String(ports.length) : undefined}
      tooltip={`${plural(ports.length, "listening port")}`}
      isLoading={isLoading || favoritesLoading || killing}
    >
      {favoritePorts.length > 0 ? (
        <MenuBarExtra.Section title="Favorites">{favoritePorts.map(portItem)}</MenuBarExtra.Section>
      ) : null}
      <MenuBarExtra.Section title="Local Ports">
        {ports.length === 0 && !isLoading ? <MenuBarExtra.Item title="No listening ports" /> : otherPorts.map(portItem)}
      </MenuBarExtra.Section>
      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          title="Refresh"
          icon={Icon.ArrowClockwise}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          onAction={revalidate}
        />
        <MenuBarExtra.Item
          title="Open Port Killer"
          icon={Icon.AppWindowList}
          shortcut={Keyboard.Shortcut.Common.Open}
          onAction={() => launchCommand({ name: "list-ports", type: LaunchType.UserInitiated })}
        />
        <MenuBarExtra.Item title="Settings…" icon={Icon.Gear} onAction={openCommandPreferences} />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
