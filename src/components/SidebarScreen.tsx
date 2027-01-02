import React from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import {
  archiveTopic,
  BotsitterApiError,
  createFolder,
  createTopic,
  deleteFolder,
  EVERYTHING_TOPIC_ID,
  Folder,
  listFolders,
  listTopics,
  moveTopic,
  renameFolder,
  renameTopic,
  reorderFolders,
  Topic,
} from "../lib/botsitter-contract";
import { buildSidebar, folderIdsInOrder, folderNameFor, orderedFolders, SidebarModel } from "../lib/sidebar-model";

type DialogState =
  | { kind: "topic-actions"; topic: Topic }
  | { kind: "rename-topic"; topic: Topic }
  | { kind: "move-topic"; topic: Topic }
  | { kind: "create-topic"; folderId: string | null }
  | { kind: "folder-actions"; folder: Folder }
  | { kind: "rename-folder"; folder: Folder }
  | { kind: "delete-folder"; folder: Folder }
  | { kind: "create-folder" }
  | null;

interface DialogAction {
  testID: string;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

function describeError(error: unknown): string {
  if (error instanceof BotsitterApiError) {
    return error.field ? `${error.message} (${error.field})` : error.message;
  }
  return error instanceof Error ? error.message : "The action failed";
}

function displayTopicName(topic: Topic): string {
  return topic.id === EVERYTHING_TOPIC_ID ? "Everything" : topic.name;
}

function readSelectedTopicId(): string | null {
  if (Platform.OS !== "web") return null;
  const location = (globalThis as { location?: { search?: string } }).location;
  if (!location?.search) return null;
  try {
    return new URLSearchParams(location.search).get("topic");
  } catch {
    return null;
  }
}

/** Web only: the selected topic survives a reload through the URL. */
function writeSelectedTopicId(id: string | null): void {
  if (Platform.OS !== "web") return;
  const scope = globalThis as {
    location?: { href?: string };
    history?: { replaceState: (data: unknown, title: string, url: string) => void };
  };
  const location = scope.location;
  const history = scope.history;
  if (!location?.href || !history) return;
  try {
    const url = new URL(location.href);
    if (id === null) url.searchParams.delete("topic");
    else url.searchParams.set("topic", id);
    history.replaceState(null, "", url.toString());
  } catch {
    // Selection still lives in memory when the URL cannot be updated.
  }
}

interface SidebarScreenProps {
  onOpenSettings?: () => void;
}

export default function SidebarScreen({ onOpenSettings }: SidebarScreenProps) {
  const { width } = useWindowDimensions();
  const wide = width >= 768;

  const [folders, setFolders] = React.useState<Folder[]>([]);
  const [topics, setTopics] = React.useState<Topic[] | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(() => readSelectedTopicId());
  const [dialog, setDialog] = React.useState<DialogState>(null);
  const [showArchive, setShowArchive] = React.useState(false);

  const refresh = React.useCallback(async () => {
    const [nextFolders, nextTopics] = await Promise.all([listFolders(), listTopics(true)]);
    setFolders(nextFolders);
    setTopics(nextTopics);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [nextFolders, nextTopics] = await Promise.all([listFolders(), listTopics(true)]);
        if (cancelled) return;
        setFolders(nextFolders);
        setTopics(nextTopics);
      } catch (loadError) {
        if (!cancelled) setError(describeError(loadError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const run = React.useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        await action();
        await refresh();
        return true;
      } catch (actionError) {
        setError(describeError(actionError));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const model = React.useMemo<SidebarModel | null>(
    () => (topics ? buildSidebar(folders, topics) : null),
    [folders, topics],
  );
  const selectedTopic = topics?.find((topic) => topic.id === selectedId) ?? null;

  const selectTopic = React.useCallback((id: string) => {
    setSelectedId(id);
    writeSelectedTopicId(id);
  }, []);

  const clearSelection = React.useCallback(() => {
    setSelectedId(null);
    writeSelectedTopicId(null);
  }, []);

  const retry = React.useCallback(() => {
    setLoading(true);
    setError(null);
    refresh()
      .catch((retryError) => setError(describeError(retryError)))
      .finally(() => setLoading(false));
  }, [refresh]);

  const submitDialog = React.useCallback(
    async (action: () => Promise<unknown>) => {
      const ok = await run(action);
      if (ok) setDialog(null);
    },
    [run],
  );

  if (loading) {
    return (
      <View style={styles.center} testID="sidebar-loading">
        <ActivityIndicator size="large" color="#6366f1" />
      </View>
    );
  }

  if (!model) {
    return (
      <View style={styles.center} testID="sidebar-error">
        <Text style={styles.errorText} accessibilityRole="alert" testID="error-banner">
          {error ?? "Could not load BotSitter"}
        </Text>
        <Pressable style={styles.primaryButton} onPress={retry} testID="retry-button" accessibilityRole="button">
          <Text style={styles.primaryButtonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const showSidebar = wide || !selectedTopic;
  const showDetail = wide || Boolean(selectedTopic);

  const moveFolder = async (folder: Folder, direction: -1 | 1) => {
    const ids = folderIdsInOrder(folders);
    const index = ids.indexOf(folder.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    await submitDialog(() => reorderFolders(ids));
  };

  let dialogNode: React.ReactNode = null;
  if (dialog?.kind === "create-folder") {
    dialogNode = (
      <PromptDialog
        key="create-folder"
        title="New folder"
        label="Folder name"
        busy={busy}
        onConfirm={(name) => submitDialog(() => createFolder(name))}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "rename-folder") {
    dialogNode = (
      <PromptDialog
        key={`rename-folder-${dialog.folder.id}`}
        title="Rename folder"
        label="Folder name"
        initial={dialog.folder.name}
        busy={busy}
        onConfirm={(name) => submitDialog(() => renameFolder(dialog.folder.id, name))}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "delete-folder") {
    dialogNode = (
      <ConfirmDialog
        key={`delete-folder-${dialog.folder.id}`}
        title={`Delete "${dialog.folder.name}"?`}
        body="Its topics become unfiled. No topic is archived or deleted."
        confirmLabel="Delete folder"
        busy={busy}
        onConfirm={() => submitDialog(() => deleteFolder(dialog.folder.id))}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "folder-actions") {
    const index = orderedFolders(folders).findIndex((folder) => folder.id === dialog.folder.id);
    dialogNode = (
      <ActionsDialog
        key={`folder-actions-${dialog.folder.id}`}
        title={dialog.folder.name}
        actions={[
          {
            testID: "folder-rename",
            label: "Rename folder",
            onPress: () => setDialog({ kind: "rename-folder", folder: dialog.folder }),
          },
          {
            testID: "folder-up",
            label: "Move up",
            disabled: index <= 0,
            onPress: () => moveFolder(dialog.folder, -1),
          },
          {
            testID: "folder-down",
            label: "Move down",
            disabled: index < 0 || index >= orderedFolders(folders).length - 1,
            onPress: () => moveFolder(dialog.folder, 1),
          },
          {
            testID: "folder-delete",
            label: "Delete folder",
            destructive: true,
            onPress: () => setDialog({ kind: "delete-folder", folder: dialog.folder }),
          },
        ]}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "create-topic") {
    dialogNode = (
      <CreateTopicDialog
        key={`create-topic-${dialog.folderId ?? "none"}`}
        folders={orderedFolders(folders)}
        initialFolderId={dialog.folderId}
        busy={busy}
        onConfirm={(name, folderId) => submitDialog(() => createTopic(name, folderId))}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "rename-topic") {
    dialogNode = (
      <PromptDialog
        key={`rename-topic-${dialog.topic.id}`}
        title="Rename topic"
        label="Topic name"
        initial={dialog.topic.name}
        busy={busy}
        onConfirm={(name) => submitDialog(() => renameTopic(dialog.topic.id, name))}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "move-topic") {
    dialogNode = (
      <MoveTopicDialog
        key={`move-topic-${dialog.topic.id}`}
        folders={orderedFolders(folders)}
        busy={busy}
        onConfirm={(folderId) => submitDialog(() => moveTopic(dialog.topic.id, folderId))}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog?.kind === "topic-actions") {
    dialogNode = (
      <ActionsDialog
        key={`topic-actions-${dialog.topic.id}`}
        title={dialog.topic.name}
        actions={[
          {
            testID: "topic-rename",
            label: "Rename topic",
            onPress: () => setDialog({ kind: "rename-topic", topic: dialog.topic }),
          },
          {
            testID: "topic-move",
            label: "Move to folder",
            onPress: () => setDialog({ kind: "move-topic", topic: dialog.topic }),
          },
          {
            testID: "topic-archive",
            label: "Archive topic",
            destructive: true,
            onPress: async () => {
              const ok = await run(() => archiveTopic(dialog.topic.id, true));
              if (ok) {
                setDialog(null);
                if (selectedId === dialog.topic.id) clearSelection();
              }
            },
          },
        ]}
        onCancel={() => setDialog(null)}
      />
    );
  }

  return (
    <View style={styles.root}>
      {showSidebar ? (
        <Sidebar
          model={model}
          folders={folders}
          error={error}
          selectedId={selectedId}
          showArchive={showArchive}
          busy={busy}
          wide={wide}
          onToggleArchive={() => setShowArchive((value) => !value)}
          onSelect={selectTopic}
          onNewTopic={(folderId) => setDialog({ kind: "create-topic", folderId })}
          onNewFolder={() => setDialog({ kind: "create-folder" })}
          onTopicMenu={(topic) => setDialog({ kind: "topic-actions", topic })}
          onFolderMenu={(folder) => setDialog({ kind: "folder-actions", folder })}
          onRestore={(topic) => run(() => archiveTopic(topic.id, false))}
          onOpenSettings={onOpenSettings}
        />
      ) : null}
      {showDetail ? (
        <View style={[styles.detailPane, wide ? styles.detailPaneWide : styles.detailPaneFull]} testID="topic-detail">
          {!wide ? (
            <Pressable
              testID="back-button"
              accessibilityRole="button"
              accessibilityLabel="Back to topics"
              onPress={clearSelection}
              style={styles.backButton}
            >
              <Text style={styles.backText}>← Topics</Text>
            </Pressable>
          ) : null}
          {selectedTopic ? (
            <>
              <Text style={styles.detailTitle} accessibilityRole="header" testID="detail-title">
                {displayTopicName(selectedTopic)}
              </Text>
              <Text style={styles.detailMeta} testID="detail-meta">
                {selectedTopic.id === EVERYTHING_TOPIC_ID
                  ? "Everything"
                  : folderNameFor(selectedTopic, folders) ?? "No folder"}
                {selectedTopic.archived_at ? " · Archived" : ""}
              </Text>
              <Text style={styles.detailNote}>
                Tasks, messages and questions arrive with the next BotSitter slices.
              </Text>
            </>
          ) : (
            <Text style={styles.detailEmpty} testID="detail-empty">
              Select a topic to see it here.
            </Text>
          )}
        </View>
      ) : null}
      {busy ? (
        <View style={styles.busyBar} testID="busy-indicator">
          <ActivityIndicator color="#fff" size="small" />
        </View>
      ) : null}
      {dialogNode}
    </View>
  );
}

interface SidebarProps {
  model: SidebarModel;
  folders: Folder[];
  error: string | null;
  selectedId: string | null;
  showArchive: boolean;
  busy: boolean;
  wide: boolean;
  onToggleArchive: () => void;
  onSelect: (id: string) => void;
  onNewTopic: (folderId: string | null) => void;
  onNewFolder: () => void;
  onTopicMenu: (topic: Topic) => void;
  onFolderMenu: (folder: Folder) => void;
  onRestore: (topic: Topic) => void;
  onOpenSettings?: () => void;
}

function Sidebar({
  model,
  folders,
  error,
  selectedId,
  showArchive,
  busy,
  wide,
  onToggleArchive,
  onSelect,
  onNewTopic,
  onNewFolder,
  onTopicMenu,
  onFolderMenu,
  onRestore,
  onOpenSettings,
}: SidebarProps) {
  return (
    <ScrollView
      style={[styles.sidebar, wide ? styles.sidebarWide : styles.sidebarFull]}
      contentContainerStyle={styles.sidebarContent}
      testID="sidebar"
    >
      <View style={styles.brandRow}>
        <Text style={styles.brand} accessibilityRole="header">
          BotSitter
        </Text>
        {onOpenSettings ? (
          <Pressable
            testID="settings-button"
            accessibilityRole="button"
            accessibilityLabel="Gateway settings"
            onPress={onOpenSettings}
            style={styles.settingsButton}
          >
            <Text style={styles.settingsText}>Gateway</Text>
          </Pressable>
        ) : null}
      </View>

      {error ? (
        <Text style={styles.errorBanner} accessibilityRole="alert" testID="error-banner">
          {error}
        </Text>
      ) : null}

      {model.everything ? (
        <View style={styles.topicRow}>
          <Pressable
            testID="everything-row"
            accessibilityRole="button"
            accessibilityLabel="Open Everything"
            accessibilityState={{ selected: selectedId === model.everything.id }}
            onPress={() => onSelect(model.everything!.id)}
            style={[styles.topicLabel, selectedId === model.everything.id && styles.topicLabelSelected]}
          >
            <Text style={styles.everythingText}>Everything</Text>
          </Pressable>
        </View>
      ) : null}

      {model.folders.map((group) => (
        <View key={group.folder.id} style={styles.folderSection} testID={`folder-section-${group.folder.id}`}>
          <View style={styles.folderHeader}>
            <Text style={styles.folderName} testID={`folder-name-${group.folder.id}`}>
              {group.folder.name}
            </Text>
            <Pressable
              testID={`folder-add-topic-${group.folder.id}`}
              accessibilityRole="button"
              accessibilityLabel={`New topic in ${group.folder.name}`}
              onPress={() => onNewTopic(group.folder.id)}
              style={styles.iconButton}
            >
              <Text style={styles.iconText}>+</Text>
            </Pressable>
            <Pressable
              testID={`folder-menu-${group.folder.id}`}
              accessibilityRole="button"
              accessibilityLabel={`Actions for ${group.folder.name}`}
              onPress={() => onFolderMenu(group.folder)}
              style={styles.iconButton}
            >
              <Text style={styles.iconText}>⋯</Text>
            </Pressable>
          </View>
          {group.topics.length === 0 ? (
            <Text style={styles.emptyText} testID={`folder-empty-${group.folder.id}`}>
              No topics
            </Text>
          ) : (
            group.topics.map((topic) => (
              <TopicRow
                key={topic.id}
                topic={topic}
                selected={selectedId === topic.id}
                busy={busy}
                onSelect={onSelect}
                onMenu={onTopicMenu}
              />
            ))
          )}
        </View>
      ))}

      {model.unfiled.length > 0 ? (
        <View style={styles.folderSection}>
          <Text style={styles.sectionLabel}>No folder</Text>
          {model.unfiled.map((topic) => (
            <TopicRow
              key={topic.id}
              topic={topic}
              selected={selectedId === topic.id}
              busy={busy}
              onSelect={onSelect}
              onMenu={onTopicMenu}
            />
          ))}
        </View>
      ) : null}

      <View style={styles.sidebarActions}>
        <Pressable
          testID="new-topic-button"
          accessibilityRole="button"
          accessibilityLabel="New topic"
          onPress={() => onNewTopic(null)}
          style={styles.primaryButton}
        >
          <Text style={styles.primaryButtonText}>New topic</Text>
        </Pressable>
        <Pressable
          testID="new-folder-button"
          accessibilityRole="button"
          accessibilityLabel="New folder"
          onPress={onNewFolder}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>New folder</Text>
        </Pressable>
        <Pressable
          testID="archive-toggle"
          accessibilityRole="button"
          accessibilityLabel={showArchive ? "Hide archived topics" : "Show archived topics"}
          onPress={onToggleArchive}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>
            {showArchive ? "Hide archive" : `Archive (${model.archived.length})`}
          </Text>
        </Pressable>
      </View>

      {showArchive ? (
        <View style={styles.folderSection} testID="archive-list">
          <Text style={styles.sectionLabel}>Archived topics</Text>
          {model.archived.length === 0 ? (
            <Text style={styles.emptyText} testID="archive-empty">
              Nothing archived
            </Text>
          ) : (
            model.archived.map((topic) => (
              <View key={topic.id} style={styles.archiveRow} testID={`archive-topic-${topic.id}`}>
                <View style={styles.archiveLabel}>
                  <Text style={styles.topicText}>{topic.name}</Text>
                  {folderNameFor(topic, folders) ? (
                    <Text style={styles.archiveMeta}>{folderNameFor(topic, folders)}</Text>
                  ) : null}
                </View>
                <Pressable
                  testID={`restore-topic-${topic.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Restore ${topic.name}`}
                  onPress={() => onRestore(topic)}
                  style={styles.restoreButton}
                >
                  <Text style={styles.restoreText}>Restore</Text>
                </Pressable>
              </View>
            ))
          )}
        </View>
      ) : null}
    </ScrollView>
  );
}

interface TopicRowProps {
  topic: Topic;
  selected: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onMenu: (topic: Topic) => void;
}

function TopicRow({ topic, selected, busy, onSelect, onMenu }: TopicRowProps) {
  return (
    <View style={styles.topicRow}>
      <Pressable
        testID={`topic-row-${topic.id}`}
        accessibilityRole="button"
        accessibilityLabel={`Open ${topic.name}`}
        accessibilityState={{ selected }}
        onPress={() => onSelect(topic.id)}
        style={[styles.topicLabel, selected && styles.topicLabelSelected]}
      >
        <Text style={styles.topicText} testID={`topic-name-${topic.id}`}>
          {topic.name}
        </Text>
      </Pressable>
      <Pressable
        testID={`topic-menu-${topic.id}`}
        accessibilityRole="button"
        accessibilityLabel={`Actions for ${topic.name}`}
        disabled={busy}
        onPress={() => onMenu(topic)}
        style={styles.iconButton}
      >
        <Text style={styles.iconText}>⋯</Text>
      </Pressable>
    </View>
  );
}

interface PromptDialogProps {
  title: string;
  label: string;
  initial?: string;
  busy: boolean;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

function PromptDialog({ title, label, initial, busy, onConfirm, onCancel }: PromptDialogProps) {
  const [value, setValue] = React.useState(initial ?? "");
  return (
    <DialogShell>
      <Text style={styles.dialogTitle} testID="dialog-title">
        {title}
      </Text>
      <Text style={styles.dialogLabel}>{label}</Text>
      <TextInput
        testID="dialog-input"
        accessibilityLabel={label}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={() => onConfirm(value)}
        autoFocus
        editable={!busy}
        style={styles.input}
      />
      <Pressable
        testID="dialog-save"
        accessibilityRole="button"
        disabled={busy}
        onPress={() => onConfirm(value)}
        style={[styles.primaryButton, busy && styles.disabled]}
      >
        <Text style={styles.primaryButtonText}>Save</Text>
      </Pressable>
      <Pressable testID="dialog-cancel" accessibilityRole="button" onPress={onCancel} style={styles.secondaryButton}>
        <Text style={styles.secondaryButtonText}>Cancel</Text>
      </Pressable>
    </DialogShell>
  );
}

interface CreateTopicDialogProps {
  folders: Folder[];
  initialFolderId: string | null;
  busy: boolean;
  onConfirm: (name: string, folderId: string | null) => void;
  onCancel: () => void;
}

function CreateTopicDialog({ folders, initialFolderId, busy, onConfirm, onCancel }: CreateTopicDialogProps) {
  const [name, setName] = React.useState("");
  const [folderId, setFolderId] = React.useState<string | null>(initialFolderId);
  const choices: { id: string | null; name: string }[] = [
    { id: null, name: "No folder" },
    ...folders.map((folder) => ({ id: folder.id, name: folder.name })),
  ];
  return (
    <DialogShell>
      <Text style={styles.dialogTitle} testID="dialog-title">
        New topic
      </Text>
      <Text style={styles.dialogLabel}>Topic name</Text>
      <TextInput
        testID="dialog-input"
        accessibilityLabel="Topic name"
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => onConfirm(name, folderId)}
        autoFocus
        editable={!busy}
        style={styles.input}
      />
      <Text style={styles.dialogLabel}>Folder</Text>
      <View style={styles.choiceList}>
        {choices.map((choice) => (
          <Pressable
            key={choice.id ?? "none"}
            testID={`folder-choice-${choice.id ?? "none"}`}
            accessibilityRole="button"
            accessibilityState={{ selected: folderId === choice.id }}
            onPress={() => setFolderId(choice.id)}
            style={[styles.choice, folderId === choice.id && styles.choiceSelected]}
          >
            <Text style={styles.choiceText}>{choice.name}</Text>
          </Pressable>
        ))}
      </View>
      <Pressable
        testID="dialog-save"
        accessibilityRole="button"
        disabled={busy}
        onPress={() => onConfirm(name, folderId)}
        style={[styles.primaryButton, busy && styles.disabled]}
      >
        <Text style={styles.primaryButtonText}>Save</Text>
      </Pressable>
      <Pressable testID="dialog-cancel" accessibilityRole="button" onPress={onCancel} style={styles.secondaryButton}>
        <Text style={styles.secondaryButtonText}>Cancel</Text>
      </Pressable>
    </DialogShell>
  );
}

interface MoveTopicDialogProps {
  folders: Folder[];
  busy: boolean;
  onConfirm: (folderId: string | null) => void;
  onCancel: () => void;
}

function MoveTopicDialog({ folders, busy, onConfirm, onCancel }: MoveTopicDialogProps) {
  const choices: { id: string | null; name: string }[] = [
    { id: null, name: "No folder" },
    ...folders.map((folder) => ({ id: folder.id, name: folder.name })),
  ];
  return (
    <DialogShell>
      <Text style={styles.dialogTitle} testID="dialog-title">
        Move topic
      </Text>
      <View style={styles.choiceList}>
        {choices.map((choice) => (
          <Pressable
            key={choice.id ?? "none"}
            testID={`move-choice-${choice.id ?? "none"}`}
            accessibilityRole="button"
            disabled={busy}
            onPress={() => onConfirm(choice.id)}
            style={styles.choice}
          >
            <Text style={styles.choiceText}>{choice.name}</Text>
          </Pressable>
        ))}
      </View>
      <Pressable testID="dialog-cancel" accessibilityRole="button" onPress={onCancel} style={styles.secondaryButton}>
        <Text style={styles.secondaryButtonText}>Cancel</Text>
      </Pressable>
    </DialogShell>
  );
}

interface ActionsDialogProps {
  title: string;
  actions: DialogAction[];
  onCancel: () => void;
}

function ActionsDialog({ title, actions, onCancel }: ActionsDialogProps) {
  return (
    <DialogShell>
      <Text style={styles.dialogTitle} testID="dialog-title">
        {title}
      </Text>
      {actions.map((action) => (
        <Pressable
          key={action.testID}
          testID={action.testID}
          accessibilityRole="button"
          disabled={action.disabled}
          onPress={action.onPress}
          style={[styles.actionButton, action.disabled && styles.disabled]}
        >
          <Text style={[styles.actionText, action.destructive && styles.destructiveText]}>{action.label}</Text>
        </Pressable>
      ))}
      <Pressable testID="dialog-cancel" accessibilityRole="button" onPress={onCancel} style={styles.secondaryButton}>
        <Text style={styles.secondaryButtonText}>Cancel</Text>
      </Pressable>
    </DialogShell>
  );
}

interface ConfirmDialogProps {
  title: string;
  body: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmDialog({ title, body, confirmLabel, busy, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <DialogShell>
      <Text style={styles.dialogTitle} testID="dialog-title">
        {title}
      </Text>
      <Text style={styles.dialogBody}>{body}</Text>
      <Pressable
        testID="dialog-save"
        accessibilityRole="button"
        disabled={busy}
        onPress={onConfirm}
        style={[styles.destructiveButton, busy && styles.disabled]}
      >
        <Text style={styles.primaryButtonText}>{confirmLabel}</Text>
      </Pressable>
      <Pressable testID="dialog-cancel" accessibilityRole="button" onPress={onCancel} style={styles.secondaryButton}>
        <Text style={styles.secondaryButtonText}>Cancel</Text>
      </Pressable>
    </DialogShell>
  );
}

function DialogShell({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.overlay} testID="dialog">
      <View style={styles.dialogCard}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "#0f172a",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0f172a",
    padding: 24,
    gap: 12,
  },
  errorText: {
    color: "#fca5a5",
    fontSize: 14,
    textAlign: "center",
  },
  sidebar: {
    backgroundColor: "#0f172a",
  },
  sidebarWide: {
    width: 300,
    flexGrow: 0,
    flexShrink: 0,
    borderRightWidth: 1,
    borderRightColor: "#1e293b",
  },
  sidebarFull: {
    flex: 1,
    width: "100%",
  },
  sidebarContent: {
    padding: 16,
    gap: 8,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  brand: {
    fontSize: 22,
    fontWeight: "700",
    color: "#f8fafc",
  },
  settingsButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#334155",
  },
  settingsText: {
    color: "#94a3b8",
    fontSize: 12,
  },
  errorBanner: {
    backgroundColor: "#450a0a",
    color: "#fca5a5",
    borderRadius: 8,
    padding: 10,
    fontSize: 13,
  },
  topicRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  topicLabel: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  topicLabelSelected: {
    backgroundColor: "#1e293b",
  },
  topicText: {
    color: "#e2e8f0",
    fontSize: 15,
  },
  everythingText: {
    color: "#f8fafc",
    fontSize: 16,
    fontWeight: "600",
  },
  folderSection: {
    marginTop: 10,
    gap: 2,
  },
  folderHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  folderName: {
    flex: 1,
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  sectionLabel: {
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  iconButton: {
    minWidth: 36,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
  },
  iconText: {
    color: "#94a3b8",
    fontSize: 18,
    lineHeight: 22,
  },
  emptyText: {
    color: "#64748b",
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  emptyFolder: {
    color: "#475569",
    fontSize: 13,
    paddingVertical: 4,
  },
  sidebarActions: {
    marginTop: 16,
    gap: 8,
  },
  primaryButton: {
    backgroundColor: "#6366f1",
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  primaryButtonText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: 15,
  },
  secondaryButton: {
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
  },
  secondaryButtonText: {
    color: "#cbd5e1",
    fontSize: 14,
  },
  disabled: {
    opacity: 0.45,
  },
  archiveRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 6,
  },
  archiveLabel: {
    flex: 1,
  },
  archiveMeta: {
    color: "#64748b",
    fontSize: 12,
  },
  restoreButton: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#475569",
  },
  restoreText: {
    color: "#cbd5e1",
    fontSize: 13,
  },
  detailPane: {
    flex: 1,
    backgroundColor: "#111827",
    padding: 24,
    gap: 10,
  },
  detailPaneWide: {
    padding: 32,
  },
  detailPaneFull: {
    padding: 20,
  },
  backButton: {
    alignSelf: "flex-start",
    paddingVertical: 10,
    paddingHorizontal: 8,
    marginBottom: 8,
  },
  backText: {
    color: "#a5b4fc",
    fontSize: 15,
    fontWeight: "600",
  },
  detailTitle: {
    color: "#f8fafc",
    fontSize: 28,
    fontWeight: "700",
  },
  detailMeta: {
    color: "#94a3b8",
    fontSize: 14,
  },
  detailNote: {
    color: "#64748b",
    fontSize: 14,
    marginTop: 12,
  },
  detailEmpty: {
    color: "#64748b",
    fontSize: 15,
  },
  busyBar: {
    position: "absolute",
    top: 10,
    right: 10,
    backgroundColor: "#312e81",
    borderRadius: 20,
    padding: 8,
    zIndex: 40,
  },
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(2, 6, 23, 0.72)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
    zIndex: 50,
  },
  dialogCard: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 20,
    gap: 10,
  },
  dialogTitle: {
    color: "#f8fafc",
    fontSize: 20,
    fontWeight: "700",
  },
  dialogLabel: {
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  dialogBody: {
    color: "#cbd5e1",
    fontSize: 14,
  },
  input: {
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 8,
    color: "#f8fafc",
    padding: 12,
    fontSize: 15,
  },
  choiceList: {
    gap: 6,
  },
  choice: {
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#334155",
  },
  choiceSelected: {
    borderColor: "#6366f1",
    backgroundColor: "#312e81",
  },
  choiceText: {
    color: "#e2e8f0",
    fontSize: 14,
  },
  actionButton: {
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#334155",
  },
  actionText: {
    color: "#e2e8f0",
    fontSize: 15,
  },
  destructiveText: {
    color: "#fca5a5",
  },
  destructiveButton: {
    backgroundColor: "#b91c1c",
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
  },
});
