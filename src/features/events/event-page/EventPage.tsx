"use client";

// src/features/events/event-page/EventPage.tsx
// The self-contained Event page: header (name, badges, Publish, rename, delete) and the Design | Alerts | Docs | Versions | Publish | Deployments | Used by tabs. The
// builder stays mounted while another tab shows, so an unsaved edit survives a trip there; ?tab= / ?section= / ?item= / ?version=
// follow the state.
// Leaving with unsaved edits asks first (`useLeaveGuard` + `UnsavedChangesDialog`); tab and section switches never do.
// The AsyncAPI code of the unsaved draft lives in the shell's right Detail Panel (see the "Code panel" block below).
import { eventSpecLabel } from "@/features/events/spec-label";
import { channelNamingOf } from "@/lib/events/authoring";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { Archive, Check, FileCode2, Loader2, MoreHorizontal, PanelRightClose, PanelRightOpen, Pencil, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  confirmEventPublishAction, deleteEventAction, getEventPublishStatusAction, prepareEventPublishAction, previewEventPublishAction, publishAndDeployEventAction,
  renameEventAction, stopWaitingEventDeliveryAction, updateEventDocumentAction,
} from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";
import { cn } from "@/lib/utils";
import { useRightPanelContent } from "@/hooks/useRightPanelContent";
import type { PublishInput } from "@/lib/entity-versioning/types";
import { assetHref, EVENT_TABS, type BuilderSection, type EventTab } from "@/lib/navigation/asset-href";
import { instantLibraryTraits } from "@/lib/events/document/instant-asyncapi";
import { eventPublishPreview } from "@/features/events/shared/event-publish-preview";
import { collectEventAlerts, countAlerts } from "@/features/events/builder/alerts";
import { EventBuilder } from "@/features/events/builder/EventBuilder";
import { uniqueProblems } from "@/features/events/builder/problems";
import { UnsavedChangesDialog } from "@/features/events/builder/UnsavedChangesDialog";
import { useEventDraft } from "@/features/events/builder/use-event-draft";
import { useLeaveGuard } from "@/features/events/builder/use-leave-guard";
import { EventBreadcrumb } from "@/features/events/shared/EventBreadcrumb";
import { EventLifecycleBanner, useEventLifecycleDialog } from "@/features/events/shared/EventLifecycle";
import { PublishVersionButton, type PublishReview } from "@/features/events/shared/PublishVersionButton";
import { IconAction } from "@/components/custom/IconAction";
import { PublishSplitButton } from "@/components/custom/publish/PublishSplitButton";
import { publishButtonState, type ButtonState, type PublishStatus, type PullRequestChoice } from "@/lib/publish/status";
import { UsedByPanel } from "@/features/events/shared/UsedByPanel";
import { actionErrorText, GENERIC_ACTION_ERROR } from "@/types/action-result";
import { AlertsTab } from "./AlertsTab";
import { ConnectedEventCodePanel } from "./EventCodePanel";
import { createEventCodeSourceStore, EventCodeSourceProvider, type EventCodeSource } from "./event-code-source";
import { EventPreview } from "./EventPreview";
import type { EventPageData } from "./load-event-page";
import { useEventPreview } from "./use-event-preview";
import { VersionsTab } from "./VersionsTab";
import { eventIdentifierProblem, eventTitle, identifierStyleOf, toIdentifier } from "@/lib/events/identifier";
import { EVENT_IDENTIFIER_HINT, IdentifierInput, identifierFor, type IdentifierState } from "@/features/events/shared/IdentifierInput";

const EventDeployments = lazy(() => import("./EventDeployments").then((m) => ({ default: m.EventDeployments })));
const DeploymentsBoard = lazy(() => import("./deployments-board/DeploymentsBoard").then((m) => ({ default: m.DeploymentsBoard })));
const TAB_LABELS: Record<EventTab, string> = { design: "Design", alerts: "Alerts", docs: "Docs", versions: "Versions", publish: "Publish", deployments: "Deployments", "used-by": "Used by" };
const tabDomId = (tab: EventTab) => `event-tab-${tab}`;

