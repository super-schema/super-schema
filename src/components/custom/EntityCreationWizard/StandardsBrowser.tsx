"use client";

import { useEffect, useMemo, useState } from "react";
import { pluralize } from "@/lib/pluralize";
import { Search, ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataPagination, usePagedList } from "@/components/ui/data-pagination";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getAllStandards, getStandardsBySource, type StandardTemplate } from "@/lib/schema-standards";
import type { TenantLibrarySummary, TenantStandardTemplate, TenantTemplatePage } from "@/services/standard-library.service";

/** A template the wizard can instantiate: a built-in one, or an entity of a tenant standard library. */
export type BrowsableTemplate = StandardTemplate | TenantStandardTemplate;

/** The tenant's libraries, as `GET /api/standard-libraries` answers them. Their templates are paged separately. */
export interface TenantStandardLibraries {
  libraries: TenantLibrarySummary[];
}

export const STANDARD_LIBRARIES_URL = "/api/standard-libraries";
export const STANDARD_TEMPLATES_URL = "/api/standard-libraries/templates";

/** Templates shown per page, and the sizes the user may pick. Built-in and tenant templates page the same way. */
export const TEMPLATE_PAGE_SIZE = 24;
export const TEMPLATE_PAGE_SIZE_OPTIONS = [12, 24, 48, 96] as const;

/** A pause after the last keystroke before the search runs, so typing does not fetch once per letter. */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * The tabs. "All" lists the built-in libraries; a tenant library is searched on its own tab (its templates are paged by the server, and a
 * merged list of built-in and tenant pages cannot be paged in one place).
 */
const BUILT_IN_TABS: { id: string; label: string; source: string | null }[] = [
  { id: "all", label: "All", source: null },
  { id: "schema.org", label: "Schema.org", source: "schema.org" },
  { id: "financial", label: "Financial", source: "financial" },
  { id: "healthcare-fhir", label: "Healthcare", source: "healthcare-fhir" },
  { id: "fast", label: "FAST", source: "fast" },
  { id: "icaew-fmc", label: "ICAEW", source: "icaew-fmc" },
  { id: "smart", label: "SMART", source: "smart" },
  { id: "wso-formatting", label: "WSO Formatting", source: "wso-formatting" },
  { id: "fibo", label: "FIBO / FIB-DM", source: "fibo" },
];

const LIBRARY_TAB_PREFIX = "library:";
const ALL_CATEGORIES = "__all__";

/** The outcome of one library-list attempt. `attempt` says which attempt it answers: an older answer reads as "loading" for a retry. */
type LibraryLoad =
  | { status: "loading" }
  | { status: "ready"; attempt: number; libraries: TenantLibrarySummary[] }
  | { status: "error"; attempt: number; message: string };

/** The outcome of one page request. It names the URL and attempt it answers, so an answer to an older request never reads as the current one. */
type PageLoad =
  | { status: "loading" }
  | { status: "ready"; url: string; attempt: number; page: TenantTemplatePage }
  | { status: "error"; url: string; attempt: number; message: string };

function isTenantTemplate(template: BrowsableTemplate): template is TenantStandardTemplate {
  return "libraryId" in template;
}

function templateKey(template: BrowsableTemplate): string {
  return `${isTenantTemplate(template) ? template.libraryId : template.source}::${template.entityName}`;
}

/** Loads the tenant libraries (once per attempt). Built-in templates do not wait for it. */
function useTenantLibraries(attempt: number): LibraryLoad {
  const [answer, setAnswer] = useState<Exclude<LibraryLoad, { status: "loading" }> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(STANDARD_LIBRARIES_URL, { signal: controller.signal, credentials: "same-origin" })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as Partial<TenantStandardLibraries> & { error?: string };
        if (!res.ok) throw new Error(data.error ?? `Request failed with status ${res.status}`);
        return data;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setAnswer({ status: "ready", attempt, libraries: data.libraries ?? [] });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setAnswer({ status: "error", attempt, message: e instanceof Error ? e.message : "Could not load the enterprise libraries." });
      });
    return () => controller.abort();
  }, [attempt]);

  return answer && answer.attempt === attempt ? answer : { status: "loading" };
}

