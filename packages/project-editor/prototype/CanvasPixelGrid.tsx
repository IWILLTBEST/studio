import React from "react";
import { observer } from "mobx-react";

import type { Page } from "project-editor/features/page/page";
import type { IFlowContext } from "project-editor/flow/flow-interfaces";
import { getEditorView } from "project-editor/lvgl/editor-view";

////////////////////////////////////////////////////////////////////////////////

/** Figma shows its pixel grid at 400% and above; same threshold here. */
const PIXEL_GRID_MIN_SCALE = 4;

const LINE_COLOR = "rgba(255, 255, 255, 0.07)";

/**
 * Pixel grid for state pages.
 *
 * Pure HTML overlay in page coordinates: one cell is exactly one LVGL unit
 * (one design pixel), and the line width is divided by the view scale so the
 * grid stays hairline-thin at any zoom. It never touches the LVGL tree, so it
 * cannot affect the generated C.
 */
export const CanvasPixelGrid = observer(
    class CanvasPixelGrid extends React.Component<{
        page: Page;
        flowContext: IFlowContext;
    }> {
        render() {
            const view = getEditorView(this.props.page, this.props.flowContext);
            if (!view || view.scale < PIXEL_GRID_MIN_SCALE) {
                return null;
            }

            // 1 screen pixel expressed in page units.
            const line = 1 / view.scale;

            const style: React.CSSProperties = {
                position: "absolute",
                left: view.left,
                top: view.top,
                width: view.width,
                height: view.height,
                pointerEvents: "none",
                backgroundImage: [
                    `linear-gradient(to right, ${LINE_COLOR} 0, ${LINE_COLOR} ${line}px, transparent ${line}px)`,
                    `linear-gradient(to bottom, ${LINE_COLOR} 0, ${LINE_COLOR} ${line}px, transparent ${line}px)`
                ].join(", "),
                backgroundSize: "1px 1px"
            };

            return <div className="EezStudio_CanvasPixelGrid" style={style} />;
        }
    }
);
