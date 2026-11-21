"use client";
import type { PolicyContext } from "../fields/[fieldId]/panels/GovernancePanel";

import { useEffect, type MutableRefObject } from "react";
import { FieldQuickEditPanel } from "@/components/custom/FieldQuickEditPanel";
import { TypeSpecPreview } from "@/components/custom/TypeSpecPreview";
import { useRightPanelContent } from "@/hooks/useRightPanelContent";
import type { ExistingFieldSummary } from "@/lib/compiler/typespec-parser";
import type { PickableEntity } from "@/lib/references/entity-reference";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

type RightPanelTab = "field-edit" | "typespec-preview";

interface FieldData {
  id: string;
  name: string;
  type: string;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  isKey: boolean;
  fieldNumber: number | null;
  description: string;
  classification: string | null;
  aliases: string[];
  decorators: Record<string, unknown>;
  sortOrder: number;
}

interface RightPanelRouterProps {
  policyContext?: PolicyContext;
  knownVersions?: string[];
  /** The entity has a published (released) version: a rename offers to keep the old name as an alias, checked by default. */
  entityHasReleasedVersion?: boolean;
  selectedField: FieldData | null;
  entityId: string;
  entitySlug?: string;
  domainSlug: string | null;
  isReadOnly: boolean;
  rightPanelTab: RightPanelTab;
  onTabChange: (tab: RightPanelTab) => void;
  onUpdateField: (id: string, data: Record<string, unknown>) => Promise<void>;
  typeSpecTrigger: number;
  existingFields?: ExistingFieldSummary[];
  onTypeSpecApplied?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  fieldSaveRef?: MutableRefObject<(() => Promise<boolean>) | null>;
  fieldDiscardRef?: MutableRefObject<(() => void) | null>;
  /** The entities a reference can point at (with domain / product), for the selected-field panel's type picker. */
  referenceTargets?: PickableEntity[];
}

const TABS: { id: RightPanelTab; label: string }[] = [
  { id: "field-edit", label: "Field Edit" },
  { id: "typespec-preview", label: "Preview" },
];

export function RightPanelRouter({
  selectedField,
  entityId,
  entitySlug,
  domainSlug,
  isReadOnly,
  rightPanelTab,
  onTabChange,
  onUpdateField,
  typeSpecTrigger,
  existingFields,
  onTypeSpecApplied,
  onDirtyChange,
  onSavingChange,
  fieldSaveRef,
  fieldDiscardRef,
  referenceTargets, policyContext, knownVersions, entityHasReleasedVersion,
}: RightPanelRouterProps) {
  const { setContent: setRightPanelContent } = useRightPanelContent();

  useEffect(() => {
    const rightPanelTabBar = (
      <Tabs value={rightPanelTab} onValueChange={(value) => onTabChange(value as typeof rightPanelTab)} className="gap-0">
        <TabsList variant="line" activateOnFocus aria-label="Editor panel" className="w-full justify-start px-space-3 border-b border-border/50">
          {TABS.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id} data-testid={`right-panel-tab-${tab.id}`} className="flex-none">
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    );

    let tabContent: React.ReactNode = null;

    if (rightPanelTab === "field-edit") {
      if (selectedField) {
        tabContent = (
          <FieldQuickEditPanel
            key={selectedField.id}
            field={selectedField}
            entityId={entityId}
            entitySlug={entitySlug}
            domainSlug={domainSlug}
            isReadOnly={isReadOnly}
            onUpdateField={onUpdateField}
            onDirtyChange={onDirtyChange}
            onSavingChange={onSavingChange}
            fieldSaveRef={fieldSaveRef}
            fieldDiscardRef={fieldDiscardRef}
            actionsOutside
            referenceTargets={referenceTargets}
            policyContext={policyContext} knownVersions={knownVersions}
            entityHasReleasedVersion={entityHasReleasedVersion}
          />
        );
      } else {
        tabContent = (
          <div className="p-space-4">
            <p className="text-body-small text-muted-foreground">
              Select a field to edit its properties.
            </p>
          </div>
        );
      }
    } else if (rightPanelTab === "typespec-preview") {
      tabContent = (
        <TypeSpecPreview
          entityId={entityId}
          trigger={typeSpecTrigger}
          existingFields={existingFields}
          onApplied={onTypeSpecApplied}
        />
      );
    }

    setRightPanelContent(
      <>
        {rightPanelTabBar}
        <div className="flex-1 overflow-hidden flex flex-col">
          {tabContent}
        </div>
      </>
    );

    return () => {
      setRightPanelContent(null);
    };
  }, [
    rightPanelTab,
    selectedField,
    entityId,
    entitySlug,
    domainSlug,
    isReadOnly,
    onUpdateField,
    typeSpecTrigger,
    setRightPanelContent,
    onTabChange,
    existingFields,
    onTypeSpecApplied,
    onDirtyChange,
    onSavingChange,
    fieldSaveRef,
    fieldDiscardRef,
    referenceTargets, policyContext, knownVersions, entityHasReleasedVersion,
  ]);

  // This component renders nothing itself -- it pushes content into the layout's RightPanel via context
  return null;
}
