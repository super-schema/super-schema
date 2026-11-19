"use client"

import * as React from "react"
import { ChevronsLeftIcon, ChevronsRightIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { NativeSelect } from "@/components/ui/native-select"
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination"

export const DEFAULT_PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const

/** A slot in the numbered-page strip: a 1-based page number, or a gap marker. Gap markers are string tokens so React keys stay stable. */
export type PageWindowItem = number | "ellipsis-start" | "ellipsis-end"

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function toPositiveInt(value: number, fallback: number) {
  const n = Math.floor(value)
  return Number.isFinite(n) && n >= 1 ? n : fallback
}

function range(from: number, to: number): number[] {
  const out: number[] = []
  for (let i = from; i <= to; i++) out.push(i)
  return out
}

/**
 * The numbered-page strip for a pager: always the first `boundaries` and last `boundaries` pages, plus `siblings` pages either side of the
 * current page, with gap markers where pages are skipped. A gap that would hide exactly one page is shown as that page instead of an
 * ellipsis. The result always has the same number of slots once there are enough pages, so the strip does not change width as you page.
 *
 * @example pageWindow(4, 8)            // [1, 2, 3, 4, 5, 'ellipsis-end', 8]
 * @example pageWindow(8, 10)          // [1, 'ellipsis-start', 6, 7, 8, 9, 10]
 * @example pageWindow(1, 3)           // [1, 2, 3]
 */
export function pageWindow(
  page: number,
  totalPages: number,
  siblings = 1,
  boundaries = 1
): PageWindowItem[] {
  const last = Math.floor(totalPages)
  if (!(last >= 1)) return []

  const s = Math.max(0, Math.floor(siblings) || 0)
  const b = Math.max(1, Math.floor(boundaries) || 1)
  const current = clamp(Math.floor(page) || 1, 1, last)

  // Every page fits without any gap marker.
  if (last <= 2 * b + 2 * s + 3) return range(1, last)

  const showStartGap = current - s > b + 2
  const showEndGap = current + s < last - (b + 1)

  if (!showStartGap && showEndGap) {
    // Near the start: show a run from the beginning, then the end boundary.
    return [
      ...range(1, 2 * s + 2 + b),
      "ellipsis-end",
      ...range(last - b + 1, last),
    ]
  }

  if (showStartGap && !showEndGap) {
    // Near the end: the start boundary, then a run up to the last page.
    return [
      ...range(1, b),
      "ellipsis-start",
      ...range(last - (2 * s + 2 + b) + 1, last),
    ]
  }

  if (showStartGap && showEndGap) {
    return [
      ...range(1, b),
      "ellipsis-start",
      ...range(current - s, current + s),
      "ellipsis-end",
      ...range(last - b + 1, last),
    ]
  }

  // Unreachable once the early return above has run: with no gap on either side every page is in view.
  return range(1, last)
}

export interface DataPaginationProps {
  /** 1-based current page. Clamped into range when `total` or `pageSize` shrink. */
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  /** Enables the page-size select. Changing the size also moves back to page 1. */
  onPageSizeChange?: (pageSize: number) => void
  pageSizeOptions?: readonly number[]
  /** Noun for the summary line, for example "attributes". */
  itemLabel?: string
  disabled?: boolean
  className?: string
  /**
   * Switches the controls to real links for server-side paging. Each page control becomes an `<a href>` built from this function; disabled
   * controls render as inert, `aria-disabled` elements. Without it, controls are buttons that call `onPageChange`.
   */
  getPageHref?: (page: number) => string
  /** Keeps the control visible even when every item fits on one page. Hidden by default in that case. */
  alwaysShow?: boolean
}

type LinkTargetProps = {
  href?: string
  render?: React.ReactElement
  disabled?: boolean
  onClick?: () => void
  className?: string
  "aria-disabled"?: boolean
}

export function DataPagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  itemLabel = "items",
  disabled = false,
  className,
  getPageHref,
  alwaysShow = false,
}: DataPaginationProps) {
  const selectId = React.useId()
  const size = toPositiveInt(pageSize, 10)
  const totalItems = Math.max(0, Math.floor(total) || 0)
  const totalPages = Math.max(1, Math.ceil(totalItems / size))
  const current = clamp(Math.floor(page) || 1, 1, totalPages)

  // Keep the parent's page in step with the clamped page when the data shrinks.
  React.useEffect(() => {
    if (current !== page) onPageChange(current)
  }, [current, page, onPageChange])

  const sizes = React.useMemo(() => {
    const values = new Set<number>()
    for (const option of pageSizeOptions) values.add(toPositiveInt(option, 1))
    values.add(size)
    return [...values].sort((a, b) => a - b)
  }, [pageSizeOptions, size])

  if (!alwaysShow && totalItems <= Math.min(...sizes)) return null

  const firstItem = totalItems === 0 ? 0 : (current - 1) * size + 1
  const lastItem = Math.min(current * size, totalItems)
  const atStart = disabled || current <= 1
  const atEnd = disabled || current >= totalPages

  const goTo = (target: number) => {
    const next = clamp(target, 1, totalPages)
    if (next !== current) onPageChange(next)
  }

  // Props that make a pager control either a real link or a button, depending on `getPageHref`.
  const targetProps = (target: number, isDisabled: boolean): LinkTargetProps => {
    if (getPageHref) {
      if (isDisabled) {
        return {
          render: <span />,
          "aria-disabled": true,
          className: "pointer-events-none opacity-50",
        }
      }
      return { href: getPageHref(target) }
    }
    // A disabled control stays focusable (aria-disabled, no action): a focused button that is disabled drops focus to the page body.
    if (isDisabled) {
      return {
        render: <button type="button" />,
        "aria-disabled": true,
        className: "pointer-events-none opacity-50",
      }
    }
    return {
      render: <button type="button" />,
      onClick: () => goTo(target),
    }
  }

  const windowItems = pageWindow(current, totalPages, 1, 1)

  return (
    <div
      data-slot="data-pagination"
      className={cn(
        "flex flex-col gap-space-3 sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="flex flex-wrap items-center gap-space-3 text-body-small text-muted-foreground">
        {onPageSizeChange ? (
          <div className="flex items-center gap-space-2">
            <label htmlFor={selectId}>Per page</label>
            <NativeSelect
              id={selectId}
              className="w-auto pr-7"
              value={size}
              disabled={disabled}
              onChange={(event) => {
                onPageSizeChange(Number(event.target.value))
                if (current !== 1) onPageChange(1)
              }}
            >
              {sizes.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        <p aria-live="polite">
          Showing {firstItem}–{lastItem} of {totalItems} {itemLabel}
        </p>
      </div>

      <Pagination aria-label="Pagination" className="mx-0 w-auto justify-end">
        <PaginationContent>
          <PaginationItem className="hidden sm:block">
            <PaginationLink
              size="icon"
              aria-label="First page"
              {...targetProps(1, atStart)}
            >
              <ChevronsLeftIcon />
            </PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationPrevious
              aria-label="Previous page"
              {...targetProps(current - 1, atStart)}
            />
          </PaginationItem>
          {windowItems.map((item) => {
            if (typeof item !== "number") {
              return (
                <PaginationItem key={item} className="hidden sm:block">
                  <PaginationEllipsis />
                </PaginationItem>
              )
            }
            const isActive = item === current
            // In button mode the current page is not a control: it is shown as text with aria-current, not a button that does nothing.
            const itemProps = isActive && !getPageHref ? { render: <span /> } : targetProps(item, disabled)
            return (
              <PaginationItem
                key={item}
                className={cn(!isActive && "hidden sm:block")}
              >
                <PaginationLink
                  size="icon"
                  isActive={isActive}
                  aria-label={`Page ${item}`}
                  {...itemProps}
                >
                  {item}
                </PaginationLink>
              </PaginationItem>
            )
          })}
          <PaginationItem>
            <PaginationNext
              aria-label="Next page"
              {...targetProps(current + 1, atEnd)}
            />
          </PaginationItem>
          <PaginationItem className="hidden sm:block">
            <PaginationLink
              size="icon"
              aria-label="Last page"
              {...targetProps(totalPages, atEnd)}
            >
              <ChevronsRightIcon />
            </PaginationLink>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  )
}

export interface UsePagedListOptions {
  /** Initial page size. Defaults to 10. */
  pageSize?: number
  /** When any value changes (for example a search query or filter), paging returns to page 1. */
  resetKeys?: readonly unknown[]
}

export interface PagedList<T> {
  pageItems: T[]
  /** 1-based current page, always within range. */
  page: number
  setPage: (page: number) => void
  pageSize: number
  setPageSize: (pageSize: number) => void
  total: number
  totalPages: number
}

function sameKeys(a: readonly unknown[], b: readonly unknown[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false
  }
  return true
}

/**
 * Client-side paging for an in-memory array. Pair it with `DataPagination` for the controls. Changing the page size returns to page 1,
 * and so does any change to `resetKeys`. Shrinking the array clamps the page into range.
 */
export function usePagedList<T>(
  items: readonly T[],
  { pageSize: initialPageSize = 10, resetKeys = [] }: UsePagedListOptions = {}
): PagedList<T> {
  const [pageSize, setPageSizeState] = React.useState(() =>
    toPositiveInt(initialPageSize, 10)
  )
  const [requestedPage, setRequestedPage] = React.useState(1)
  const [prevResetKeys, setPrevResetKeys] = React.useState(resetKeys)

  // Reset during render (the React pattern for state derived from props) so the first paint already shows page 1.
  if (!sameKeys(prevResetKeys, resetKeys)) {
    setPrevResetKeys(resetKeys)
    setRequestedPage(1)
  }

  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const page = clamp(requestedPage, 1, totalPages)

  if (requestedPage !== page) setRequestedPage(page)

  const pageItems = React.useMemo(
    () => items.slice((page - 1) * pageSize, page * pageSize),
    [items, page, pageSize]
  )

  const setPage = React.useCallback(
    (next: number) => {
      setRequestedPage(clamp(Math.floor(next) || 1, 1, totalPages))
    },
    [totalPages]
  )

  const setPageSize = React.useCallback((next: number) => {
    setPageSizeState(toPositiveInt(next, 10))
    setRequestedPage(1)
  }, [])

  return { pageItems, page, setPage, pageSize, setPageSize, total, totalPages }
}
