import type { Page } from "playwright";
import { patchKeepNames } from "../worker/runner/page-eval";
import type { PruneResult, TableColumn, TableInfo } from "./types";

/**
 * Runs in the page. Produces a compact, numbered list of interactive elements
 * plus table metadata. Never returns raw HTML or credential values.
 */
export function prunePageInBrowser(): PruneResult {
  const SECRET_HINT = /pass(word)?|secret|token|cvv|cvc|card|ssn|otp|pin|api.?key/i;

  function escapeCss(value: string): string {
    if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
  }

  function pathFor(element: Element): string {
    if (element.id) return `#${escapeCss(element.id)}`;
    for (const attribute of ["data-testid", "data-test", "data-qa", "data-cy"]) {
      const value = element.getAttribute(attribute);
      if (value) return `[${attribute}="${String(value).replace(/"/g, '\\"')}"]`;
    }
    const parts: string[] = [];
    let node: Element | null = element;
    let depth = 0;
    while (node && depth < 6) {
      let part = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      if (parent) {
        const current: Element = node;
        const same = Array.from(parent.children).filter((child: Element) => child.tagName === current.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(current) + 1})`;
      }
      parts.unshift(part);
      node = parent;
      depth += 1;
    }
    return parts.join(" > ");
  }

  function visible(element: Element): boolean {
    try {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return (
        rect.width > 1 &&
        rect.height > 1 &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity || "1") > 0
      );
    } catch {
      return false;
    }
  }

  function textOf(element: Element): string {
    return ((element as HTMLElement).innerText || element.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function labelOf(element: Element): string {
    const input = element as HTMLInputElement;
    try {
      for (const label of Array.from(input.labels ?? [])) {
        const text = textOf(label);
        if (text) return text;
      }
    } catch {
      // `labels` is not supported on every element.
    }
    const aria = element.getAttribute("aria-label");
    if (aria) return aria.trim();
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const target = document.getElementById(id);
        if (target) {
          const text = textOf(target);
          if (text) return text;
        }
      }
    }
    const wrapping = element.closest("label");
    return wrapping ? textOf(wrapping) : "";
  }

  function roleOf(element: Element): string {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit.split(" ")[0] ?? "";
    const tag = element.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "th") return "columnheader";
    if (tag === "input") {
      const type = ((element as HTMLInputElement).type || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "search") return "searchbox";
      if (type === "submit" || type === "button") return "button";
      return "textbox";
    }
    return "";
  }

  function nameOf(element: Element, secret: boolean): string {
    if (secret) return "[secret field]";
    const aria = element.getAttribute("aria-label");
    if (aria) return aria.trim().slice(0, 120);
    const label = labelOf(element);
    if (label) return label.slice(0, 120);
    const placeholder = element.getAttribute("placeholder");
    if (placeholder) return placeholder.trim().slice(0, 120);
    const tag = element.tagName.toLowerCase();
    if (tag === "select") {
      const select = element as HTMLSelectElement;
      const option = select.options[select.selectedIndex];
      if (option?.textContent) return option.textContent.trim().slice(0, 120);
    }
    const text = textOf(element);
    if (text) return text.slice(0, 120);
    return element.getAttribute("name") || element.id || tag;
  }

  function isSecret(element: Element): boolean {
    const tag = element.tagName.toLowerCase();
    if (tag !== "input") {
      return SECRET_HINT.test(`${element.getAttribute("name") ?? ""} ${element.getAttribute("autocomplete") ?? ""}`);
    }
    const type = ((element as HTMLInputElement).type || "").toLowerCase();
    if (type === "password") return true;
    return SECRET_HINT.test(
      `${element.getAttribute("name") ?? ""} ${element.id} ${element.getAttribute("autocomplete") ?? ""} ${labelOf(element)}`,
    );
  }

  const SELECTOR = [
    "button",
    "a[href]",
    "input",
    "select",
    "textarea",
    "[role='button']",
    "[role='link']",
    "[role='tab']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='option']",
    "[role='menuitemradio']",
    "[role='combobox']",
    "[contenteditable='true']",
    "[class*='ant-radio' i]",
    "[class*='till' i]",
    "th",
    "[class*='pagin' i] a",
    "[class*='pagin' i] button",
    "[class*='pagin' i] [role='button']",
    "[class*='pagin' i] [role='link']",
    "[class*='pagin' i] span",
    "[class*='pagin' i] li",
    "[aria-label*='next' i]",
    "[aria-label*='page' i]",
  ].join(",");

  // Rows/lists inside open dialogs are usually plain clickable elements with no
  // role (e.g. "Select Till" rows). Expose them so the AI can click them.
  const ROW_SELECTOR =
    "div, span, li, a, button, [role], [tabindex], [class*='item' i], [class*='option' i], [class*='till' i], [class*='card' i], [class*='row' i]";

  function isClickableRow(element: Element): boolean {
    const tag = element.tagName.toLowerCase();
    return (
      tag === "li" ||
      element.hasAttribute("tabindex") ||
      Boolean(element.getAttribute("role")) ||
      window.getComputedStyle(element).cursor === "pointer"
    );
  }

  const dialogRoots = Array.from(
    document.querySelectorAll(
      "[role='dialog'], [aria-modal='true'], dialog[open], [class*='modal' i], [class*='overlay' i], [class*='popup' i]",
    ),
  ).filter((element) => visible(element));

  const dialogNodes: Element[] = [];
  const dialogSet = new Set<Element>();
  const pushDialog = (element: Element): void => {
    if (dialogNodes.length >= 60 || dialogSet.has(element)) return;
    if (element.closest("[data-thinklessly-ui]")) return;
    dialogSet.add(element);
    dialogNodes.push(element);
  };
  for (const root of dialogRoots) {
    for (const element of Array.from(root.querySelectorAll(SELECTOR))) {
      if (visible(element)) pushDialog(element);
    }
    for (const element of Array.from(root.querySelectorAll(ROW_SELECTOR))) {
      if (!visible(element)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 14) continue;
      const label = textOf(element);
      if (!label || label.length > 200) continue;
      if (element.querySelector("li, [role='option'], [role='radio']")) continue;
      if (!isClickableRow(element)) continue;
      pushDialog(element);
    }
    if (dialogNodes.length >= 60) break;
  }

  const mainNodes = Array.from(document.querySelectorAll(SELECTOR)).slice(0, 400);
  // Dialog contents come first so the AI sees them within the prompt limit.
  const nodes = [...dialogNodes, ...mainNodes.filter((node) => !dialogSet.has(node))];
  const elements: PruneResult["elements"] = [];
  let index = 0;

  for (const element of nodes) {
    if (elements.length >= 140) break;
    if (!visible(element)) continue;
    if (element.closest("[data-thinklessly-ui]")) continue;
    const secret = isSecret(element);
    const tag = element.tagName.toLowerCase();
    index += 1;
    elements.push({
      index,
      path: pathFor(element),
      tag,
      role: roleOf(element),
      name: nameOf(element, secret),
      text: secret ? "" : textOf(element).slice(0, 120),
      type: tag === "input" ? ((element as HTMLInputElement).type || "text").toLowerCase() : "",
      disabled:
        (element as HTMLButtonElement).disabled === true || element.getAttribute("aria-disabled") === "true",
    });
  }

  function inferType(values: string[]): TableColumn["type"] {
    const sample = values.map((value) => value.trim()).filter(Boolean).slice(0, 20);
    if (sample.length === 0) return "string";
    if (sample.some((value) => /^[$€£]\s?\d/.test(value))) return "currency";
    if (sample.every((value) => /^-?\d+(\.\d+)?$/.test(value.replace(/,/g, "")))) return "number";
    if (sample.some((value) => /^\d{4}-\d{2}-\d{2}/.test(value) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(value))) {
      return "date";
    }
    if (sample.every((value) => /^(true|false|yes|no)$/i.test(value))) return "boolean";
    if (sample.every((value) => /^https?:\/\//i.test(value))) return "url";
    if (sample.every((value) => /^[a-zA-Z][a-zA-Z _-]{1,20}$/.test(value))) return "status";
    return "string";
  }

  const tables: TableInfo[] = [];
  for (const table of Array.from(document.querySelectorAll("table")).slice(0, 4)) {
    if (!visible(table)) continue;
    const headerRow = table.tHead?.rows[0] ?? table.rows[0] ?? null;
    const headerCells = headerRow ? Array.from(headerRow.cells) : [];
    const headers = headerCells.map((cell) => textOf(cell).slice(0, 80));
    const bodyRows = Array.from(table.querySelectorAll("tbody tr")).slice(0, 25);
    const columns: TableColumn[] = headers.map((header, columnIndex) => ({
      name: header || `column_${columnIndex + 1}`,
      type: inferType(
        bodyRows.map((row) => {
          const cells = (row as HTMLTableRowElement).cells;
          return cells[columnIndex] ? textOf(cells[columnIndex]!) : "";
        }),
      ),
    }));

    const sortableHeaders = headerCells
      .map((cell, columnIndex) => {
        const sortable =
          cell.hasAttribute("aria-sort") ||
          Boolean(cell.querySelector("button, [role='button']")) ||
          /sort/i.test(cell.className);
        return sortable ? headers[columnIndex] || `column_${columnIndex + 1}` : "";
      })
      .filter(Boolean);

    const scope = table.closest("section, form, [role='region'], main") ?? table.parentElement;
    const filterControls: string[] = [];
    if (scope) {
      for (const control of Array.from(scope.querySelectorAll("select, input[type='search'], input[type='text']")).slice(0, 8)) {
        if (!visible(control)) continue;
        const name = labelOf(control) || control.getAttribute("name") || control.getAttribute("placeholder") || "";
        if (name) filterControls.push(name.slice(0, 60));
      }
    }

    let pagination: TableInfo["pagination"] = { mode: "none" };
    const candidates = Array.from(
      (scope ?? document).querySelectorAll("a, button, [role='button']"),
    ).slice(0, 120);
    const next = candidates.find((element) => {
      const text = textOf(element).toLowerCase();
      const aria = (element.getAttribute("aria-label") ?? "").toLowerCase();
      return /^(next|next page|›|»|→)$/.test(text) || /next page|go to next/.test(aria);
    });
    if (next) pagination = { mode: "next_button", nextPath: pathFor(next) };

    tables.push({
      path: pathFor(table),
      bodySelector: table.querySelector("tbody tr") ? "tbody tr" : "tr:not(:first-child)",
      headers,
      columns,
      sampleRows: bodyRows
        .slice(0, 5)
        .map((row) =>
          Array.from((row as HTMLTableRowElement).cells)
            .slice(0, headers.length)
            .map((cell) => textOf(cell).slice(0, 80)),
        ),
      rowCount: table.querySelectorAll("tbody tr").length,
      sortableHeaders,
      filterControls,
      pagination,
    });
  }

  const text = `${elements.map((element) => `${element.index} ${element.role} ${element.name}`).join("\n")}`;
  return {
    url: location.href,
    title: document.title,
    elements,
    tables,
    estimatedTokens: Math.ceil(text.length / 4),
  };
}

export async function prunePage(page: Page): Promise<PruneResult> {
  await patchKeepNames(page);
  return page.evaluate(prunePageInBrowser) as Promise<PruneResult>;
}

/** Browser-injectable variant for the `/live` recorder (no Playwright). */
export function buildPruneScript(): string {
  return `(() => {
  const __name = (fn) => fn;
  window.__thinklesslyAgentPrune = (${prunePageInBrowser.toString()});
})();`;
}