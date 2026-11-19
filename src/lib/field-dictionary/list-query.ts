/**
 * The query of the tenant field dictionary list: a search text and a page. Plain values only (no React, no server-only code), so the admin
 * page (server) and the list (client) read and write the same URL: `?q=&page=&pageSize=`. Defaults are left out of the URL.
 */

/** The page sizes the list offers (the pager's choices). */
export const FIELD_LIST_PAGE_SIZES = [10, 25, 50, 100] as const;
export const FIELD_LIST_DEFAULT_PAGE_SIZE = 25;
/** The largest page the service serves in one request. */
export const FIELD_LIST_MAX_PAGE_SIZE = 100;
/** The longest search text the service uses; anything beyond it is cut. */
export const FIELD_LIST_MAX_QUERY_LENGTH = 200;

export interface FieldListQuery {
  /** The search text, trimmed. Empty = every entry. */
  q: string;
  /** 1-based page. */
  page: number;
  pageSize: number;
}

export const DEFAULT_FIELD_LIST_QUERY: FieldListQuery = { q: "", page: 1, pageSize: FIELD_LIST_DEFAULT_PAGE_SIZE };

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function positiveInt(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return n >= 1 ? n : undefined;
}

/** Reads the list query from URL search params. Anything unusable falls back to the default (a page size outside the offered ones too). */
export function parseFieldListQuery(params: SearchParams = {}): FieldListQuery {
  const q = (first(params.q) ?? "").trim().slice(0, FIELD_LIST_MAX_QUERY_LENGTH);
  const page = positiveInt(first(params.page)) ?? 1;
  const size = positiveInt(first(params.pageSize));
  const pageSize = size !== undefined && (FIELD_LIST_PAGE_SIZES as readonly number[]).includes(size) ? size : FIELD_LIST_DEFAULT_PAGE_SIZE;
  return { q, page: Math.min(page, 1_000_000), pageSize };
}

/** The address of the list in a given state: the pathname with the non-default parts of the query as search params. */
export function fieldListHref(pathname: string, query: FieldListQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.page > 1) params.set("page", String(query.page));
  if (query.pageSize !== FIELD_LIST_DEFAULT_PAGE_SIZE) params.set("pageSize", String(query.pageSize));
  const search = params.toString();
  return search ? `${pathname}?${search}` : pathname;
}
