import React from "react";
import { observer } from "mobx-react";

import { ProjectContext } from "project-editor/project/context";
import type { Page } from "project-editor/features/page/page";
import type { IFlowContext } from "project-editor/flow/flow-interfaces";
import {
    LVGLNonActivePageViewerRuntime,
    LVGLPageEditorRuntime,
    LVGLPageRuntime
} from "project-editor/lvgl/page-runtime";
import { getEditorView } from "project-editor/lvgl/editor-view";
import { settingsController } from "home/settings";
import { ProjectEditor } from "project-editor/project-editor-interface";
import { StateFrameLabels } from "project-editor/prototype/StateFrameLabels";
import { CanvasPixelGrid } from "project-editor/prototype/CanvasPixelGrid";
import { TreeObjectAdapter } from "project-editor/core/objectAdapter";
import { findWidgetAtPoint } from "project-editor/lvgl/hit-test";

export const LVGLPage = observer(
    class LVGLPage extends React.Component<{
        page: Page;
        flowContext: IFlowContext;
    }> {
        static contextType = ProjectContext;
        declare context: React.ContextType<typeof ProjectContext>;

        canvasRef = React.createRef<HTMLCanvasElement>();
        runtime: LVGLPageRuntime | undefined;
        lastWorkspaceKey: string | undefined;
        retryTimer: any;
        resizeTimer: any;
        lastPaneKey: string | undefined;

        /** Framebuffer size the current runtime was created with. */
        mountedDisplayWidth: number | undefined;
        mountedDisplayHeight: number | undefined;

        getView() {
            return getEditorView(this.props.page, this.props.flowContext);
        }

        createPageRuntime() {
            if (this.context.runtime) {
                const workspace = this.props.page.editorWorkspaceSize;
                this.runtime = new LVGLNonActivePageViewerRuntime(
                    this.props.page,
                    workspace.width,
                    workspace.height,
                    this.canvasRef.current!.getContext("2d")!
                );
            } else {
                const runtime = new LVGLPageEditorRuntime(
                    this.props.page,
                    this.canvasRef.current!.getContext("2d")!,
                    this.props.flowContext
                );

                if (this.props.page.hasStateFrames) {
                    const view = this.getView();
                    if (view) {
                        runtime.setDisplaySize(
                            view.displayWidth,
                            view.displayHeight
                        );
                        this.mountedDisplayWidth = view.displayWidth;
                        this.mountedDisplayHeight = view.displayHeight;
                    }
                }

                this.runtime = runtime;
            }

            this.runtime.mount();
        }

        destroyRuntime() {
            if (this.runtime) {
                this.runtime.unmount();
                this.runtime = undefined;
            }
            this.mountedDisplayWidth = undefined;
            this.mountedDisplayHeight = undefined;
        }

        /**
         * Pane resized (splitter drag).
         *
         * Repaints are frozen immediately, so dragging only clips/stretches the
         * existing artboard. After it settles the framebuffer is recreated once
         * with the new size.
         */
        scheduleDisplayResize() {
            if (this.resizeTimer) {
                return;
            }
            (this.runtime as any)?.setViewFrozen?.(true);

            this.resizeTimer = setTimeout(() => {
                this.resizeTimer = undefined;

                const view = this.getView();
                if (!view) {
                    (this.runtime as any)?.setViewFrozen?.(false);
                    return;
                }

                const dw = Math.abs(
                    view.displayWidth - (this.mountedDisplayWidth || 0)
                );
                const dh = Math.abs(
                    view.displayHeight - (this.mountedDisplayHeight || 0)
                );
                if (dw < 8 && dh < 8) {
                    (this.runtime as any)?.setViewFrozen?.(false);
                    return;
                }

                this.destroyRuntime();
                this.createPageRuntime();
            }, 700);
        }

        ensureRuntime() {
            if (this.runtime || this.context.runtime) {
                return;
            }

            if (this.props.page.hasStateFrames) {
                const view = this.getView();
                if (!view) {
                    this.scheduleRetry();
                    return;
                }
            }

            this.createPageRuntime();
        }

        scheduleRetry() {
            if (this.retryTimer) {
                return;
            }
            this.retryTimer = setTimeout(() => {
                this.retryTimer = undefined;
                this.ensureRuntime();
            }, 50);
        }

        componentDidMount() {
            const workspace = this.props.page.editorWorkspaceSize;
            this.lastWorkspaceKey = `${workspace.width}x${workspace.height}`;
            this.ensureRuntime();
        }

        componentDidUpdate() {
            const page = this.props.page;

            if (page.hasStateFrames) {
                const clientRect =
                    this.props.flowContext.viewState.transform.clientRect;

                if (!this.runtime) {
                    this.ensureRuntime();
                    return;
                }

                const paneKey = `${Math.round(clientRect.width)}x${Math.round(
                    clientRect.height
                )}`;
                if (this.lastPaneKey !== paneKey) {
                    this.lastPaneKey = paneKey;
                    this.scheduleDisplayResize();
                }
                return;
            }

            const workspace = page.editorWorkspaceSize;
            const workspaceKey = `${workspace.width}x${workspace.height}`;
            if (this.runtime && this.lastWorkspaceKey === workspaceKey) {
                return;
            }
            this.lastWorkspaceKey = workspaceKey;

            this.destroyRuntime();
            this.createPageRuntime();
        }

        componentWillUnmount() {
            if (this.retryTimer) {
                clearTimeout(this.retryTimer);
                this.retryTimer = undefined;
            }
            if (this.resizeTimer) {
                clearTimeout(this.resizeTimer);
                this.resizeTimer = undefined;
            }
            setTimeout(() => {
                this.destroyRuntime();
            });
        }

        render() {
            this.context.project.settings.general.lvglVersion;
            this.context.project.settings.general.darkTheme;

            const page = this.props.page;
            const isStatePage = page.hasStateFrames;
            const view = isStatePage ? this.getView() : undefined;

            if (isStatePage && !view) {
                // Nothing measured yet: render only the labels, the canvas
                // appears as soon as the editor pane reports its size.
                return (
                    <StateFrameLabels
                        page={page}
                        flowContext={this.props.flowContext}
                    />
                );
            }

            const workspace = page.editorWorkspaceSize;

            return (
                <>
                    <LVGLPageCanvas
                        ref={this.canvasRef}
                        width={
                            this.mountedDisplayWidth ??
                            (view ? view.displayWidth : workspace.width)
                        }
                        height={
                            this.mountedDisplayHeight ??
                            (view ? view.displayHeight : workspace.height)
                        }
                        flowContext={this.props.flowContext}
                        left={view ? view.left : undefined}
                        top={view ? view.top : undefined}
                        cssWidth={view ? view.width : undefined}
                        cssHeight={view ? view.height : undefined}
                    ></LVGLPageCanvas>
                    {isStatePage && (
                        <CanvasPixelGrid
                            page={page}
                            flowContext={this.props.flowContext}
                        />
                    )}
                    {isStatePage && (
                        <StateFrameLabels
                            page={page}
                            flowContext={this.props.flowContext}
                        />
                    )}
                </>
            );
        }
    }
);

