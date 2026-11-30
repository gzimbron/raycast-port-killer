import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Icon,
  Keyboard,
  List,
  confirmAlert,
  getPreferenceValues,
  openExtensionPreferences,
  showToast,
  Toast,
} from "@raycast/api";
import { userInfo } from "node:os";
import { useCachedState, usePromise } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import {
  killAsAdminWithToast,
  killManyWithToast,
  killWithToast,
  describeTarget,
  type KillTarget,
} from "./lib/feedback";
import {
  CATEGORY_LABELS,
  filterPorts,
  groupByProcess,
  localUrl,
  revealPath,
  plural,
  selectKillAllTargets,
  type Category,
  type CategoryFilter,
  type PortInfo,
  type ProcessGroup,
} from "./lib/ports";
import { useFavorites } from "./lib/favorites";
import { scanPorts, type KillMode } from "./lib/system";

const CATEGORY_ICONS: Record<Category, Icon> = {
  "web-server": Icon.Globe,
  database: Icon.HardDrive,
  development: Icon.Hammer,
  system: Icon.Gear,
  other: Icon.Plug,
};

const SHORTCUTS = {
  forceKill: { modifiers: ["ctrl", "shift"], key: "x" },
  killAdmin: { modifiers: ["ctrl", "opt"], key: "x" },
  killAll: { modifiers: ["cmd", "shift"], key: "backspace" },
  treeView: { modifiers: ["cmd"], key: "t" },
  detail: { modifiers: ["cmd"], key: "d" },
  favorite: { modifiers: ["cmd", "shift"], key: "f" },
  copyPort: { modifiers: ["cmd"], key: "." },
  copyPid: { modifiers: ["cmd", "shift"], key: "." },
  copyCommand: { modifiers: ["cmd", "shift"], key: "c" },
  copyUrl: { modifiers: ["cmd", "shift"], key: "u" },
  showCwd: { modifiers: ["cmd", "shift"], key: "o" },
  showExecutable: { modifiers: ["cmd", "shift"], key: "e" },
} satisfies Record<string, Keyboard.Shortcut>;

function portTarget(info: PortInfo): KillTarget {
  return { pid: info.pid, processName: info.processName, ports: [info.port] };
}

function groupTarget(group: ProcessGroup): KillTarget {
  return { pid: group.pid, processName: group.processName, ports: group.ports.map((info) => info.port) };
}

