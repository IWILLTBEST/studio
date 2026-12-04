import React from "react";
import { observer } from "mobx-react";

import { ProjectContext } from "project-editor/project/context";
import type { Page } from "project-editor/features/page/page";
import type { IFlowContext } from "project-editor/flow/flow-interfaces";
import type { PrototypeState } from "project-editor/prototype/model";
import { TreeObjectAdapter } from "project-editor/core/objectAdapter";

////////////////////////////////////////////////////////////////////////////////

/**
 * Figma-like frame labels on the state canvas.
 *
 * One label sits above each state frame, showing the *state name* (free text,
 * never the widget identifier). Double click edits it in place, exactly like
 * renaming an artboard in Figma.
 *
 * Labels live in page coordinates so they pan/zoom with the canvas, but their
 * font size is divided by the view scale so they keep a constant on-screen size
 * (also like Figma).
 *
 * Interaction is handled with **native capture-phase listeners on document**
 * instead of React synthetic events: selecting a state frame re-renders the
 * canvas, the flow editor can replace/retarget the DOM in the middle of the
 * gesture, and synthetic `click`/`dblclick` never reached these nodes.
 */
export const StateFrameLabels = observer(
    class StateFrameLabels extends React.Component<{
        page: Page;
        flowContext: IFlowContext;
    }> {
        static contextType = ProjectContext;
        declare context: React.ContextType<typeof ProjectContext>;

        state = {
            editingObjID: undefined as string | undefined,
            draft: ""
        };

        containerRef = React.createRef<HTMLDivElement>();
        inputRef = React.createRef<HTMLInputElement>();

        private lastDown = { time: 0, x: 0, y: 0, objID: "" };

        private clickSwallowHandler:
            | ((event: MouseEvent) => void)
            | undefined;

        componentDidMount() {
            const w: any = window as any;
            w.__labelMountCount = (w.__labelMountCount || 0) + 1;

            document.addEventListener(
                "pointerdown",
                this.onNativePointerDown,
                true
            );
            // `preventDefault` on pointerdown does not stop the compatibility
            // `mousedown`, whose default action moves focus away from the
            // rename input (blur -> commit). Block that one too.
            document.addEventListener("mousedown", this.onNativeMouseDown, true);
        }

        componentWillUnmount() {
            document.removeEventListener(
                "pointerdown",
                this.onNativePointerDown,
                true
            );
            document.removeEventListener(
                "mousedown",
                this.onNativeMouseDown,
                true
            );
            this.removeClickSwallow();
        }

        /**
         * Captured on document BEFORE the flow editor sees the gesture, so the
         * editor never starts its own canvas interaction (which used to steal
         * the focus and clear the selection a moment later).
         */
        onNativePointerDown = (event: PointerEvent) => {
            const target = event.target as Element | null;
            if (!target) {
                return;
            }
            if (target instanceof HTMLInputElement) {
                // The flow editor focuses its canvas on pointerdown, which
                // blurs (and commits) the rename input. Keep focus here.
                if (this.state.editingObjID) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.inputRef.current?.focus();
                }
                return;
            }

            const label = target.closest?.(
                ".EezStudio_StateFrameLabel"
            ) as HTMLElement | null;
            if (!label) {
                return;
            }
            if (
                !this.containerRef.current ||
                !this.containerRef.current.contains(label)
            ) {
                return;
            }

            const objID = label.getAttribute("data-state-obj-id") || "";
            const entry = this.entries().find(e => e.state.objID === objID);
            if (!entry) {
                return;
            }

            // Renaming: any click inside the label box (its padding included)
            // must keep the editor open instead of blurring + committing.
            if (this.state.editingObjID === objID) {
                event.preventDefault();
                event.stopPropagation();
                this.inputRef.current?.focus();
                return;
            }

            const w: any = window as any;
            w.__labelDownCount = (w.__labelDownCount || 0) + 1;
            w.__labelLastDown = { x: event.clientX, y: event.clientY };

            event.preventDefault();
            event.stopPropagation();

            this.swallowTrailingClicks();

            const now = Date.now();
            const last = this.lastDown;
            const isDouble =
                last.objID === objID &&
                now - last.time < 450 &&
                Math.abs(event.clientX - last.x) < 8 &&
                Math.abs(event.clientY - last.y) < 8;

            this.lastDown = {
                time: now,
                x: event.clientX,
                y: event.clientY,
                objID
            };

            if (isDouble) {
                // Open the editor after the gesture settled, otherwise the
                // canvas steals focus on pointerup and the input blurs at once.
                window.setTimeout(() => {
                    this.startEditing(entry.state);
                }, 250);
            } else {
                this.selectFrame(entry.frame);
            }
        };

        /**
         * Prevent the browser from moving focus away from the rename input when
         * the user clicks the label box itself (padding/blank area).
         */
        onNativeMouseDown = (event: MouseEvent) => {
            const target = event.target as Element | null;
            if (!target) {
                return;
            }
            if (target instanceof HTMLInputElement) {
                if (this.state.editingObjID) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.inputRef.current?.focus();
                }
                return;
            }

            const label = target.closest?.(
                ".EezStudio_StateFrameLabel"
            ) as HTMLElement | null;
            if (
                !label ||
                !this.containerRef.current ||
                !this.containerRef.current.contains(label)
            ) {
                return;
            }

            event.preventDefault();
            event.stopPropagation();

            if (
                this.state.editingObjID &&
                this.state.editingObjID ===
                    label.getAttribute("data-state-obj-id")
            ) {
                this.inputRef.current?.focus();
            }
        };

        /**
         * Swallow the click/dblclick that follows a label pointer-down.
         *
         * Selecting a frame re-renders the canvas and may replace the label
         * node, so the browser retargets the click to the canvas container,
         * where the flow editor reads it as "click on empty canvas" and clears
         * the selection.
         */
        private swallowTrailingClicks() {
            if (this.clickSwallowHandler) {
                return;
            }

            const until = Date.now() + 700;

            const handler = (event: MouseEvent) => {
                if (Date.now() > until) {
                    this.removeClickSwallow();
                    return;
                }
                const target = event.target as Element | null;
                if (target?.closest?.(".EezStudio_StateFrameLabel")) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
            };

            this.clickSwallowHandler = handler;
            document.addEventListener("pointerup", handler as any, true);
            document.addEventListener("click", handler, true);
            document.addEventListener("dblclick", handler, true);
        }

        private removeClickSwallow() {
            const handler = this.clickSwallowHandler;
            if (!handler) {
                return;
            }
            document.removeEventListener("pointerup", handler as any, true);
            document.removeEventListener("click", handler, true);
            document.removeEventListener("dblclick", handler, true);
            this.clickSwallowHandler = undefined;
        }

        get scale() {
            const scale = this.props.flowContext.viewState.transform.scale;
            return scale && scale > 0 ? scale : 1;
        }

        entries() {
            const entries: {
                state: PrototypeState;
                frame: any;
            }[] = [];

            for (const set of this.props.page.prototypeStateSets || []) {
                for (const state of set.states || []) {
                    if (!state.frameObjID) {
                        continue;
                    }
                    const frame = findWidgetByObjID(
                        this.props.page,
                        state.frameObjID
                    );
                    if (frame) {
                        entries.push({ state, frame });
                    }
                }
            }

            return entries;
        }

        isSelected(frame: any) {
            return (this.props.flowContext.viewState.selectedObjects || []).some(
                selected =>
                    (selected as any).object === frame ||
                    (selected as any).object?.objID === frame.objID
            );
        }

        selectFrame = (frame: any) => {
            const context: any = this.props.flowContext;
            if (typeof context.selectObject === "function") {
                context.selectObject(new TreeObjectAdapter(frame));
            }
        };

        startEditing = (state: PrototypeState) => {
            this.setState({ editingObjID: state.objID, draft: state.name || "" });
        };

        commitEditing = () => {
            const objID = this.state.editingObjID;
            if (!objID) {
                return;
            }

            // If focus is still inside our label (padding click, focus steal
            // that we immediately undid), keep editing.
            const active = document.activeElement;
            if (
                active &&
                this.containerRef.current &&
                this.containerRef.current.contains(active)
            ) {
                return;
            }
            const entry = this.entries().find(e => e.state.objID === objID);
            this.setState({ editingObjID: undefined, draft: "" });
            if (!entry) {
                return;
            }
            const name = this.state.draft.trim();
            if (name === entry.state.name) {
                return;
            }
            this.context.updateObject(entry.state, { name } as any);

            // Keep the frame's editor-only display name in sync (the layer tree
            // shows it; the code name never changes).
            if (entry.frame && entry.frame.displayName !== name) {
                this.context.updateObject(entry.frame, {
                    displayName: name
                } as any);
            }
        };

        cancelEditing = () => {
            this.setState({ editingObjID: undefined, draft: "" });
        };

        render() {
            const scale = this.scale;
            const inv = 1 / scale;

            return (
                <div
                    className="EezStudio_StateFrameLabels"
                    ref={this.containerRef}
                >
                    {this.entries().map(({ state, frame }) => {
                        const editing = this.state.editingObjID === state.objID;
                        const selected = this.isSelected(frame);

                        const style: React.CSSProperties = {
                            left: frame.left,
                            top: frame.top - 20 * inv,
                            fontSize: 11 * inv,
                            lineHeight: `${13 * inv}px`,
                            // While editing the input fills the whole label box
                            // (its own padding replaces this one), so clicking
                            // the visible box never blurs the input.
                            padding: editing
                                ? 0
                                : `${1 * inv}px ${3 * inv}px`,
                            borderRadius: 2 * inv
                        };

                        return (
                            <div
                                key={state.objID}
                                data-state-obj-id={state.objID}
                                className={
                                    "EezStudio_StateFrameLabel" +
                                    (selected
                                        ? " EezStudio_StateFrameLabel--selected"
                                        : "")
                                }
                                style={style}
                                title={state.name}
                            >
                                {editing ? (
                                    <input
                                        ref={this.inputRef}
                                        autoFocus
                                        className="EezStudio_StateFrameLabel_Input"
                                        style={{
                                            fontSize: 11 * inv,
                                            padding: `${1 * inv}px ${3 * inv}px`,
                                            boxSizing: "border-box",
                                            width: Math.max(
                                                40 * inv,
                                                (this.state.draft.length + 2) *
                                                    7 *
                                                    inv
                                            )
                                        }}
                                        value={this.state.draft}
                                        onChange={event =>
                                            this.setState({
                                                draft: event.target.value
                                            })
                                        }
                                        onBlur={this.commitEditing}
                                        onKeyDown={event => {
                                            if (event.key === "Enter") {
                                                this.commitEditing();
                                            } else if (event.key === "Escape") {
                                                this.cancelEditing();
                                            }
                                            event.stopPropagation();
                                        }}
                                        onPointerDown={event =>
                                            event.stopPropagation()
                                        }
                                    />
                                ) : (
                                    state.name || "(未命名)"
                                )}
                            </div>
                        );
                    })}
                </div>
            );
        }
    }
);

////////////////////////////////////////////////////////////////////////////////

function findWidgetByObjID(page: Page, objID: string): any {
    let found: any;

    const walk = (widget: any) => {
        if (!widget || found) {
            return;
        }
        if (widget.objID === objID) {
            found = widget;
            return;
        }
        for (const child of widget.children || []) {
            walk(child);
        }
    };

    for (const component of page.components || []) {
        walk(component);
    }

    return found;
}
