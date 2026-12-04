import type { Page } from "project-editor/features/page/page";
import type { IFlowContext } from "project-editor/flow/flow-interfaces";

////////////////////////////////////////////////////////////////////////////////

/**
 * The camera window over a state page.
 *
 * The LVGL framebuffer is screen sized (it is what the user sees), and the
 * page content is drawn with a camera transform: pan comes from the flow
 * editor transform, zoom from the flow editor scale. That makes the canvas
 * effectively infinite — panning/zooming never runs out of raster.
 */
export interface EditorView {
    /** Top-left of the visible page rectangle, in page units. */
    left: number;
    top: number;
    /** Visible rectangle size, in page units. */
    width: number;
    height: number;
    /** Editor scale (page units -> screen pixels). */
    scale: number;
    /** Framebuffer size in device pixels (must equal the canvas backing store). */
    displayWidth: number;
    displayHeight: number;
}

/** Minimum editor pane size before the camera is considered valid. */
const MIN_SIZE = 32;

export function getEditorView(
    page: Page,
    flowContext: IFlowContext,
    display?: { width: number; height: number },
    clientSize?: { width: number; height: number }
): EditorView | undefined {
    if (!page.hasStateFrames) {
        return undefined;
    }

    const transform = flowContext.viewState.transform;
    const clientRect = transform.clientRect;
    if (
        !clientRect ||
        !(clientRect.width >= MIN_SIZE) ||
        !(clientRect.height >= MIN_SIZE)
    ) {
        return undefined;
    }

    const scale = transform.scale;
    if (!scale || isNaN(scale) || scale <= 0) {
        return undefined;
    }

    // The framebuffer and the camera anchor can be pinned (see LVGLPage): the
    // artboard then keeps its size and position while panels merely cover it.
    const clientWidth = clientSize?.width ?? clientRect.width;
    const clientHeight = clientSize?.height ?? clientRect.height;
    const displayWidth =
        display?.width ?? Math.max(1, Math.round(clientRect.width));
    const displayHeight =
        display?.height ?? Math.max(1, Math.round(clientRect.height));

    return {
        // pageToOffset(left) = left * scale + translate + clientRect/2 = 0
        left: -(transform.translate.x + clientWidth / 2) / scale,
        top: -(transform.translate.y + clientHeight / 2) / scale,
        width: displayWidth / scale,
        height: displayHeight / scale,
        scale,
        displayWidth,
        displayHeight
    };
}
