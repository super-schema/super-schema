"use client"

import { createContext, useContext } from "react"
import type * as React from "react"
import Link from "next/link"

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cva } from "class-variance-authority"

import { cn } from "@/lib/utils"

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className
      )}
      {...props}
    />
  )
}

/*
 * Tab levels (the tab hierarchy scheme). Each nesting level has its own shape, lighter and smaller the deeper it sits, so the shape alone
 * tells the user how deep they are:
 *   L1 context      `TabsList variant="folder"` + `TabsFolderPanel` — whose data you see (tenant, workspace); folder tab on a card
 *   L2 section      `variant="line"` (or `TabsNav variant="line"`) — main areas inside the context; text with the accent underline, the
 *                   only level that uses the accent
 *   L3 sub-section  `variant="rail"` (or `TabsNav variant="rail"`) — vertical list of pages inside a section; grey fill and edge mark
 *   L4 view         `variant="default"` — small segmented switch over the same content (12px, grey track, raised pill)
 * Levels may be skipped, never reordered; only L3 is vertical. `TabsNav` is for levels that change the URL (real links).
 */
type TabsListVariant = "default" | "line" | "rail" | "folder"
const TabsListVariantContext = createContext<TabsListVariant>("default")

const tabsListVariants = cva("group/tabs-list inline-flex min-w-0 text-muted-foreground", {
  variants: {
    variant: {
      /** L4 view. */
      default: "w-fit items-center gap-0.5 rounded-lg bg-muted p-[3px]",
      /** L2 section. The rule is an inset shadow so a scrolling list does not clip the active underline. */
      line: "w-full items-end justify-start gap-space-6 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--border)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
      /** L3 sub-section (vertical). */
      rail: "flex-col items-stretch gap-0.5",
      /** L1 context. The active tab is the label of a card (`TabsFolderPanel`) right below the list; tabs that do not fit scroll sideways with
       *  the scrollbar hidden and the right edge faded. The list, not the tab, overlaps the card's top border by 1px, so the scroll container
       *  does not clip the active tab's bottom edge. */
      folder: "-mb-px w-full items-end justify-start gap-0.5 overflow-x-auto overflow-y-hidden pr-6 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] [&::-webkit-scrollbar]:hidden",
    },
  },
  defaultVariants: { variant: "default" },
})

function TabsList({
  className,
  variant = "default",
  ...props
}: TabsPrimitive.List.Props & { variant?: TabsListVariant | null }) {
  const v = variant ?? "default"
  return (
    <TabsListVariantContext.Provider value={v}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={v}
        className={cn(tabsListVariants({ variant: v }), className)}
        {...props}
      />
    </TabsListVariantContext.Provider>
  )
}

const tabsTriggerVariants = cva(
  "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border border-transparent transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-active:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "justify-center rounded-md px-2.5 py-1 text-xs font-medium data-active:bg-card data-active:shadow-sm",
        line: "rounded-none border-0 border-b-2 border-transparent px-0 pt-3 pb-2.5 text-body-small font-medium hover:border-border data-active:border-primary",
        rail: "justify-start rounded-lg px-2.5 py-1.5 text-left text-body-small hover:bg-muted/70 data-active:bg-muted data-active:font-medium data-active:before:absolute data-active:before:inset-y-2 data-active:before:left-0 data-active:before:w-0.5 data-active:before:rounded-full data-active:before:bg-muted-foreground data-active:before:content-['']",
        folder: "z-10 min-w-0 rounded-t-[9px] rounded-b-none px-3.5 py-1.5 text-body-small font-medium hover:bg-muted/60 data-active:border-border data-active:border-b-card data-active:bg-card data-active:font-semibold",
      },
    },
    defaultVariants: { variant: "default" },
  }
)

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  const variant = useContext(TabsListVariantContext)
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(tabsTriggerVariants({ variant }), className)}
      {...props}
    />
  )
}

/**
 * The card below a `variant="folder"` list. `attachedStart` squares its top-left corner, for when the first tab is active and sits on that
 * corner.
 */
function TabsFolderPanel({ className, attachedStart = false, ...props }: React.ComponentProps<"div"> & { attachedStart?: boolean }) {
  return (
    <div
      data-slot="tabs-folder-panel"
      className={cn("min-w-0 rounded-lg border border-border bg-card shadow-sm", attachedStart && "rounded-tl-none", className)}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  )
}

/** Link-based tabs for levels that change the URL: L2 (`line`) and L3 (`rail`). Same look as the matching `TabsList` variants. */
type TabsNavVariant = "line" | "rail"
const TabsNavVariantContext = createContext<TabsNavVariant>("line")

const tabsNavVariants = cva("flex min-w-0", {
  variants: {
    variant: {
      line: "gap-space-6 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--border)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
      rail: "flex-col gap-0.5 border-r border-border pr-space-3 max-md:flex-row max-md:overflow-x-auto max-md:border-r-0 max-md:border-b max-md:pb-space-2 max-md:pr-0 max-md:[scrollbar-width:none]",
    },
  },
  defaultVariants: { variant: "line" },
})

const tabsNavLinkVariants = cva(
  "relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-body-small text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        line: "rounded-none border-b-2 border-transparent pt-3 pb-2.5 font-medium hover:border-border aria-[current=page]:border-primary aria-[current=page]:text-foreground",
        rail: "rounded-lg px-2.5 py-1.5 hover:bg-muted/70 aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground md:aria-[current=page]:before:absolute md:aria-[current=page]:before:inset-y-2 md:aria-[current=page]:before:left-0 md:aria-[current=page]:before:w-0.5 md:aria-[current=page]:before:rounded-full md:aria-[current=page]:before:bg-muted-foreground md:aria-[current=page]:before:content-['']",
      },
    },
    defaultVariants: { variant: "line" },
  }
)

/** A row (L2, `line`) or column (L3, `rail`) of page links styled as tabs. Give it an `aria-label`. */
function TabsNav({ className, variant = "line", ...props }: React.ComponentProps<"nav"> & { variant?: TabsNavVariant }) {
  return (
    <TabsNavVariantContext.Provider value={variant}>
      <nav data-slot="tabs-nav" data-variant={variant} className={cn(tabsNavVariants({ variant }), className)} {...props} />
    </TabsNavVariantContext.Provider>
  )
}

/** One page link inside `TabsNav`; `active` marks the current page. */
function TabsNavLink({ className, active = false, ...props }: React.ComponentProps<typeof Link> & { active?: boolean }) {
  const variant = useContext(TabsNavVariantContext)
  return (
    <Link data-slot="tabs-nav-link" aria-current={active ? "page" : undefined}
      className={cn(tabsNavLinkVariants({ variant }), className)} {...props} />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, TabsFolderPanel, TabsNav, TabsNavLink, tabsListVariants }
