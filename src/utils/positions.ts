import * as vscode from 'vscode';

/**
 * Pre-compute line start offsets so we can resolve any character offset
 * to a {line, column} pair in O(log n) via binary search.
 *
 * Far cheaper than `text.substring(0, offset).split('\n')` which is O(n)
 * per call and quadratic when run for every regex match in a large file.
 */
export function computeLineOffsets(text: string): number[] {
  const offsets: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) {
      offsets.push(i + 1);
    }
  }
  return offsets;
}

/** Binary-search the line index that contains the given character offset. */
export function offsetToLine(offsets: number[], offset: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid] <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

/** Convert a {start, end} offset pair to a vscode.Range. */
export function offsetsToRange(
  offsets: number[],
  start: number,
  end: number
): vscode.Range {
  const startLine = offsetToLine(offsets, start);
  const endLine = offsetToLine(offsets, end);
  return new vscode.Range(
    new vscode.Position(startLine, start - offsets[startLine]),
    new vscode.Position(endLine, end - offsets[endLine])
  );
}

/**
 * Strip SQL line and block comments from a string while preserving
 * length and line count (replaces commented chars with spaces).
 *
 * This lets rules run regex against the cleaned text but still report
 * accurate ranges in the original document.
 */
export function maskComments(text: string): string {
  const out = text.split('');
  let i = 0;
  while (i < out.length) {
    const c = out[i];
    const next = out[i + 1];
    // line comment --
    if (c === '-' && next === '-') {
      while (i < out.length && out[i] !== '\n') {
        out[i] = ' ';
        i++;
      }
      continue;
    }
    // block comment /* ... */
    if (c === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < out.length - 1 && !(out[i] === '*' && out[i + 1] === '/')) {
        if (out[i] !== '\n') {
          out[i] = ' ';
        }
        i++;
      }
      if (i < out.length - 1) {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
      }
      continue;
    }
    // single-quoted string
    if (c === "'") {
      out[i] = ' ';
      i++;
      while (i < out.length && out[i] !== "'") {
        if (out[i] !== '\n') {
          out[i] = ' ';
        }
        i++;
      }
      if (i < out.length) {
        out[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}