export default function ListPorts() {
  const { refreshInterval, confirmKill } = getPreferenceValues<Preferences.ListPorts>();
  const [searchText, setSearchText] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [treeView, setTreeView] = useCachedState("tree-view", false);
  const [showingDetail, setShowingDetail] = useCachedState("showing-detail", false);
  const { favorites, toggleFavorite } = useFavorites();

  const {
    data: ports = [],
    isLoading,
    revalidate,
  } = usePromise(scanPorts, [], {
    failureToastOptions: { title: "Could not list ports" },
  });

  useEffect(() => {
    const seconds = Number(refreshInterval);
    if (!seconds) return;
    const timer = setInterval(revalidate, seconds * 1000);
    return () => clearInterval(timer);
  }, [refreshInterval, revalidate]);

  const visible = useMemo(() => filterPorts(ports, searchText, category), [ports, searchText, category]);
  const favoritePorts = visible.filter((info) => favorites.includes(info.port));
  const otherPorts = visible.filter((info) => !favorites.includes(info.port));

  async function kill(target: KillTarget, mode: KillMode) {
    if (
      confirmKill &&
      !(await confirmAlert({
        title: `${mode === "force" ? "Force kill" : "Kill"} ${target.processName}?`,
        message: describeTarget(target),
        icon: { source: Icon.XMarkCircle, tintColor: Color.Red },
        primaryAction: { title: mode === "force" ? "Force Kill" : "Kill", style: Alert.ActionStyle.Destructive },
      }))
    ) {
      return;
    }
    await killWithToast(target, mode, revalidate);
  }

  async function killAll() {
    const targets = selectKillAllTargets(visible, category, userInfo().username);
    if (targets.length === 0) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Nothing to kill",
        message: "System processes and other users' processes are skipped by Kill All.",
      });
      return;
    }
    const names = [...new Set(targets.map((target) => target.processName))].join(", ");
    const confirmed = await confirmAlert({
      title: `Kill ${plural(targets.length, "process", "processes")}?`,
      message: `${names}\n\n${category === "system" ? "" : "System processes are skipped unless the System category is selected. "}Other users' processes are skipped.`,
      icon: { source: Icon.XMarkCircle, tintColor: Color.Red },
      primaryAction: { title: "Kill All", style: Alert.ActionStyle.Destructive },
    });
    if (confirmed) await killManyWithToast(targets, revalidate);
  }

  function globalActions() {
    return (
      <ActionPanel.Section>
        <Action
          title="Refresh"
          icon={Icon.ArrowClockwise}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          onAction={revalidate}
        />
        <Action
          title={treeView ? "List View" : "Tree View"}
          icon={treeView ? Icon.List : Icon.Tree}
          shortcut={SHORTCUTS.treeView}
          onAction={() => setTreeView(!treeView)}
        />
        <Action
          title={showingDetail ? "Hide Details" : "Show Details"}
          icon={Icon.Sidebar}
          shortcut={SHORTCUTS.detail}
          onAction={() => setShowingDetail(!showingDetail)}
        />
        <Action
          title="Kill All Shown"
          icon={{ source: Icon.XMarkCircle, tintColor: Color.Red }}
          style={Action.Style.Destructive}
          shortcut={SHORTCUTS.killAll}
          onAction={killAll}
        />
        <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
      </ActionPanel.Section>
    );
  }

  function killActions(target: KillTarget) {
    return (
      <ActionPanel.Section>
        <Action
          title="Kill Process"
          icon={{ source: Icon.XMarkCircle, tintColor: Color.Red }}
          onAction={() => kill(target, "graceful")}
        />
        <Action
          title="Force Kill Process"
          icon={{ source: Icon.Bolt, tintColor: Color.Red }}
          style={Action.Style.Destructive}
          shortcut={SHORTCUTS.forceKill}
          onAction={() => kill(target, "force")}
        />
        <Action
          title="Kill as Administrator"
          icon={Icon.Lock}
          style={Action.Style.Destructive}
          shortcut={SHORTCUTS.killAdmin}
          onAction={() => killAsAdminWithToast(target, revalidate)}
        />
      </ActionPanel.Section>
    );
  }

  function finderActions(info: { cwd?: string; executable?: string }) {
    return (
      <>
        {info.executable ? (
          <Action.ShowInFinder
            title="Show Executable in Finder"
            path={revealPath(info.executable)}
            shortcut={SHORTCUTS.showExecutable}
          />
        ) : null}
        {info.cwd ? (
          <Action.ShowInFinder title="Show Working Directory" path={info.cwd} shortcut={SHORTCUTS.showCwd} />
        ) : null}
      </>
    );
  }

  function detail(
    info: {
      processName: string;
      pid: number;
      user: string;
      command: string;
      cwd?: string;
      executable?: string;
      category: Category;
    },
    ports: PortInfo[],
  ) {
    return (
      <List.Item.Detail
        metadata={
          <List.Item.Detail.Metadata>
            <List.Item.Detail.Metadata.Label title="Process" text={info.processName} />
            <List.Item.Detail.Metadata.Label title="PID" text={String(info.pid)} />
            <List.Item.Detail.Metadata.Label title="User" text={info.user} />
            <List.Item.Detail.Metadata.TagList title="Category">
              <List.Item.Detail.Metadata.TagList.Item text={CATEGORY_LABELS[info.category]} />
            </List.Item.Detail.Metadata.TagList>
            <List.Item.Detail.Metadata.Separator />
            {ports.map((port) => (
              <List.Item.Detail.Metadata.Label
                key={port.port}
                title={`:${port.port}`}
                text={port.addresses.join(", ")}
                icon={favorites.includes(port.port) ? Icon.Star : undefined}
              />
            ))}
            <List.Item.Detail.Metadata.Separator />
            {info.cwd ? <List.Item.Detail.Metadata.Label title="Working Directory" text={info.cwd} /> : null}
            {info.executable ? <List.Item.Detail.Metadata.Label title="Executable" text={info.executable} /> : null}
            <List.Item.Detail.Metadata.Label title="Command" text={info.command} />
          </List.Item.Detail.Metadata>
        }
      />
    );
  }

  function portItem(info: PortInfo) {
    const isFavorite = favorites.includes(info.port);
    const target = portTarget(info);
    return (
      <List.Item
        key={`${info.port}-${info.pid}`}
        icon={{ source: Icon.CircleFilled, tintColor: Color.Green }}
        title={`:${info.port}`}
        subtitle={showingDetail ? undefined : info.processName}
        keywords={[info.processName, String(info.pid)]}
        accessories={
          showingDetail
            ? [{ text: info.processName }]
            : [
                ...(isFavorite ? [{ icon: { source: Icon.Star, tintColor: Color.Yellow }, tooltip: "Favorite" }] : []),
                { tag: CATEGORY_LABELS[info.category], icon: CATEGORY_ICONS[info.category] },
                { text: `PID ${info.pid}` },
              ]
        }
        detail={detail(info, [info])}
        actions={
          <ActionPanel title={`:${info.port} · ${info.processName}`}>
            {killActions(target)}
            <ActionPanel.Section>
              <Action.OpenInBrowser
                title="Open in Browser"
                url={localUrl(info.port)}
                shortcut={Keyboard.Shortcut.Common.Open}
              />
              <Action
                title={isFavorite ? "Remove from Favorites" : "Add to Favorites"}
                icon={isFavorite ? Icon.StarDisabled : Icon.Star}
                shortcut={SHORTCUTS.favorite}
                onAction={() => toggleFavorite(info.port)}
              />
              {finderActions(info)}
            </ActionPanel.Section>
            <ActionPanel.Section>
              <Action.CopyToClipboard title="Copy Port" content={String(info.port)} shortcut={SHORTCUTS.copyPort} />
              <Action.CopyToClipboard title="Copy PID" content={String(info.pid)} shortcut={SHORTCUTS.copyPid} />
              <Action.CopyToClipboard title="Copy URL" content={localUrl(info.port)} shortcut={SHORTCUTS.copyUrl} />
              <Action.CopyToClipboard title="Copy Command" content={info.command} shortcut={SHORTCUTS.copyCommand} />
            </ActionPanel.Section>
            {globalActions()}
          </ActionPanel>
        }
      />
    );
  }

  function groupItem(group: ProcessGroup) {
    const target = groupTarget(group);
    return (
      <List.Item
        key={group.pid}
        icon={{ source: CATEGORY_ICONS[group.category], tintColor: Color.Green }}
        title={group.processName}
        subtitle={showingDetail ? undefined : group.ports.map((info) => `:${info.port}`).join("  ")}
        keywords={group.ports.map((info) => String(info.port))}
        accessories={
          showingDetail
            ? [{ text: `${group.ports.length}` }]
            : [{ text: plural(group.ports.length, "port") }, { text: `PID ${group.pid}` }]
        }
        detail={detail(group, group.ports)}
        actions={
          <ActionPanel title={`${group.processName} · PID ${group.pid}`}>
            {killActions(target)}
            <ActionPanel.Section>
              {group.ports.map((info) => (
                <Action.OpenInBrowser
                  key={info.port}
                  title={`Open :${info.port} in Browser`}
                  url={localUrl(info.port)}
                />
              ))}
              {finderActions(group)}
            </ActionPanel.Section>
            <ActionPanel.Section>
              <Action.CopyToClipboard title="Copy PID" content={String(group.pid)} shortcut={SHORTCUTS.copyPid} />
              <Action.CopyToClipboard title="Copy Command" content={group.command} shortcut={SHORTCUTS.copyCommand} />
            </ActionPanel.Section>
            {globalActions()}
          </ActionPanel>
        }
      />
    );
  }

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={showingDetail}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder="Search by port, process name or PID…"
      navigationTitle={`Port Killer · ${plural(ports.length, "port")}`}
      searchBarAccessory={
        <List.Dropdown tooltip="Category" value={category} onChange={(value) => setCategory(value as CategoryFilter)}>
          <List.Dropdown.Item title="All Categories" value="all" icon={Icon.AppWindowGrid3x3} />
          <List.Dropdown.Section>
            {(Object.keys(CATEGORY_LABELS) as Category[]).map((key) => (
              <List.Dropdown.Item key={key} title={CATEGORY_LABELS[key]} value={key} icon={CATEGORY_ICONS[key]} />
            ))}
          </List.Dropdown.Section>
        </List.Dropdown>
      }
    >
      <List.EmptyView
        icon={Icon.Plug}
        title={ports.length === 0 ? "No listening ports" : "No matching ports"}
        description={
          ports.length === 0
            ? "Nothing is listening on a TCP port right now."
            : "Try another port, process name or category."
        }
        actions={<ActionPanel>{globalActions()}</ActionPanel>}
      />
      {treeView ? (
        <List.Section title="Processes" subtitle={`${groupByProcess(visible).length}`}>
          {groupByProcess(visible).map(groupItem)}
        </List.Section>
      ) : (
        <>
          <List.Section title="Favorites" subtitle={favoritePorts.length ? `${favoritePorts.length}` : undefined}>
            {favoritePorts.map(portItem)}
          </List.Section>
          <List.Section title="Local Ports" subtitle={`${otherPorts.length}`}>
            {otherPorts.map(portItem)}
          </List.Section>
        </>
      )}
    </List>
  );
}
