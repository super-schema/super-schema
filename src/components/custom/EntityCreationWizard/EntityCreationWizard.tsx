"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { TemplateSelector, type CreationMethod } from "./TemplateSelector";
import { StandardsBrowser, type BrowsableTemplate } from "./StandardsBrowser";
import { NaturalLanguageInput } from "./NaturalLanguageInput";
import { SchemaWorkbench } from "@/components/custom/SchemaWorkbench";
import { FieldPreview, type PreviewField } from "./FieldPreview";
import type { FieldProposer, ModeAvailability } from "./on-device-generate";
import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import type { ProposalMode } from "@/lib/ai/pipeline/propose-fields";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { createEntityWithFieldsAction, type CreateFieldInput } from "@/app/(dashboard)/schemas/[domainSlug]/actions";
import { createTenantEntityAction } from "@/app/(dashboard)/schemas/enterprise/actions";
import type { StandardTemplate } from "@/lib/schema-standards";
import type { LibraryField } from "@/lib/enterprise-import/types";
import { importTypeSpecDocumentAction } from "@/app/(dashboard)/schemas/[domainSlug]/typespec-import-actions";
import { importOpenApiDocumentAction } from "@/app/(dashboard)/schemas/[domainSlug]/openapi-import-actions";
import { buildImportAssetsPayload, decimalFacts } from "@/lib/importers/import-payload";
import { sanitizeImportedText } from "@/lib/importers/text-safety";
import { buildDecoratorsFromParsedField } from "@/lib/importers/decorator-builder";
import { IMPORTED_ENTITY_FALLBACK_NAME } from "@/lib/importers/types";
import { NEEDS_DOMAIN_MESSAGE, multiAssetNeedsProductMessage } from "@/lib/schema-workbench/check-schema-text";
import type { ImportFormat, ParsedEntity } from "@/lib/importers/types";
import type { TypeSpecImportResult } from "@/lib/importers/typespec.importer";
import {
  TypeSpecImportReviewScreen,
  type TypeSpecImportSelection,
} from "@/components/custom/ImportDialog/TypeSpecImportReviewScreen";
import { ReadableFieldNamesNotice } from "@/components/custom/ImportDialog/ReadableFieldNamesNotice";
import { convertReadableFieldNamesIn, countReadableFieldNames } from "@/lib/importers/readable-field-names";
import { toast } from "sonner";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";
import { isReservedRenameNote } from "@/lib/reserved-field-names";
import { assetHref } from "@/lib/navigation/asset-href";
import { levelLabel } from "@/lib/levels";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";

// ── State Machine ────────────────────────────────────────────────────

type WizardStep = "select-method" | "configure" | "preview-fields" | "typespec-review";

interface WizardState {
  step: WizardStep;
  method: CreationMethod | null;
  entityName: string;
  entityDescription: string;
  fields: PreviewField[];
  /** Warnings of the schema import that produced the preview (none for other creation methods). */
  importWarnings?: string[];
  /** Entity-level import facts shown next to the preview. */
  importedEntity?: ParsedEntity;
  /** A whole-entity AI proposal: the mode that made `fields`, which modes can run, and the list as generated (to tell edits apart). */
  proposal?: { mode: ProposalMode; modes: ModeAvailability; generated: PreviewField[] };
}

const INITIAL_STATE: WizardState = {
  step: "select-method",
  method: null,
  entityName: "",
  entityDescription: "",
  fields: [],
};

// ── Props ────────────────────────────────────────────────────────────

/**
 * Where the wizard creates the entity. A PRODUCT target is a superset of the
 * `ScopeTarget` shape (it also carries the domain/product names and slugs the
 * wizard shows and links to); a TENANT target creates an Enterprise entity.
 */
export type EntityWizardTarget =
  | { level: "TENANT"; tenantId: string }
  | {
      level: "PRODUCT";
      productId: string;
      domainId: string;
      domainName: string;
      domainSlug: string;
      productSlug: string;
    };