/**
 * Loads one page of a tenant library's templates. A new URL (or a retry) aborts the request in flight, and only the answer to the current
 * URL and attempt is returned, so out-of-order responses never overwrite a newer page.
 */
function useTenantTemplatePage(url: string | null, attempt: number): PageLoad {
  const [answer, setAnswer] = useState<Exclude<PageLoad, { status: "loading" }> | null>(null);

  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, credentials: "same-origin" })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as Partial<TenantTemplatePage> & { error?: string };
        if (!res.ok) throw new Error(data.error ?? `Request failed with status ${res.status}`);
        return data as TenantTemplatePage;
      })
      .then((page) => {
        if (controller.signal.aborted) return;
        setAnswer({ status: "ready", url, attempt, page });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setAnswer({ status: "error", url, attempt, message: e instanceof Error ? e.message : "Could not load the templates." });
      });
    return () => controller.abort();
  }, [url, attempt]);

  if (url === null || !answer || answer.url !== url || answer.attempt !== attempt) return { status: "loading" };
  return answer;
}

/** The longest search text the templates route takes (the service refuses a longer one). */
const SEARCH_MAX_LENGTH = 200;

function buildTemplatesUrl(params: { library: string; category: string | null; q: string; page: number; pageSize: number }): string {
  const search = new URLSearchParams({ library: params.library, page: String(params.page), pageSize: String(params.pageSize) });
  if (params.category) search.set("category", params.category);
  if (params.q) search.set("q", params.q.slice(0, SEARCH_MAX_LENGTH));
  return `${STANDARD_TEMPLATES_URL}?${search.toString()}`;
}

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

interface StandardsBrowserProps {
  onSelect: (template: BrowsableTemplate) => void;
  onBack: () => void;
}

