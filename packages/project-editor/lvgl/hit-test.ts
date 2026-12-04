import type { Page } from "project-editor/features/page/page";

/**
 * Topmost LVGL widget under a page point (canvas click selection).
 *
 * Widget rects on state pages are page coordinates, so no camera math is
 * needed here — the caller converts the client point to page space.
 */
export function findWidgetAtPoint(page: Page, x: number, y: number): any {
    const screen = page.lvglScreenWidget;
    if (!screen) {
        return undefined;
    }

    const visit = (widgets: any[]): any => {
        for (let i = widgets.length - 1; i >= 0; i--) {
            const widget = widgets[i];
            if (!widget || widget.hiddenInEditor) {
                continue;
            }

            const position =
                widget.absolutePositionPoint ||
                { x: widget.left || 0, y: widget.top || 0 };
            const width = Number.isFinite(widget.componentWidth)
                ? widget.componentWidth
                : Number(widget.width) || 0;
            const height = Number.isFinite(widget.componentHeight)
                ? widget.componentHeight
                : Number(widget.height) || 0;
            if (!width || !height) {
                continue;
            }

            if (
                x >= position.x &&
                x <= position.x + width &&
                y >= position.y &&
                y <= position.y + height
            ) {
                const child = visit(widget.children || []);
                return child || widget;
            }
        }
        return undefined;
    };

    return visit(screen.children || []);
}
