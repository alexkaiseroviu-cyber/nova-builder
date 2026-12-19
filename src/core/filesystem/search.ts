import type { ProjectFile } from "../projects/models";

export interface SearchMatch {
  path: string;
  line: number;
  column: number;
  lineText: string;
  before: string;
  matchText: string;
  after: string;
}

export interface FileSearchResult {
  path: string;
  matches: SearchMatch[];
}

export interface ProjectSearchSummary {
  query: string;
  caseSensitive: boolean;
  totalMatches: number;
  filesMatched: number;
  truncated: boolean;
  results: FileSearchResult[];
}

export interface SearchOptions {
  caseSensitive?: boolean;
  maxMatches?: number;
}

const DEFAULT_MAX_MATCHES = 200;

export function searchProjectFiles(
  files: readonly ProjectFile[],
  rawQuery: string,
  options: SearchOptions = {}
): ProjectSearchSummary {
  const caseSensitive = options.caseSensitive ?? false;
  const maxMatches = options.maxMatches ?? DEFAULT_MAX_MATCHES;
  const query = rawQuery;

  if (!query.trim()) {
    return {
      query,
      caseSensitive,
      totalMatches: 0,
      filesMatched: 0,
      truncated: false,
      results: [],
    };
  }

  const needle = caseSensitive ? query : query.toLowerCase();
  const results: FileSearchResult[] = [];
  let totalMatches = 0;
  let truncated = false;

  const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path));

  for (const file of sortedFiles) {
    if (truncated) break;
    const lines = file.content.split("\n");
    const fileMatches: SearchMatch[] = [];

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
      if (truncated) break;
      const lineText = lines[lineIdx] ?? "";
      const haystack = caseSensitive ? lineText : lineText.toLowerCase();
      let searchFrom = 0;

      while (searchFrom <= haystack.length - needle.length) {
        const matchIdx = haystack.indexOf(needle, searchFrom);
        if (matchIdx === -1) break;

        if (totalMatches >= maxMatches) {
          truncated = true;
          break;
        }

        const matchEnd = matchIdx + needle.length;
        const snippetStart = Math.max(0, matchIdx - 28);
        const snippetEnd = Math.min(lineText.length, matchEnd + 44);
        const prefixEllipsis = snippetStart > 0 ? "…" : "";
        const suffixEllipsis = snippetEnd < lineText.length ? "…" : "";

        fileMatches.push({
          path: file.path,
          line: lineIdx + 1,
          column: matchIdx + 1,
          lineText,
          before: prefixEllipsis + lineText.slice(snippetStart, matchIdx),
          matchText: lineText.slice(matchIdx, matchEnd),
          after: lineText.slice(matchEnd, snippetEnd) + suffixEllipsis,
        });

        totalMatches += 1;
        searchFrom = matchEnd;
      }
    }

    if (fileMatches.length > 0) {
      results.push({ path: file.path, matches: fileMatches });
    }
  }

  return {
    query,
    caseSensitive,
    totalMatches,
    filesMatched: results.length,
    truncated,
    results,
  };
}
