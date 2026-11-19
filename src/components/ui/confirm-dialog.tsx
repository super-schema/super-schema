"use client"

import * as React from "react"

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

export type ConfirmOptions = {
  title: string
  description?: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** Styles the confirm button as destructive (removals, deletions). */
  destructive?: boolean
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void }

/**
 * An in-app replacement for `window.confirm`: `await confirm({...})` resolves `true` when the person confirms and `false` when they
 * cancel, press Escape or close the dialog. Render `confirmDialog` once in the component that calls `confirm`.
 *
 * Test ids: `confirm-dialog`, `confirm-dialog-confirm`, `confirm-dialog-cancel`.
 */
export function useConfirm(): {
  confirm: (options: ConfirmOptions) => Promise<boolean>
  confirmDialog: React.ReactElement
} {
  const [open, setOpen] = React.useState(false)
  // Keep the last options while the dialog animates closed so its text does not blank out mid-exit.
  const [shown, setShown] = React.useState<ConfirmOptions | null>(null)
  // The unresolved caller. Kept in a ref, not in state, so resolving never runs inside a state updater.
  const resolver = React.useRef<((ok: boolean) => void) | null>(null)

  const confirm = React.useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false)
        resolver.current = resolve
        setShown(options)
        setOpen(true)
      }),
    []
  )

  const settle = React.useCallback((ok: boolean) => {
    const resolve = resolver.current
    resolver.current = null
    setOpen(false)
    resolve?.(ok)
  }, [])

  const confirmDialog = (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) settle(false) }}>
      <AlertDialogContent data-testid="confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
          {shown?.description ? <AlertDialogDescription>{shown.description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" data-testid="confirm-dialog-cancel" />}>
            {shown?.cancelLabel ?? "Cancel"}
          </AlertDialogClose>
          <Button
            variant={shown?.destructive ? "destructive" : "default"}
            data-testid="confirm-dialog-confirm"
            onClick={() => settle(true)}
          >
            {shown?.confirmLabel ?? "Confirm"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { confirm, confirmDialog }
}