/** Methods that need a domain: AI generation reads the domain's entities for context. */
const TENANT_HIDDEN_METHODS: readonly CreationMethod[] = ["natural-language"];

interface EntityCreationWizardProps {
  target: EntityWizardTarget;
  /** Where AI runs (Admin > AI): a configured server, or `builtin`, Chrome's on-device model in this browser (the default). */
  aiEngine?: "server" | "builtin";
  /** The person may set the AI provider (Admin > AI): the "AI not available" notice then says where. */
  canManageAi?: boolean;
  /** Existing entities in the domain, offered as $ref targets in the visual builder. */
  referenceTargets?: { id?: string; name: string }[];
}

let tempIdCounter = 0;
function makeTempId() {
  return `wiz-${++tempIdCounter}`;
}

/** An on-device draft as preview rows; `origin` rides along for the review only. */
function previewFieldsFromDraft(draft: EntityDraft): PreviewField[] {
  return draft.fields.map((f) => ({
    tempId: makeTempId(),
    name: f.name,
    type: f.type,
    classification: f.classification ?? null,
    description: f.description ?? "",
    ...(f.dictionaryEntryName ? { dictionaryEntryName: f.dictionaryEntryName } : {}),
    ...(f.origin ? { origin: f.origin } : {}),
  }));
}

/**
 * A field of a standard template as a preview row. A tenant library field also carries its flags, its limits and the enterprise attribute
 * it comes from (`dictionaryEntryName`, linked on create); a built-in one has only name, type, classification and description.
 */
function previewFieldFromTemplateField(f: StandardTemplate["fields"][number] | LibraryField): PreviewField {
  const base: PreviewField = {
    tempId: makeTempId(),
    name: f.name,
    type: f.type,
    classification: ("classification" in f ? f.classification : undefined) ?? null,
    description: f.description ?? "",
    confidence: 0.95,
  };
  if (!("isKey" in f)) return base;
  return {
    ...base,
    nullable: f.nullable,
    isKey: f.isKey,
    precision: f.precision ?? null,
    scale: f.scale ?? null,
    maxLength: f.maxLength ?? null,
    dictionaryEntryName: f.dictionaryEntryName,
    ...(f.displayName ? { displayName: f.displayName } : {}),
  };
}

/** The decorators with `typespec.validation.maxLength` set (merged into any validation the imported decorators already carry). */
function withMaxLength(decorators: Record<string, unknown>, maxLength: number): Record<string, unknown> {
  const typespec = (decorators.typespec ?? {}) as Record<string, unknown>;
  const validation = (typespec.validation ?? {}) as Record<string, unknown>;
  return { ...decorators, typespec: { ...typespec, validation: { ...validation, maxLength } } };
}

