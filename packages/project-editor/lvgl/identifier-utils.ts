import type { Page } from "project-editor/features/page/page";

/**
 * Legal, unique-on-page C identifier derived from a display name.
 *
 * Lives in its own module on purpose: importing it from `lvgl/widgets/Base`
 * created a circular import (Base <-> navigation) that broke module
 * initialisation at startup (blank window).
 */
export function makeUniqueLvglIdentifier(
    page: Page | undefined,
    desiredName: string,
    exclude?: { identifier?: string; children?: any[] }
): string {
    let base = (desiredName || "")
        .replace(/[^\w]/g, "_")
        .toLowerCase()
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "");

    if (!base) {
        base = "widget";
    }
    if (/^\d/.test(base)) {
        base = "w_" + base;
    }

    const used = new Set<string>();
    const walk = (widget: any) => {
        if (!widget || widget === exclude) {
            return;
        }
        if (widget.identifier) {
            used.add(widget.identifier);
        }
        for (const child of widget.children || []) {
            walk(child);
        }
    };
    for (const component of page?.components || []) {
        walk(component);
    }

    let id = base;
    let i = 2;
    while (used.has(id)) {
        id = base + i++;
    }
    return id;
}
