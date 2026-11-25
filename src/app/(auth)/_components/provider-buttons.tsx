"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProviderIcon } from "./provider-icon";

/**
 * One compact button for each identity provider the SERVER has enabled (`AUTH_PROVIDERS`, src/lib/auth/providers.ts: none by default, and then this
 * renders nothing at all), under an "or sign in with" divider. The password form stays the page's main action; the providers are a row of small
 * buttons (the provider's mark and its label) that wraps when there are many. The label is the provider's (`AUTH_PROVIDER_<KEY>_LABEL`, else its
 * name). A button starts the sign-in server action for ITS provider id (`signInWithProvider`, src/app/(auth)/login/provider-actions.ts), which checks
 * the id against the registry again and the destination against `safeCallbackUrl`; who may actually sign in is decided after the provider has
 * answered, so a button promises nothing about the person. The server page hands the action down as a prop (the documented way to give a client
 * component a server action), so the form itself does not import Auth.js.
 *
 * @param providers the server's list (id and button text)
 * @param signInWithProvider the server action a button starts
 * @param getCallbackUrl where to go afterwards, asked when a button is pressed (the login page reads it from the address then)
 * @param disabled true until the page is interactive (a click before hydration would do nothing)
 */
export function ProviderButtons({
  providers,
  signInWithProvider,
  getCallbackUrl,
  disabled = false,
}: {
  providers: ReadonlyArray<{ id: string; label: string }>;
  signInWithProvider: (providerId: string, callbackUrl: string) => Promise<void>;
  getCallbackUrl: () => string;
  disabled?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  // Which button was pressed: only it shows the spinner, every button is disabled while the redirect is on its way.
  const [started, setStarted] = useState<string | null>(null);
  if (providers.length === 0) return null;

  return (
    <div className="mt-space-6">
      <div className="flex items-center gap-space-3 mb-space-4" aria-hidden>
        <span className="h-px flex-1 bg-border" />
        <span className="text-caption text-muted-foreground uppercase tracking-wider">or sign in with</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      <div className="flex flex-wrap justify-center gap-space-2" data-testid="provider-buttons">
        {providers.map(({ id, label }) => (
          <Button
            key={id}
            type="button"
            variant="outline"
            className="max-w-full gap-2 px-3 text-body-small font-medium"
            title={label}
            data-testid={`provider-button-${id}`}
            disabled={disabled || pending}
            onClick={() => {
              setStarted(id);
              startTransition(() => signInWithProvider(id, getCallbackUrl()));
            }}
          >
            {pending && started === id ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ProviderIcon providerId={id} />}
            <span className="truncate max-w-[11rem]">{label}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