export function EntityCreationWizard({
  target,
  aiEngine = "builtin",
  canManageAi = false,
  referenceTargets = [],
}: EntityCreationWizardProps) {
  const router = useRouter();
  const product = target.level === "PRODUCT" ? target : null;
  const scopeName = product ? product.domainName : levelLabel("TENANT");
  // What an import is for, so the server judges it there (`import.run`): the domain of the product, or the tenant itself (null).
  const importDomainId = product ? product.domainId : null;
  const invalidateDomainsTree = useInvalidateDomainsTree();
  const [state, setState] = useState<WizardState>(INITIAL_STATE);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [typeSpecResult, setTypeSpecResult] = useState<TypeSpecImportResult | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  // The whole-entity proposer keeps the on-device engine alive while its review is open. Every dispose bumps the generation, so a proposal
  // that finishes after the person left the review is dropped.
  const proposerRef = useRef<FieldProposer | null>(null);
  const generationRef = useRef(0);

  function disposeProposer() {
    proposerRef.current?.dispose();
    proposerRef.current = null;
    generationRef.current += 1;
    setProposalBusy(false);
  }

  useEffect(
    () => () => {
      proposerRef.current?.dispose();
      proposerRef.current = null;
      generationRef.current += 1;
    },
    []
  );
  const [reviewRevision, setReviewRevision] = useState(0);

  // ── Step transitions ──────────────────────────────────────────────

  function goToSelectMethod() {
    disposeProposer();
    setState(INITIAL_STATE);
    setError(null);
    setDetectedFormat(null);
  }

  function goToConfigure(method: CreationMethod) {
    if (method === "blank") {
      // Skip configure, go straight to preview
      setState({
        step: "preview-fields",
        method: "blank",
        entityName: "",
        entityDescription: "",
        fields: [],
      });
      return;
    }
    setState((s) => ({ ...s, step: "configure", method }));
    setError(null);
  }

  function goToPreview(
    entityName: string,
    description: string,
    fields: PreviewField[],
    imported?: { warnings: string[]; entity: ParsedEntity },
    proposal?: WizardState["proposal"]
  ) {
    setState({
      step: "preview-fields",
      method: state.method,
      entityName,
      entityDescription: description,
      fields,
      ...(imported ? { importWarnings: imported.warnings, importedEntity: imported.entity } : {}),
      ...(proposal ? { proposal } : {}),
    });
    setError(null);
  }

  /** Regenerates the field list in the other whole-entity mode; edits to the list are replaced only after the person confirms. */
  async function switchProposalMode(mode: ProposalMode) {
    const proposer = proposerRef.current;
    const proposal = state.proposal;
    if (!proposer || !proposal || proposal.mode === mode) return;
    if (state.fields !== proposal.generated) {
      const ok = await confirm({ title: "Replace the field list?", description: "Your edits to the fields will be lost.", confirmLabel: "Replace" });
      if (!ok) return;
    }
    const generation = generationRef.current;
    const startFields = state.fields;
    setProposalBusy(true);
    setError(null);
    try {
      const draft = await proposer.propose(mode);
      if (generation !== generationRef.current) return;
      const fields = previewFieldsFromDraft(draft);
      // Edits made while the proposal ran win: the new list is dropped rather than replacing them unasked.
      setState((s) => (s.proposal && s.fields === startFields ? { ...s, fields, proposal: { ...s.proposal, mode, generated: fields } } : s));
    } catch (e) {
      if (generation === generationRef.current) setError(e instanceof Error ? e.message : "Failed to propose fields");
    } finally {
      if (generation === generationRef.current) setProposalBusy(false);
    }
  }

  // ── Standards handler ─────────────────────────────────────────────

  // Not memoized: goToPreview reads `state.method` from the render it belongs to. A memoized handler keeps the first render's
  // (null) method, and Back from the review then lands on a step that renders nothing.
  function handleStandardSelect(template: BrowsableTemplate) {
    const fields: PreviewField[] = template.fields.map(previewFieldFromTemplateField);

    goToPreview(template.entityName, template.description, fields);
  }

  // ── NL handler ────────────────────────────────────────────────────

  async function handleNaturalLanguageSubmit(description: string) {
    if (!product) return;
    setIsLoading(true);
    setError(null);

    try {
      if (aiEngine === "builtin") {
        // Loaded on demand: the on-device pipeline and the embedder stay out of the wizard's initial chunk.
        disposeProposer();
        const started = generationRef.current;
        const { generateEntityOnDevice } = await import("./on-device-generate");
        const outcome = await generateEntityOnDevice(description, product.domainId);
        if (started !== generationRef.current) {
          // The person left (Back, another submit, unmount) while it ran: drop the result and free its engine.
          if (outcome.kind === "choose") outcome.proposer.dispose();
          return;
        }
        if (outcome.kind === "error") {
          setError(outcome.message);
          return;
        }
        if (outcome.kind === "draft") {
          const { draft } = outcome;
          goToPreview(draft.name ?? "", draft.description ?? description, previewFieldsFromDraft(draft));
          return;
        }
        if (outcome.kind === "choose") {
          const { proposer } = outcome;
          proposerRef.current = proposer;
          const generation = generationRef.current;
          let draft: EntityDraft;
          try {
            draft = await proposer.propose(proposer.defaultMode);
          } catch (e) {
            // No review to keep the engine for.
            if (generation === generationRef.current) disposeProposer();
            throw e;
          }
          if (generation !== generationRef.current) return;
          const fields = previewFieldsFromDraft(draft);
          goToPreview(draft.name ?? outcome.entityName ?? "", draft.description ?? outcome.description, fields, undefined, {
            mode: proposer.defaultMode,
            modes: proposer.modes,
            generated: fields,
          });
          return;
        }
        // The server engine was configured since the page loaded: the server generates.
      }

      const res = await fetch("/api/ai/generate-entity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description,
          domainId: product.domainId,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? `Request failed with status ${res.status}`);
        setIsLoading(false);
        return;
      }

      const data = await res.json();

      if (data.error) {
        setError(data.error);
        setIsLoading(false);
        return;
      }

      const suggestion = data.suggestion ?? data;
      const fields: PreviewField[] = (suggestion.fields ?? []).map(
        (f: { name: string; type: string; classification?: string; description?: string; confidence?: number; dictionaryEntryName?: string }) => ({
          tempId: makeTempId(),
          name: f.name,
          type: f.type,
          classification: f.classification ?? null,
          description: f.description ?? "",
          confidence: f.confidence,
          ...(f.dictionaryEntryName ? { dictionaryEntryName: f.dictionaryEntryName } : {}),
        })
      );

      goToPreview(suggestion.entityName ?? "", suggestion.description ?? description, fields);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to generate entity");
    } finally {
      setIsLoading(false);
    }
  }

  // ── Import handler ────────────────────────────────────────────────

  /** `format` is known when the content comes from the visual builder; otherwise it is detected. */
  function handleImportSubmit(content: string, filename?: string, format?: ImportFormat) {
    setIsLoading(true);
    setError(null);

    void (async () => {
      try {
        // Loaded on demand: the importers (protobufjs, yaml) stay out of the
        // wizard's initial client chunk until someone actually imports.
        const [{ detectFormatDetailed }, { importSchemaAssets }] = await Promise.all([
          import("@/lib/importers/format-detector"),
          import("@/services/import.service"),
        ]);
        const detected: { format: ImportFormat | null; reason?: string } = format ? { format } : detectFormatDetailed(content, filename);
        const resolvedFormat = detected.format;
        setDetectedFormat(resolvedFormat);

        if (!resolvedFormat) {
          // A YAML document refused for its size or its aliases is not "unrecognised": its own message says what was wrong.
          setError(detected.reason ?? "Could not detect schema format. Ensure the content matches Avro, BigQuery DDL, Protobuf, JSON Schema, or TypeSpec.");
          return;
        }

        // TypeSpec / OpenAPI: compiled with the real @typespec/compiler (server actions).
        if (resolvedFormat === "typespec" || resolvedFormat === "openapi") {
          if (!product) {
            setError(NEEDS_DOMAIN_MESSAGE);
            return;
          }
          const tsResult =
            resolvedFormat === "openapi"
              ? await importOpenApiDocumentAction(content, importDomainId)
              : await importTypeSpecDocumentAction(content, importDomainId);
          if (!tsResult.success) {
            setError(tsResult.error.message);
            return;
          }
          setTypeSpecResult(tsResult.data);
          setState((prev) => ({ ...prev, step: "typespec-review" }));
          return;
        }

        // Other formats: every asset of the document (Protobuf / Avro / JSON Schema
        // can define several); more than one goes to the multi-asset review.
        const result = importSchemaAssets(content, resolvedFormat, filename);
        if (!result.success) {
          setError(result.error.message);
          return;
        }

        if (result.data.kind === "multi") {
          const assets = result.data.result;
          if (!product) {
            setError(multiAssetNeedsProductMessage(assets));
            return;
          }
          setTypeSpecResult(assets);
          setState((prev) => ({ ...prev, step: "typespec-review" }));
          return;
        }

        const { parsedEntity, warnings } = result.data.result;
        const fields: PreviewField[] = parsedEntity.fields.map((f) => ({
          tempId: makeTempId(),
          name: f.name,
          type: f.type,
          nullable: f.nullable,
          isKey: f.isKey === true,
          classification: f.classification ?? null,
          parsed: f,
          description: f.description ?? "",
          confidence: f.confidence === "high" ? 0.95 : f.confidence === "medium" ? 0.7 : 0.4,
          referencedEntityName: f.referencedEntityName,
          arrayElementType: f.arrayElementType,
          importedDecorators: buildDecoratorsFromParsedField(f),
          fieldNumber: f.fieldNumber,
        }));

        goToPreview(parsedEntity.name, parsedEntity.description ?? "", fields, {
          warnings: warnings ?? [],
          entity: parsedEntity,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to parse schema");
      } finally {
        setIsLoading(false);
      }
    })();
  }

  /** A URL import from the workbench: always the multi-asset review (it shows warnings and dangling markers). */
  function handleUrlImportResult(result: TypeSpecImportResult) {
    if (!product) {
      setError("Importing from a URL creates assets in a product. Start from a domain or product page.");
      return;
    }
    setError(null);
    setTypeSpecResult(result);
    setState((prev) => ({ ...prev, step: "typespec-review" }));
  }

  // Multi-asset confirm handler (TypeSpec, Protobuf, Avro, JSON Schema)
  async function handleTypeSpecConfirm(selection: TypeSpecImportSelection) {
    if (!typeSpecResult || !product) return;
    setIsCreating(true);
    setError(null);

    const assets = buildImportAssetsPayload(typeSpecResult, selection);

    try {
      const { createDomainAssetsFromImportAction } = await import(
        "@/app/(dashboard)/schemas/[domainSlug]/actions"
      );

      const result = await createDomainAssetsFromImportAction({
        domainId: product.domainId,
        productId: product.productId,
        ...assets,
      });

      const parts: string[] = [];
      if (result.modelsCreated > 0) parts.push(`${result.modelsCreated} model(s)`);
      if (result.entitiesCreated > 0) parts.push(`${result.entitiesCreated} entity(ies)`);
      if (result.enumsCreated > 0) parts.push(`${result.enumsCreated} enum(s)`);
      if (result.scalarsCreated > 0) parts.push(`${result.scalarsCreated} scalar(s)`);
      if (result.unionsCreated > 0) parts.push(`${result.unionsCreated} union(s)`);

      const createdCount =
        result.modelsCreated +
        result.entitiesCreated +
        result.enumsCreated +
        result.scalarsCreated +
        result.unionsCreated +
        result.servicesCreated +
        result.decoratorsCreated;
      const blockingErrors = result.errors.filter(
        (err) => !err.includes("already exists") && !isReservedRenameNote(err)
      );

      if (createdCount === 0 && blockingErrors.length > 0) {
        toast.error(blockingErrors[0]);
        return;
      }

      if (parts.length > 0) {
        toast.success(`Created ${parts.join(", ")}`);
      }

      if (result.errors.length > 0) {
        for (const err of result.errors) {
          toast.warning(err);
        }
      }

      invalidateDomainsTree();
      router.push(
        assetHref({ kind: "product", domainSlug: product.domainSlug, productSlug: product.productSlug })
      );
      router.refresh();
    } catch {
      toast.error("Failed to import schema assets");
    } finally {
      setIsCreating(false);
    }
  }

  // ── Create entity ─────────────────────────────────────────────────

  async function handleCreateEntity() {
    if (!state.entityName.trim()) {
      setError("Entity name is required");
      return;
    }

    const fields: CreateFieldInput[] = state.fields.map((f) => {
      // Preserve complex-type metadata (reference target, array element type,
      // imported map/enum/governance decorators) so references/arrays resolve in
      // the IR. The description column stays the source of truth (it is editable
      // here), so imported `semantics` are not carried over.
      const decorators: Record<string, unknown> = { ...f.importedDecorators };
      delete decorators.semantics;
      if (f.referencedEntityName) decorators.referencedEntityName = f.referencedEntityName;
      if (f.arrayElementType) decorators.arrayElementType = f.arrayElementType;
      // A string template field's length rides in the decorators, as the validation every other string field uses.
      const finalDecorators = f.maxLength != null && f.type === "string" ? withMaxLength(decorators, f.maxLength) : decorators;

      return {
        name: f.name,
        type: f.type,
        nullable: f.nullable ?? true,
        isKey: f.isKey ?? false,
        description: sanitizeImportedText(f.description),
        classification: f.classification,
        // A decimal the importer read with its precision and scale keeps them, until the reviewer changes the type of the row. A tenant
        // library decimal carries its own precision and scale the same way.
        ...(f.parsed
          ? decimalFacts(f.parsed, f.type)
          : { precision: f.type === "decimal" ? (f.precision ?? null) : null, scale: f.type === "decimal" ? (f.scale ?? null) : null }),
        ...(Object.keys(finalDecorators).length > 0 ? { decorators: finalDecorators } : {}),
        ...(f.fieldNumber != null ? { fieldNumber: f.fieldNumber } : {}),
        ...(f.dictionaryEntryName ? { dictionaryEntryName: f.dictionaryEntryName } : {}),
        // The readable name stays with the field when the reviewer edits the field name: it names the attribute, not the identifier.
        ...(f.displayName ? { displayName: f.displayName } : {}),
      };
    });

    const entityInput = {
      name: state.entityName.trim(),
      description: sanitizeImportedText(state.entityDescription),
      fields,
      // A base the schema names (`allOf` of another file): linked to the product's entity of that name when there is one.
      ...(state.importedEntity?.extends ? { extends: state.importedEntity.extends } : {}),
      // The model's own vendor keys (`x-*` of the schema root) belong to the entity, not to a field.
      ...(state.importedEntity?.extensions && Object.keys(state.importedEntity.extensions).length > 0
        ? { extensions: state.importedEntity.extensions }
        : {}),
    };

    setIsCreating(true);
    setError(null);

    try {
      // Enterprise entities go straight to their own page; product entities return
      // to the product they were created in.
      if (!product) {
        const result = await createTenantEntityAction(entityInput);
        if ("error" in result) {
          setError(result.error);
          return;
        }
        disposeProposer();
        invalidateDomainsTree();
        router.push(
          assetHref({ kind: "entity", slug: result.entity.slug, domainSlug: null, productSlug: null })
        );
        router.refresh();
        return;
      }

      const result = await createEntityWithFieldsAction(product.domainId, entityInput, product.productId);

      if (result?.error) {
        setError(result.error);
      } else {
        disposeProposer();
        invalidateDomainsTree();
        // An imported entity opens on its own page (the user reviews what was kept and what is pending there, and generates from
        // it); a blank or generated one returns to the product page. The entity route takes the id as well as the slug.
        router.push(
          state.importedEntity && result?.entityId
            ? assetHref({ kind: "entity", slug: result.entityId, domainSlug: product.domainSlug, productSlug: product.productSlug })
            : assetHref({ kind: "product", domainSlug: product.domainSlug, productSlug: product.productSlug })
        );
        router.refresh();
      }
    } catch (e: unknown) {
      // A rejected action (network, serialization, an unwrapped server throw) must not leave the wizard stuck on "Creating...".
      console.error("[entity-creation-wizard] create entity failed", e);
      setError(GENERIC_ACTION_ERROR);
    } finally {
      setIsCreating(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────

  return (
    <div className="animate-auth-fade-up">
      {confirmDialog}
      {/* Progress indicator */}
      <div className="flex items-center gap-space-2 mb-space-6">
        {["Choose Method", "Configure", "Review & Create"].map((label, i) => {
          const stepIndex =
            state.step === "select-method" ? 0 :
            state.step === "configure" ? 1 : 2;
          const isActive = i === stepIndex;
          const isCompleted = i < stepIndex;

          return (
            <div key={label} className="flex items-center gap-space-2">
              {i > 0 && (
                <div className={`w-8 h-px ${isCompleted ? "bg-primary" : "bg-border"}`} />
              )}
              <div className="flex items-center gap-space-2">
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-caption font-medium ${
                    isActive
                      ? "bg-primary text-primary-foreground"
                      : isCompleted
                      ? "bg-primary/20 text-primary"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {i + 1}
                </div>
                <span
                  className={`text-body-small ${
                    isActive ? "text-foreground font-medium" : "text-muted-foreground"
                  }`}
                >
                  {label}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Step content */}
      <div className="surface-glass rounded-xl border border-border/50 p-space-6">
        {state.step === "select-method" && (
          <div>
            <h2 className="text-heading-1 text-foreground mb-space-2">
              Create New Entity
            </h2>
            <p className="text-body text-muted-foreground mb-space-6">
              Choose how you want to create your entity in <strong>{scopeName}</strong>.
            </p>
            <TemplateSelector
              onSelect={goToConfigure}
              hiddenMethods={product ? [] : TENANT_HIDDEN_METHODS}
            />
          </div>
        )}

        {state.step === "configure" && state.method === "standards" && (
          <StandardsBrowser
            onSelect={handleStandardSelect}
            onBack={goToSelectMethod}
          />
        )}

        {state.step === "configure" && state.method === "natural-language" && (
          <NaturalLanguageInput
            onSubmit={handleNaturalLanguageSubmit}
            onBack={goToSelectMethod}
            isLoading={isLoading}
            aiEngine={aiEngine}
            canManageAi={canManageAi}
            error={error}
          />
        )}

        {state.step === "configure" && state.method === "schema" && (
          <SchemaWorkbench
            onCommit={(content, format, filename) => handleImportSubmit(content, filename, format)}
            onBack={goToSelectMethod}
            onImportResult={handleUrlImportResult}
            importDomainId={importDomainId}
            allowMultiAsset={!!product}
            referenceTargets={referenceTargets}
            error={error}
            isLoading={isLoading}
            detectedFormat={detectedFormat}
          />
        )}

        {state.step === "preview-fields" && (
          <FieldPreview
            entityName={state.entityName}
            entityDescription={state.entityDescription}
            fields={state.fields}
            onFieldsChange={(fields) => setState((s) => ({ ...s, fields }))}
            onEntityNameChange={(entityName) => setState((s) => ({ ...s, entityName }))}
            onEntityDescriptionChange={(entityDescription) => setState((s) => ({ ...s, entityDescription }))}
            onBack={() => {
              disposeProposer();
              if (state.method === "blank") {
                goToSelectMethod();
              } else {
                setState((s) => ({ ...s, step: "configure" }));
              }
            }}
            onConfirm={handleCreateEntity}
            isCreating={isCreating}
            error={error}
            warnings={state.importWarnings}
            importedEntity={state.importedEntity}
            fallbackName={state.importedEntity ? IMPORTED_ENTITY_FALLBACK_NAME : undefined}
            modeSwitch={
              state.proposal
                ? { mode: state.proposal.mode, modes: state.proposal.modes, busy: proposalBusy, onChange: (mode) => void switchProposalMode(mode) }
                : undefined
            }
          />
        )}

        {state.step === "typespec-review" && typeSpecResult && product && (
          <div className="mb-space-4">
            <ReadableFieldNamesNotice
              count={countReadableFieldNames(typeSpecResult.models)}
              onConvert={(style) => {
                // The review seeds its rows from the result once: converting remounts it with the converted result.
                setTypeSpecResult(convertReadableFieldNamesIn(typeSpecResult, style));
                setReviewRevision((n) => n + 1);
              }}
            />
          </div>
        )}
        {state.step === "typespec-review" && typeSpecResult && product && (
          <TypeSpecImportReviewScreen
            key={`typespec-review-${reviewRevision}`}
            importResult={typeSpecResult}
            domains={[{ id: product.domainId, name: product.domainName }]}
            suggestedDomainName={typeSpecResult.namespace}
            onConfirm={handleTypeSpecConfirm}
            onCancel={goToSelectMethod}
          />
        )}
      </div>
    </div>
  );
}