const specLabel = eventSpecLabel;

/** Keyed by event: client navigation to another event reuses this component, and the tab / draft state of the previous one must not carry over. */
export function EventPage({ data }: { data: EventPageData }) {
  return <EventPageBody key={data.event.id} data={data} />;
}

function EventPageBody({ data }: { data: EventPageData }) {
  const { event, productId, domainId, tenantSlug, domainSlug, productSlug, entityOptions, libraryTraits, metadataAttributes, crumbs, listHref } = data;
  const router = useRouter();
  const invalidateDomainsTree = useInvalidateDomainsTree();

  const [tab, setTab] = useState<EventTab>(data.initialTab);
  const [section, setSection] = useState<BuilderSection>(data.initialSection);
  const [item, setItem] = useState<string | null>(data.initialItem);
  /** The published version the Versions tab shows (`?version=`); kept while another tab shows, written to the URL only on Versions. */
  const [version, setVersion] = useState<string | null>(data.initialVersion);

  // ----- publish status (publish = deploy): the split button and its environment menu -----
  const [publishStatus, setPublishStatus] = useState<PublishStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [deliveryTitle, setDeliveryTitle] = useState("");
  // Publishing while a PR is open: a commit on it by default, or a new PR.
  const [prChoice, setPrChoice] = useState<PullRequestChoice>("append");
  const [redelivering, setRedelivering] = useState(false);
  // Asked from several places at once (save, review, delivery, polling): only the newest request's answer is kept. An older one that
  // answers last would put back the state from before the delivery and, with nothing pending, nothing would ask again.
  const latestStatusRequest = useRef(0);
  const refreshPublishStatus = useCallback(async () => {
    const request = ++latestStatusRequest.current;
    try {
      const result = await getEventPublishStatusAction(event.id, productId);
      if (request !== latestStatusRequest.current) return;
      if (result.success) {
        setPublishStatus(result.data);
        setStatusFailed(false);
      } else setStatusFailed(true);
    } catch {
      // The button offers a retry until the state loads (it keeps the last state it had, if any).
      if (request === latestStatusRequest.current) setStatusFailed(true);
    }
  }, [event.id, productId]);
  useEffect(() => {
    // The server's answer updates state asynchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshPublishStatus();
  }, [refreshPublishStatus]);
  // While a delivery is pending the header follows it: a queued or running delivery every few seconds, a PR (checked against the
  // Git host, throttled on the server) less often.
  const pendingStage = publishStatus?.pending?.stage;
  useEffect(() => {
    if (!pendingStage) return;
    const timer = setInterval(() => { void refreshPublishStatus(); }, pendingStage === "pr" ? 30_000 : 4_000);
    return () => clearInterval(timer);
  }, [pendingStage, refreshPublishStatus]);

  const onSaved = useCallback(() => {
    toast.success("Draft saved");
    router.refresh();
    void refreshPublishStatus();
  }, [router, refreshPublishStatus]);
  const draft = useEventDraft({ event, productId, saveDocument: updateEventDocumentAction, onSaved });
  const builderOptions = useMemo(() => ({
    entityOptions, libraryTraits, metadataAttributes, eventAuthoring: data.eventAuthoring, scope: { tenantSlug, domainId, domainSlug, productId, productSlug },
    // The channel address a new channel starts with: the tenant's convention, written for the domain's platform.
    channelNaming: {
      convention: channelNamingOf(data.eventAuthoring), platform: data.eventPlatform,
      scope: { tenant: tenantSlug, domain: domainSlug, product: productSlug, eventName: event.name },
    },
  }), [entityOptions, libraryTraits, metadataAttributes, data.eventAuthoring, data.eventPlatform, tenantSlug, domainId, domainSlug, productId, productSlug, event.name]);

  // ----- alerts -----
  // Everything open about the draft (problems, Git delivery warnings, suggestions): the Alerts tab and its count follow every edit.
  const alerts = useMemo(
    () => collectEventAlerts(draft.doc, uniqueProblems(draft.problems.concat(draft.serverProblems)), {
      eventName: event.name, libraryTraits, channelNaming: builderOptions.channelNaming,
    }),
    [draft.doc, draft.problems, draft.serverProblems, event.name, libraryTraits, builderOptions.channelNaming]
  );
  const alertCounts = countAlerts(alerts);
  const goToDesign = useCallback((target: BuilderSection, targetItem: string | null) => {
    setSection(target);
    setItem(targetItem);
    setTab("design");
  }, []);

  // ----- leaving with unsaved edits -----
  // Stops guarding once the event is deleted: the page pushes `listHref` itself, and what is unsaved belongs to an event that is gone.
  const [eventDeleted, setEventDeleted] = useState(false);
  const leave = useLeaveGuard(draft.dirty && !eventDeleted);

  // The Docs tab renders the document in the sandboxed iframe; it is emitted only while that tab is open.
  const docsEnabled = tab === "docs" && draft.problems.length === 0;
  const docs = useEventPreview({ eventId: event.id, productId, doc: draft.doc, enabled: docsEnabled });

  // ----- Code panel -----
  // The live code of the UNSAVED draft is the shell's right Detail Panel. The shell renders that panel above this page in the tree, so
  // the page pushes the panel element into the shell once (setContent, cleared on unmount) and feeds it the draft through a small
  // store; the panel re-renders alone on every edit. A collapsed panel is not mounted by the shell, so it costs nothing then.
  const { setContent, togglePanel, isPanelCollapsed } = useRightPanelContent();
  const entityLabels = useMemo(() => new Map(entityOptions.map((e) => [e.id, e.name] as const)), [entityOptions]);
  const versionLabels = useMemo(
    () => new Map(entityOptions.flatMap((e) => (e.latestVersionId && e.latestVersionLabel ? [[e.latestVersionId, e.latestVersionLabel] as const] : []))),
    [entityOptions]
  );
  // The instant code emits each library / built-in trait from its stored definition (the real CloudEvents properties), not a stub.
  const instantLibrary = useMemo(() => instantLibraryTraits(libraryTraits), [libraryTraits]);
  // The Code panel drops the tenant's `internal` attribute keys like every emitted document (R10): from the dictionary the editors get.
  // (Computed here, not with `internalKeySet`: its module pulls the emitters' helpers into the client bundle.)
  const internalKeys = useMemo(() => {
    const keys = (metadataAttributes ?? []).filter((d) => d.scope === "internal").map((d) => d.key);
    return keys.length > 0 ? new Set(keys) : undefined;
  }, [metadataAttributes]);
  const codeSource = useMemo<EventCodeSource>(
    () => ({ eventId: event.id, productId, productSlug, doc: draft.doc, problems: draft.problems, entityLabels, versionLabels, libraryTraits: instantLibrary, internalKeys }),
    [event.id, productId, productSlug, draft.doc, draft.problems, entityLabels, versionLabels, instantLibrary, internalKeys]
  );
  const [codeStore] = useState(() => createEventCodeSourceStore(codeSource));
  useEffect(() => { codeStore.set(codeSource); }, [codeStore, codeSource]);
  useEffect(() => {
    setContent(
      <EventCodeSourceProvider store={codeStore}>
        <ConnectedEventCodePanel />
      </EventCodeSourceProvider>
    );
    return () => setContent(null);
  }, [setContent, codeStore]);

  // The URL follows the state. History API, not `router.replace`: Next syncs `useSearchParams` with it and no server render is
  // needed to switch a client tab or section. Defaults are omitted by `assetHref`, so an old `?tab=editor` is rewritten clean.
  useEffect(() => {
    const href = assetHref(
      { kind: "event", slug: event.slug, domainSlug, productSlug },
      { tab, section, item: item ?? undefined, version: (tab === "versions" || tab === "publish") && version !== null ? version : undefined }
    );
    if (`${window.location.pathname}${window.location.search}` !== href) window.history.replaceState(null, "", href);
  }, [tab, section, item, version, event.slug, domainSlug, productSlug]);

  // ----- publish -----
  // Publish cuts a version from the SAVED draft, so it waits for a clean save: the button's state says so (publishButtonState).
  async function loadPublishPreview() {
    const result = await previewEventPublishAction(event.id, productId);
    return result.success ? { success: true as const, data: eventPublishPreview(result.data) } : result;
  }
  async function publishDraft(input: PublishInput) {
    const result = await publishAndDeployEventAction(event.id, productId, { ...input, title: deliveryTitle.trim() || undefined, ...(publishStatus?.pending?.stage === "pr" ? { pullRequest: prChoice } : {}) });
    if (!result.success) return result;
    afterPublish(result.data.deliveryError);
    return { success: true as const, data: { label: result.data.version?.label ?? publishStatus?.nextLabel ?? "" } };
  }
  // Publish reviews the delivery first: the version is cut and its PR prepared (nothing written), the dialog shows the files and diffs,
  // and its button opens the PR or adds the commit to the open one.
  const publishRequest = (input: PublishInput) => ({ ...input, title: deliveryTitle.trim() || undefined, ...(publishStatus?.pending?.stage === "pr" ? { pullRequest: prChoice } : {}) });
  const publishReview: PublishReview = {
    label: publishStatus?.workflow?.method === "git" ? "Review PR" : "Review delivery",
    prepare: async (input) => {
      const result = await prepareEventPublishAction(event.id, productId, publishRequest(input));
      return result.success ? { success: true as const, data: { label: result.data.label, preview: result.data.preview, deliveryError: result.data.deliveryError } } : result;
    },
    confirm: (run) => confirmEventPublishAction(event.id, productId, { runId: run.id, planHash: run.planHash }),
    onPrepared: () => { void refreshPublishStatus(); },
    onDelivered: (run, label) => {
      setDeliveryTitle("");
      toast.success(run.method === "git" ? `Publishing ${title} v${label}: the PR is on its way` : `Publishing ${title} v${label} to ${run.environment}`);
      void refreshPublishStatus();
    },
  };
  function afterPublish(deliveryError: string | null) {
    setDeliveryTitle(""); // a title is for one PR; the next publish starts from the generated one
    if (deliveryError) toast.error(`The version was created, but delivery was refused: ${deliveryError}`);
    else if (publishStatus?.workflow) toast.message(`Delivering to ${publishStatus.workflow.environment}`);
    void refreshPublishStatus();
  }
  /** No changes, but the first environment lacks the latest version (a refused delivery, a closed PR): deliver it again, no dialog. */
  async function redeliver() {
    setRedelivering(true);
    try {
      const result = await publishAndDeployEventAction(event.id, productId, {});
      if (!result.success) toast.error(actionErrorText(result));
      else afterPublish(result.data.deliveryError);
    } catch {
      toast.error(GENERIC_ACTION_ERROR);
    } finally {
      setRedelivering(false);
    }
  }
  async function stopWaiting(runId: string) {
    const result = await stopWaitingEventDeliveryAction(event.id, productId, runId).catch(() => null);
    if (!result?.success) toast.error(result ? actionErrorText(result) : GENERIC_ACTION_ERROR);
    void refreshPublishStatus();
  }
  // The default workflow's path past its first environment: the first promotion releases the snapshot (environment lifecycle), so
  // the Versions tab offers Release only to a single-environment path, which never promotes.
  const promotionPath = (() => {
    const envs = publishStatus?.environments ?? [];
    const first = envs.findIndex((e) => e.first);
    return first >= 0 ? { from: envs[first].environment, to: envs[first + 1]?.environment ?? null } : null;
  })();
  const buttonState: ButtonState = publishStatus
    ? publishButtonState(publishStatus, { dirty: draft.dirty, saving: draft.saving, problems: draft.problems.length })
    : { kind: "blocked", label: "Publish", sub: "checking…", enabled: false };
  const unpublished = publishStatus ? publishStatus.hasChanges || (!!publishStatus.nextLabel && !publishStatus.latestOnFirst) : event.hasUnpublishedChanges;

  // ----- rename -----
  // The name last confirmed by the server for THIS stored name: after `router.refresh()` the prop catches up and this stops mattering.
  const [renamed, setRenamed] = useState<{ from: string; to: string } | null>(null);
  const name = renamed !== null && renamed.from === event.name ? renamed.to : event.name;
  // The title people read (the draft's `info.title`, live while typing) and the identifier it would generate.
  const title = eventTitle(draft.doc.info.title, name);
  const [editing, setEditing] = useState(false);
  const [identifier, setIdentifier] = useState<IdentifierState>(() => ({ typed: name, style: identifierStyleOf(name) }));
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const renameInFlight = useRef(false);
  const typedIdentifier = identifierFor(draft.doc.info.title ?? "", identifier.typed, identifier.style).trim();

  /** Opens the identifier editor; `fromTitle` starts it on the identifier the title generates. */
  function startRename(fromTitle = false) {
    setIdentifier({ typed: fromTitle ? null : name, style: identifierStyleOf(name) });
    setRenameError(null);
    setEditing(true);
  }
  function cancelRename() {
    setEditing(false);
    setRenameError(null);
  }
  async function submitRename() {
    if (renameInFlight.current) return;
    const next = typedIdentifier;
    if (next === "") {
      setRenameError("An identifier is required.");
      return;
    }
    if (next === name) return cancelRename();
    if (eventIdentifierProblem(next)) return; // shown under the field while typing
    renameInFlight.current = true;
    setRenaming(true);
    setRenameError(null);
    try {
      const result = await renameEventAction(event.id, productId, next);
      if (!result.success) {
        setRenameError(actionErrorText(result));
        return;
      }
      setRenamed({ from: event.name, to: result.data.name });
      setEditing(false);
      toast.success("Identifier changed");
      // The URL follows the identifier: reload the event at its new address (a refresh of the old one would not find it).
      if (result.data.slug === event.slug) router.refresh();
      else router.replace(`${assetHref({ kind: "event", slug: result.data.slug, domainSlug, productSlug })}${window.location.search}`, { scroll: false });
    } catch {
      // A rejected server action (network drop, serialization error, unwrapped server throw): never print the cause.
      setRenameError(GENERIC_ACTION_ERROR);
    } finally {
      renameInFlight.current = false;
      setRenaming(false);
    }
  }
  function onIdentifierKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void submitRename();
    } else if (e.key === "Escape") {
      cancelRename();
    }
  }
  // The Identifier row of the Design tab's Metadata, under the title: shown, edited (renames the event at once), or offered from the title.
  const suggestedIdentifier = toIdentifier(draft.doc.info.title ?? "", identifierStyleOf(name));
  const identifierRow = editing ? (
    <IdentifierInput
      id="event-name-input" layout="row" title={draft.doc.info.title ?? ""} state={identifier} error={renameError} disabled={renaming} autoFocus
      hint={EVENT_IDENTIFIER_HINT} onKeyDown={onIdentifierKeyDown}
      onChange={(next) => { setIdentifier(next); setRenameError(null); }}
      extra={(
        <>
          <Button type="button" size="icon-sm" onClick={() => { void submitRename(); }} disabled={renaming} aria-label="Save identifier" data-testid="event-rename-save">
            {renaming ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" onClick={cancelRename} disabled={renaming} aria-label="Cancel" data-testid="event-rename-cancel">
            <X className="size-4" />
          </Button>
        </>
      )}
    />
  ) : (
    <div data-testid="event-identifier-row" className="space-y-space-1 sm:grid sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-start sm:gap-x-space-3 sm:space-y-0">
      <span className="block text-caption text-muted-foreground sm:flex sm:min-h-8 sm:items-center">Identifier</span>
      <div className="min-w-0 space-y-space-1">
        <div className="flex min-h-8 items-center gap-space-1">
          <code data-testid="event-identifier-value" className="min-w-0 break-all font-mono text-body-small text-foreground">{name}</code>
          <Button type="button" size="icon-sm" variant="ghost" onClick={() => startRename()} aria-label="Change identifier" data-testid="event-rename">
            <Pencil className="size-4" />
          </Button>
        </div>
        {suggestedIdentifier !== "" && suggestedIdentifier !== name && (
          <p data-testid="event-identifier-suggestion" className="flex flex-wrap items-center gap-space-1 text-caption text-muted-foreground">
            The title gives <code className="font-mono text-foreground">{suggestedIdentifier}</code>
            <Button type="button" variant="ghost" size="xs" data-testid="event-identifier-use-title" onClick={() => startRename(true)}>Use it…</Button>
          </p>
        )}
        <p className="text-caption text-muted-foreground">{EVENT_IDENTIFIER_HINT}</p>
      </div>
    </div>
  );

  // ----- delete -----
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteInFlight = useRef(false);
  // Opens the header's Publish dialog from the Publish tab (the unpublished candidate is delivered by publishing it).
  const openPublish = useRef<(() => void) | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  // Deprecate (or, once deprecated, the lifecycle dialog) sits in the "More actions" menu next to Delete.
  const lifecycle = useEventLifecycleDialog({
    eventId: event.id, productId, status: event.status, deprecation: event.deprecation, replacementName: data.replacementEvent?.name ?? null,
  });

  async function remove() {
    if (deleteInFlight.current) return;
    const removed = event.latestVersionLabel ? "Its draft and its published versions are" : "Its draft is";
    const ok = await confirm({
      title: `Delete event "${title}"?`,
      description: `${removed} removed with it.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok || deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setDeleteError(null);
    let deleted = false;
    try {
      const result = await deleteEventAction(event.id, productId);
      if (!result.success) {
        setDeleteError(actionErrorText(result));
        return;
      }
      deleted = true;
      setEventDeleted(true);
      void invalidateDomainsTree(); // the explorer reads a cached tree: without this the deleted row stays until a reload
      router.push(listHref);
    } catch {
      setDeleteError(GENERIC_ACTION_ERROR);
    } finally {
      deleteInFlight.current = false;
      // After a successful delete the page is on its way out: the button stays disabled until it is gone.
      if (!deleted) setDeleting(false);
    }
  }

  return (
    <div data-testid="event-page" className="animate-auth-fade-up space-y-space-4">
      {confirmDialog}
      <EventBreadcrumb crumbs={crumbs} />

      <div className="flex flex-wrap items-start justify-between gap-space-3">
        <div className="min-w-0 flex-1 space-y-space-2">
          <div className="flex min-w-0 flex-wrap items-center gap-space-2">
            <FileCode2 className="size-6 shrink-0" aria-hidden="true" />
            <h1 data-testid="event-title" className="min-w-0 break-words text-display text-foreground">{title}</h1>
          </div>
          <div data-testid="event-badges" className="flex flex-wrap items-center gap-space-2">
            <button
              type="button" data-testid="event-identifier" title="Identifier: used in the URL, the Git folder and the topic name. Click to change it."
              onClick={() => { goToDesign("metadata", null); startRename(); }}
              className="inline-flex max-w-full items-center gap-space-1 rounded-md border border-border px-space-2 py-0.5 font-mono text-caption text-muted-foreground outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="sr-only">Identifier: </span><span className="truncate">{name}</span>
              <Pencil aria-hidden="true" className="size-3 shrink-0" />
            </button>
            <Badge variant="secondary" data-testid="event-spec-badge">{specLabel(event.specType)}</Badge>
            {unpublished && (
              <span data-testid="event-unpublished" className="inline-flex items-center gap-1 text-caption text-warning">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" /> Unpublished changes
              </span>
            )}
          </div>
        </div>
        <div data-testid="event-header-actions" className="ml-auto flex shrink-0 items-center gap-space-2">
          {/* Deprecate and Delete are away from Publish: one stray click next to the primary action must not be able to remove the event. */}
          {lifecycle.dialog}
          <DropdownMenu>
            <DropdownMenuTrigger
              type="button" data-testid="event-actions" aria-label="More actions" title="More actions" disabled={deleting}
              className={buttonVariants({ variant: "outline", size: "icon", className: "text-muted-foreground" })}
            >
              {deleting ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <MoreHorizontal aria-hidden="true" className="size-4" />}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-40">
              {lifecycle.available && (
                <DropdownMenuItem data-testid="event-lifecycle" onClick={lifecycle.openDialog}>
                  <Archive aria-hidden="true" /> {lifecycle.label}…
                </DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" data-testid="event-delete" onClick={() => { void remove(); }}>
                <Trash2 aria-hidden="true" /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <PublishVersionButton
            subjectName={title} description="Publishing freezes the saved draft as an immutable version and delivers it, so producers and consumers can use it."
            loadPreview={loadPublishPreview} publish={publishDraft} testId="event-publish" openRef={openPublish} review={publishStatus?.workflow ? publishReview : undefined}
            deliversTo={publishStatus?.workflow ? { workflow: publishStatus.workflow.name, environment: publishStatus.workflow.environment } : undefined}
            deliveryTitle={{ value: deliveryTitle, onChange: setDeliveryTitle }}
            pullRequestChoice={publishStatus?.pending?.stage === "pr" ? { prNumber: publishStatus.pending.prNumber, prUrl: publishStatus.pending.prUrl, value: prChoice, onChange: setPrChoice } : undefined}
            trigger={(open) => publishStatus ? (
              <PublishSplitButton
                state={buttonState} status={publishStatus} testId="event-publish" busy={redelivering}
                onPublish={buttonState.kind === "redeliver" ? () => { void redeliver(); } : open}
                onStopWaiting={(runId) => { void stopWaiting(runId); }} onOpenDeployments={() => setTab("publish")}
              />
            ) : statusFailed ? (
              <Button variant="outline" data-testid="event-publish-retry" onClick={() => { void refreshPublishStatus(); }} className="h-auto flex-col items-start gap-0 py-1 leading-tight">
                <span className="text-body-small font-semibold">Retry</span>
                <span className="text-caption font-normal text-muted-foreground">couldn&apos;t load publish status</span>
              </Button>
            ) : (
              <Button variant="outline" disabled data-testid="event-publish" className="gap-1.5"><Loader2 className="size-4 animate-spin" aria-hidden="true" /> Publish</Button>
            )}
          />
          {/* Last, next to the right-hand panel it shows and hides. */}
          <IconAction
            label={isPanelCollapsed ? "Show code panel" : "Hide code panel"} testId="event-code-toggle" onClick={togglePanel} pressed={!isPanelCollapsed}
            icon={isPanelCollapsed ? <PanelRightOpen className="size-4" aria-hidden="true" /> : <PanelRightClose className="size-4" aria-hidden="true" />}
          />
        </div>
      </div>
      {deleteError && (
        <p data-testid="event-delete-error" role="alert" className="text-body-small text-destructive">{deleteError}</p>
      )}
      <EventLifecycleBanner status={event.status} deprecation={event.deprecation} replacement={data.replacementEvent ?? null} />

      <Tabs value={tab} onValueChange={(next) => setTab(next as EventTab)} className="gap-4">
        <div className="min-w-0 overflow-x-auto"><TabsList variant="line" activateOnFocus aria-label={`${title} sections`}>
          {EVENT_TABS.map((id) => (
            <TabsTrigger key={id} value={id} id={tabDomId(id)} data-testid={tabDomId(id)} className="flex-none">
              {TAB_LABELS[id]}
              {id === "alerts" && alerts.length > 0 && (
                <span
                  data-testid="event-alerts-count"
                  data-tone={alertCounts.error > 0 ? "error" : alertCounts.warning > 0 ? "warning" : "suggestion"}
                  className={cn(
                    "ml-1 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-caption tabular-nums",
                    alertCounts.error > 0 ? "bg-destructive/10 text-destructive" : alertCounts.warning > 0 ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground"
                  )}
                >
                  <span aria-hidden="true">{alerts.length}</span>
                  <span className="sr-only">{alerts.length === 1 ? "1 alert" : `${alerts.length} alerts`}</span>
                </span>
              )}
            </TabsTrigger>
          ))}
        </TabsList></div>

        {/* Every panel exists so every tab's aria-controls resolves. Design is never unmounted (unsaved edits live in its draft); the other tabs' content is. */}
        <TabsContent value="design" keepMounted data-testid="event-panel-design" className="flex-none text-[length:inherit]">
          <EventBuilder draft={draft} options={{ ...builderOptions, identifierRow, eventIdentity: { title, identifier: name } }} section={section} onSectionChange={setSection} item={item} onItemChange={setItem} active={tab === "design"} />
        </TabsContent>
        <TabsContent value="alerts" keepMounted data-testid="event-panel-alerts" className="flex-none text-[length:inherit]">
          {tab === "alerts" && <AlertsTab alerts={alerts} dirty={draft.dirty} onGoTo={goToDesign} />}
        </TabsContent>
        <TabsContent value="docs" keepMounted data-testid="event-panel-docs" className="flex-none text-[length:inherit]">
          {tab === "docs" && (
            <div className="space-y-space-3">
              {draft.dirty && (
                <p data-testid="preview-unsaved-note" className="text-body-small text-muted-foreground">
                  These docs show your unsaved changes. Go back to Design to save them.
                </p>
              )}
              <EventPreview title={title} state={docs} blocked={draft.problems.length > 0} onBackToDesign={() => setTab("design")} />
            </div>
          )}
        </TabsContent>
        <TabsContent value="versions" keepMounted data-testid="event-panel-versions" className="flex-none text-[length:inherit]">
          {tab === "versions" && (
            <VersionsTab eventId={event.id} productId={productId} latestLabel={event.latestVersionLabel} version={version} onVersionChange={setVersion} onDeploy={(label) => { setVersion(label); setTab("publish"); }} compatibility={data.compatibility} onReleased={() => router.refresh()} releaseOnPromotion={promotionPath?.to ? { from: promotionPath.from, to: promotionPath.to } : undefined} />
          )}
        </TabsContent>
        <TabsContent value="publish" keepMounted data-testid="event-panel-publish" className="min-w-0 flex-none text-[length:inherit]">
          {tab === "publish" && <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading publish workflows…</p>}>
            <EventDeployments eventId={event.id} productId={productId} eventName={title} initialVersion={version ?? undefined}
              candidate={publishStatus?.hasChanges ? publishStatus.nextLabel : null}
              onOpenDeployments={() => setTab("deployments")}
              onPublish={() => { if (buttonState.kind === "redeliver") void redeliver(); else openPublish.current?.(); }} />
          </Suspense>}
        </TabsContent>
        <TabsContent value="deployments" keepMounted data-testid="event-panel-deployments" className="min-w-0 flex-none text-[length:inherit]">
          {tab === "deployments" && <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading deployments…</p>}>
            <DeploymentsBoard eventId={event.id} productId={productId} eventName={title} />
          </Suspense>}
        </TabsContent>
        <TabsContent value="used-by" keepMounted data-testid="event-panel-used-by" className="flex-none text-[length:inherit]">
          {tab === "used-by" && <UsedByPanel subject={{ kind: "event", eventId: event.id }} title="Used by" emptyText="No other event references this one." />}
        </TabsContent>
      </Tabs>

      <UnsavedChangesDialog
        pending={leave.pending} saving={draft.saving} error={draft.error}
        onSaveAndLeave={draft.save} onDiscardAndLeave={draft.discard} onStay={() => leave.pending?.stay()}
      />
    </div>
  );
}