export function StandardsBrowser({ onSelect, onBack }: StandardsBrowserProps) {
  const [activeTab, setActiveTab] = useState<string>("all");
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const [category, setCategory] = useState<string>(ALL_CATEGORIES);
  // The current page of a tenant library, tied to the filter it was set under. A filter change makes the stored key stale, which reads as
  // page 1 with no effect needed.
  const [tenantPage, setTenantPage] = useState<{ filterKey: string | null; page: number }>({ filterKey: null, page: 1 });
  const [tenantPageSize, setTenantPageSize] = useState<number>(TEMPLATE_PAGE_SIZE);
  // The total of the last page that arrived, so the pager keeps its size while the next page loads.
  const [lastTenantTotal, setLastTenantTotal] = useState(0);
  const [libraryAttempt, setLibraryAttempt] = useState(0);
  const [pageAttempt, setPageAttempt] = useState(0);
  const tenant = useTenantLibraries(libraryAttempt);

  const tenantReady = tenant.status === "ready" ? tenant : null;
  const libraryTabs = tenantReady ? tenantReady.libraries : [];
  const selectedLibrary = libraryTabs.find((lib) => `${LIBRARY_TAB_PREFIX}${lib.slug}` === activeTab) ?? null;
  const inLibrary = selectedLibrary !== null;

  // A tenant tab that vanished (the libraries reloaded without it) falls back to "All".
  const effectiveTab = activeTab.startsWith(LIBRARY_TAB_PREFIX) && !inLibrary && tenantReady ? "all" : activeTab;

  // Built-in templates: filtered and paged here, in memory.
  const builtInMatches = useMemo<StandardTemplate[]>(() => {
    if (inLibrary) return [];
    const source = BUILT_IN_TABS.find((tab) => tab.id === effectiveTab)?.source ?? null;
    const pool = source ? getStandardsBySource(source as StandardTemplate["source"]) : getAllStandards();
    const q = search.toLowerCase();
    if (!q) return pool;
    return pool.filter((t) => t.entityName.toLowerCase().includes(q) || t.description.toLowerCase().includes(q));
  }, [effectiveTab, inLibrary, search]);
  const builtIn = usePagedList(builtInMatches, { pageSize: TEMPLATE_PAGE_SIZE, resetKeys: [effectiveTab, search] });

  // Tenant templates: one page from the server, for the selected library, its subject area and the search text.
  const tenantFilterKey = JSON.stringify([effectiveTab, category, search]);
  const tenantCurrentPage = tenantPage.filterKey === tenantFilterKey ? tenantPage.page : 1;
  const tenantUrl = selectedLibrary
    ? buildTemplatesUrl({
        library: selectedLibrary.slug,
        category: category !== ALL_CATEGORIES ? category : null,
        q: search,
        page: tenantCurrentPage,
        pageSize: tenantPageSize,
      })
    : null;
  const remote = useTenantTemplatePage(tenantUrl, pageAttempt);
  const remoteReady = remote.status === "ready" ? remote.page : null;

  // Adjusted during render (the React pattern for state derived from props), so the pager never paints a stale total.
  if (remoteReady && remoteReady.total !== lastTenantTotal) setLastTenantTotal(remoteReady.total);

  const shown: BrowsableTemplate[] = inLibrary ? (remoteReady?.items ?? []) : builtIn.pageItems;
  const total = inLibrary ? (remoteReady?.total ?? 0) : builtIn.total;
  // The pager's total: while a tenant page loads, the total of the last page that arrived (the pager stays mounted, so focus stays on it).
  const pagerTotal = inLibrary ? (remoteReady ? remoteReady.total : lastTenantTotal) : builtIn.total;
  const page = inLibrary ? (remoteReady?.page ?? tenantCurrentPage) : builtIn.page;
  const pageSize = inLibrary ? tenantPageSize : builtIn.pageSize;
  const templatesLoading = inLibrary && remote.status === "loading";
  const templatesError = inLibrary && remote.status === "error" ? remote.message : null;
  const skippedTemplates = inLibrary && remoteReady ? remoteReady.skipped : 0;

  // Subject areas of the selected library (filter chips). Only offered when a tenant library is selected.
  const categories = selectedLibrary ? selectedLibrary.categoryCounts : [];

  function selectTab(id: string) {
    setActiveTab(id);
    setCategory(ALL_CATEGORIES);
    setTenantPage({ filterKey: null, page: 1 });
  }

  function changeCategory(value: string) {
    setCategory(value);
    setTenantPage({ filterKey: null, page: 1 });
  }

  function changeTenantPage(next: number) {
    setTenantPage({ filterKey: tenantFilterKey, page: next });
  }

  function changeTenantPageSize(next: number) {
    setTenantPageSize(next);
    setTenantPage({ filterKey: null, page: 1 });
  }

  return (
    <div className="space-y-space-4">
      {/* Back + Search */}
      <div className="flex items-center gap-space-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="text-muted-foreground"
        >
          <ArrowLeft className="size-4" />
          Back
        </Button>
        <div className="flex-1 flex items-center gap-space-2 bg-muted rounded-lg px-space-3 py-1.5">
          <Search className="w-4 h-4 text-muted-foreground shrink-0" />
          <input
            type="text"
            placeholder="Search standards..."
            data-testid="standards-search"
            aria-label="Search standards"
            maxLength={SEARCH_MAX_LENGTH}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              // A new search starts on page 1 (the stored page is for the filter it was set under).
              setTenantPage({ filterKey: null, page: 1 });
            }}
            className="bg-transparent text-body-small text-foreground placeholder:text-muted-foreground outline-none w-full"
            autoFocus
          />
        </div>
      </div>

      {/* Library tabs: built-in first, then one per tenant library */}
      <Tabs value={effectiveTab} onValueChange={(value) => selectTab(value)}>
        <TabsList variant="line" className="flex-wrap">
          {BUILT_IN_TABS.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id} className="flex-none">
              {tab.label}
            </TabsTrigger>
          ))}
          {libraryTabs.map((lib) => (
            <TabsTrigger
              key={lib.id}
              value={`${LIBRARY_TAB_PREFIX}${lib.slug}`}
              className="flex-none px-space-3"
              data-testid="standards-library-tab"
              data-library={lib.slug}
            >
              {lib.name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {tenant.status === "loading" && (
        <p role="status" className="text-caption text-muted-foreground">
          Loading enterprise libraries...
        </p>
      )}
      {tenant.status === "error" && (
        <div role="alert" className="flex items-center gap-space-2 text-caption text-destructive">
          <span>Enterprise libraries could not be loaded. {tenant.message}</span>
          <Button variant="ghost" size="sm" onClick={() => setLibraryAttempt((n) => n + 1)} data-testid="standards-library-retry">
            Retry
          </Button>
        </div>
      )}

      {/* Subject-area filter: a tenant library's entities are grouped by subject area */}
      {selectedLibrary && categories.length > 0 && (
        <div className="flex flex-wrap gap-space-2" role="group" aria-label="Subject area" data-testid="standards-category-filter">
          {[{ name: ALL_CATEGORIES, count: selectedLibrary.entityCount }, ...categories].map(({ name, count }) => (
            <Button
              key={name}
              type="button"
              variant={category === name ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={category === name}
              onClick={() => changeCategory(name)}
              className="h-7 text-caption"
              data-testid="standards-category"
              data-category={name}
            >
              {name === ALL_CATEGORIES ? "All subject areas" : name}
              <span className="ml-1 text-muted-foreground/70">{count}</span>
            </Button>
          ))}
        </div>
      )}

      {/* Template cards */}
      {templatesLoading ? (
        <div role="status" className="space-y-space-3">
          <span className="sr-only">Loading templates...</span>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-space-3" data-testid="standards-skeleton">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-[88px] rounded-lg border border-border/50 bg-muted/60 animate-pulse" />
            ))}
          </div>
        </div>
      ) : templatesError ? (
        <div role="alert" className="flex items-center gap-space-2 text-caption text-destructive">
          <span>Templates could not be loaded. {templatesError}</span>
          <Button variant="ghost" size="sm" onClick={() => setPageAttempt((n) => n + 1)} data-testid="standards-templates-retry">
            Retry
          </Button>
        </div>
      ) : total === 0 ? (
        <p className="text-body-small text-muted-foreground text-center py-space-6">
          No templates found{search ? ` for "${search}"` : ""}.
        </p>
      ) : (
        <>
          <p className="text-caption text-muted-foreground/70" data-testid="standards-count">
            {pluralize(total, "template")}
            {skippedTemplates > 0 ? ` · ${skippedTemplates} on this page could not be read and are not shown` : ""}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-space-3">
            {shown.map((template) => {
              const tenantTemplate = isTenantTemplate(template) ? template : null;
              return (
                <button
                  key={templateKey(template)}
                  type="button"
                  data-testid="standards-template"
                  data-name={template.entityName}
                  data-source={template.source}
                  data-library={tenantTemplate?.librarySlug}
                  onClick={() => onSelect(template)}
                  className="surface-glass rounded-lg border border-border/50 p-space-4 text-left hover:border-primary/40 hover:bg-accent/20 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <div className="flex items-start justify-between mb-space-2">
                    <h4 className="text-body text-foreground font-medium">{template.entityName}</h4>
                    <Badge variant="secondary" className="text-[10px] h-4 px-1 shrink-0">
                      {tenantTemplate ? tenantTemplate.libraryName : template.source}
                    </Badge>
                  </div>
                  <p className="text-caption text-muted-foreground line-clamp-2 mb-space-2">{template.description}</p>
                  <span className="text-caption text-muted-foreground/60">
                    {pluralize(template.fields.length, "field")}
                    {tenantTemplate?.category ? ` · ${tenantTemplate.category}` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
      {/* The pager stays mounted while a page loads, so keyboard focus on Next or Previous is not lost to the skeleton. */}
      {pagerTotal > 0 && (
        <DataPagination
          page={page}
          pageSize={pageSize}
          total={pagerTotal}
          onPageChange={inLibrary ? changeTenantPage : builtIn.setPage}
          onPageSizeChange={inLibrary ? changeTenantPageSize : builtIn.setPageSize}
          pageSizeOptions={TEMPLATE_PAGE_SIZE_OPTIONS}
          itemLabel="templates"
        />
      )}
    </div>
  );
}
