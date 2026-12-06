import { AiSettingsForm } from "@/components/custom/admin/AiSettingsForm";
import { EmbedderStatusPanel } from "@/components/custom/admin/EmbedderStatusPanel";

/**
 * Admin Panel — AI tab.
 * The AI provider behind natural-language entity creation and field suggestions. What is saved here wins over the server environment.
 * Pick a provider first; the form then shows only what that provider needs (on-device: this browser's model download and the benchmark).
 */
export default function AdminAiPage() {
  return (
    <div className="space-y-space-4">
      <div>
        <h2 className="text-heading-3 text-foreground">AI</h2>
        <p className="text-body-small text-muted-foreground">
          Choose where AI runs: on-device in each person&apos;s browser, or on a server you configure. Values saved here take precedence over the server environment.
        </p>
      </div>
      <AiSettingsForm />
      <EmbedderStatusPanel />
    </div>
  );
}
