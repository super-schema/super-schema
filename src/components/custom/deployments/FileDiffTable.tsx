"use client";

import { useEffect, useState, type ReactNode } from "react";
import { highlightFile, type CodeToken } from "@/features/events/builder/template/controls/JsonEditor";
import type { FileDiffLine } from "@/lib/deployments/file-diff";
import { highlightLine } from "@/lib/syntax-highlight";
import { cn } from "@/lib/utils";

/** Rows past this are not shown (the Content tab has the whole file). */
export const MAX_DIFF_ROWS = 2000;

interface Highlighted {
  path: string;
  before: string;
  after: string;
  beforeLines: CodeToken[][] | null;
  afterLines: CodeToken[][] | null;
}

/**
 * The old and the new file, each highlighted whole by the grammar of its name (so a construct spanning lines is coloured right), once
 * the grammar has loaded; null until then, or for files the inputs no longer match.
 */
function useHighlightedFiles(path: string, before: string, after: string): Highlighted | null {
  const [result, setResult] = useState<Highlighted | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([highlightFile(path, before), highlightFile(path, after)]).then(([beforeLines, afterLines]) => {
      if (!cancelled) setResult({ path, before, after, beforeLines, afterLines });
    });
    return () => {
      cancelled = true;
    };
  }, [path, before, after]);
  return result !== null && result.path === path && result.before === before && result.after === after ? result : null;
}

function renderTokens(tokens: readonly CodeToken[]): ReactNode {
  return tokens.map((token, index) => (token.className ? <span key={index} className={token.className}>{token.text}</span> : token.text));
}

/**
 * A line diff of one file, colour-coded like the Content tab: the grammar of the file's name (Java, Python, XML, TOML...) through the
 * lazily loaded CodeMirror code, TypeSpec through the app's code highlighter, plain text for files nothing fits and until the grammar
 * has loaded. A removed row takes its colours from the old file, every other row from the new one.
 */
export function FileDiffTable({ path, before, after, diff }: { path: string; before: string; after: string; diff: readonly FileDiffLine[] }) {
  const highlighted = useHighlightedFiles(path, before, after);
  const typeSpec = /\.tsp$/i.test(path);

  const content = (line: FileDiffLine): ReactNode => {
    const source = line.kind === "removed" ? highlighted?.beforeLines : highlighted?.afterLines;
    const number = line.kind === "removed" ? line.oldLine : line.newLine;
    const tokens = source && number !== undefined ? source[number - 1] : undefined;
    // Only when the tokens spell the row exactly: a mismatch would show text that is not in the file.
    if (tokens && tokens.map((t) => t.text).join("") === line.text) return renderTokens(tokens);
    if (typeSpec) return highlightLine(line.text, "code");
    return line.text;
  };

  return (
    <div
      className="max-h-[32rem] min-w-0 overflow-auto rounded-md border border-border" data-testid="git-file-diff"
      data-highlighted={highlighted !== null && (highlighted.beforeLines !== null || highlighted.afterLines !== null) ? "true" : "false"}
    >
      <table className="w-full border-collapse font-mono text-xs">
        <tbody>
          {diff.slice(0, MAX_DIFF_ROWS).map((line, index) => (
            <tr key={index} className={cn(line.kind === "added" && "bg-success/10", line.kind === "removed" && "bg-destructive/10")}>
              <td className="w-10 px-2 text-right text-muted-foreground select-none">{line.oldLine}</td>
              <td className="w-10 px-2 text-right text-muted-foreground select-none">{line.newLine}</td>
              <td className="w-4 text-center select-none">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</td>
              <td><pre className="whitespace-pre px-2">{line.text ? content(line) : " "}</pre></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