const LVGLPageCanvas = observer(
    React.forwardRef(
        (
            props: {
                width: number;
                height: number;
                flowContext: IFlowContext;
                left?: number;
                top?: number;
                /** CSS size in page units (state pages: screen sized backing). */
                cssWidth?: number;
                cssHeight?: number;
            },
            ref: React.Ref<HTMLCanvasElement>
        ) => {
            const onCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
                const context: any = props.flowContext;
                if (typeof context.selectObject !== "function") {
                    return;
                }
                const point = context.viewState.transform.clientToPagePoint({
                    x: event.clientX,
                    y: event.clientY
                });
                const widget = findWidgetAtPoint(page, point.x, point.y);
                if (widget) {
                    event.preventDefault();
                    event.stopPropagation();
                    context.selectObject(new TreeObjectAdapter(widget));
                }
            };

            const style: React.CSSProperties = {
                imageRendering:
                    props.flowContext.viewState.transform.scale > 2
                        ? "pixelated"
                        : "auto"
            };

            if (props.left !== undefined && props.top !== undefined) {
                style.position = "absolute";
                style.left = props.left;
                style.top = props.top;
            }

            // State pages: the backing store is the editor pane, the element is
            // stretched over the visible page rect (so on screen it is exactly
            // one pixel per framebuffer pixel at any zoom).
            if (props.cssWidth !== undefined && props.cssHeight !== undefined) {
                style.width = props.cssWidth;
                style.height = props.cssHeight;
            }

            const page = ProjectEditor.getPage(
                props.flowContext.document.flow.object
            );

            if (
                !(page && page.isUsedAsUserWidget) &&
                (props.flowContext.projectStore.project.settings.general
                    .circularDisplay ||
                    props.flowContext.projectStore.project.settings.general
                        .displayBorderRadius != 0)
            ) {
                style.borderRadius = props.flowContext.projectStore.project
                    .settings.general.circularDisplay
                    ? Math.min(props.width, props.height)
                    : props.flowContext.projectStore.project.settings.general
                          .displayBorderRadius;

                style.border = `1px solid ${
                    settingsController.isDarkTheme ? "#444" : "#eee"
                }`;
                style.transform = "translate(-1px, -1px)";
            }

            return (
                <canvas
                    ref={ref}
                    width={props.width}
                    height={props.height}
                    style={style}
                    onClick={onCanvasClick}
                ></canvas>
            );
        }
    )
);


