"use client"

import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react"
import type { VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"

/**
 * Low-level pagination primitives (shadcn/ui Pagination, adapted to this repo's `buttonVariants`). Compose them yourself for custom
 * controls, or use `DataPagination` from `./data-pagination` for the standard toolbar. Links render as `<a>` by default; pass `render`
 * (for example `render={<button type="button" />}`) to render a button instead.
 */
function Pagination({ className, ...props }: React.ComponentProps<"nav">) {
  return (
    <nav
      role="navigation"
      aria-label="pagination"
      data-slot="pagination"
      className={cn("mx-auto flex w-full justify-center", className)}
      {...props}
    />
  )
}

function PaginationContent({
  className,
  ...props
}: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn("flex flex-row items-center gap-1", className)}
      {...props}
    />
  )
}

function PaginationItem({ ...props }: React.ComponentProps<"li">) {
  return <li data-slot="pagination-item" {...props} />
}

// Spread rather than written inline: hyphenated data attributes fail the excess-property check on typed anchor props.
const LINK_SLOT = { "data-slot": "pagination-link" } as React.ComponentProps<"a">

type PaginationLinkProps = useRender.ComponentProps<"a"> &
  Pick<VariantProps<typeof buttonVariants>, "size"> & {
    isActive?: boolean
    disabled?: boolean
  }

function PaginationLink({
  className,
  isActive,
  size = "icon",
  render,
  ...props
}: PaginationLinkProps) {
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      {
        className: cn(
          buttonVariants({
            variant: isActive ? "outline" : "ghost",
            size,
          }),
          isActive && "pointer-events-none",
          className
        ),
      },
      {
        "aria-current": isActive ? "page" : undefined,
        ...LINK_SLOT,
        ...props,
      }
    ),
    render,
    state: { slot: "pagination-link", active: Boolean(isActive) },
  })
}

function PaginationPrevious({
  className,
  text = "Previous",
  ...props
}: PaginationLinkProps & { text?: string }) {
  return (
    <PaginationLink
      aria-label="Go to previous page"
      size="default"
      className={cn("gap-1 px-2.5 sm:pl-2.5", className)}
      {...props}
    >
      <ChevronLeftIcon />
      <span className="hidden sm:block">{text}</span>
    </PaginationLink>
  )
}

function PaginationNext({
  className,
  text = "Next",
  ...props
}: PaginationLinkProps & { text?: string }) {
  return (
    <PaginationLink
      aria-label="Go to next page"
      size="default"
      className={cn("gap-1 px-2.5 sm:pr-2.5", className)}
      {...props}
    >
      <span className="hidden sm:block">{text}</span>
      <ChevronRightIcon />
    </PaginationLink>
  )
}

function PaginationEllipsis({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="pagination-ellipsis"
      className={cn("flex size-8 items-center justify-center text-muted-foreground", className)}
      {...props}
    >
      <EllipsisIcon className="size-4" aria-hidden />
      <span className="sr-only">More pages</span>
    </span>
  )
}

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
}
export type { PaginationLinkProps }
