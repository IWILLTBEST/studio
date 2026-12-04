import React from "react";
import { observer } from "mobx-react";
import { action, makeObservable, observable } from "mobx";

import { ProjectContext } from "project-editor/project/context";
import type { Page } from "project-editor/features/page/page";
import {
    PrototypeInteraction,
    PROTOTYPE_ACTIONS,
    PROTOTYPE_ANIMATIONS,
    PROTOTYPE_EASINGS,
    PROTOTYPE_TRIGGERS,
    findStateByDestination
} from "project-editor/prototype/model";
import type { PrototypeStateSet } from "project-editor/prototype/model";
import { FigmaSelect } from "eez-studio-ui/properties";
import { Icon } from "eez-studio-ui/icon";
import { createObject } from "project-editor/store";
import { applyPrototypeFlow } from "project-editor/prototype/generate-flow";

////////////////////////////////////////////////////////////////////////////////

const TRIGGER_ICONS: Record<string, string> = {
    NONE: "material:block",
    CLICK: "material:touch_app",
    DRAG: "material:swipe",
    AFTER_TIMEOUT: "material:timer",
    ON_LOAD: "material:play_circle"
};

const Row = observer(
    class Row extends React.Component<{
        label: string;
        children: React.ReactNode;
    }> {
        render() {
            return (
                <div className="EezStudio_PrototypePanel_Row">
                    <div className="EezStudio_PrototypePanel_RowLabel">
                        {this.props.label}
                    </div>
                    <div className="EezStudio_PrototypePanel_RowValue">
                        {this.props.children}
                    </div>
                </div>
            );
        }
    }
);

/**
 * Figma-like prototype panel.
 *
 * Shows one card per interaction with Trigger / Action / Destination /
 * Animation rows. The flow graph is generated from this data, so editing here
 * is the single source of truth.
 */
export const PrototypePanel = observer(
    class PrototypePanel extends React.Component<{ page: Page }> {
        static contextType = ProjectContext;
        declare context: React.ContextType<typeof ProjectContext>;

        constructor(props: any) {
            super(props);
            makeObservable(this, { adding: observable });
        }

        adding = false;

        get page() {
            return this.props.page;
        }

        get interactions(): PrototypeInteraction[] {
            return this.page.prototypeInteractions || [];
        }

        get stateSets(): PrototypeStateSet[] {
            return this.page.prototypeStateSets || [];
        }

        get destinationOptions() {
            const options: { id: string; label: string }[] = [];
            for (const set of this.stateSets) {
                for (const state of set.states || []) {
                    // id = objID: state names are free text and may repeat.
                    options.push({
                        id: state.objID,
                        label: `${set.name || "states"} / ${
                            state.name || "(未命名)"
                        }`
                    });
                }
            }
            if (!options.length) {
                for (const other of this.context.project.userPages) {
                    if (other != this.page && !other.isDesignOnly) {
                        options.push({ id: other.name, label: other.name });
                    }
                }
            }
            return options;
        }

        /**
         * Select value for an interaction. Older projects stored the state name
         * here; map it to the objID so the dropdown still shows the right entry.
         */
        destinationValue(interaction: PrototypeInteraction) {
            if (
                this.destinationOptions.some(
                    option => option.id == interaction.destination
                )
            ) {
                return interaction.destination;
            }
            const legacy = findStateByDestination(
                this.stateSets,
                interaction.destination
            );
            return legacy ? legacy.state.objID : interaction.destination;
        }

        updateInteraction(
            interaction: PrototypeInteraction,
            values: Partial<PrototypeInteraction>
        ) {
            this.context.updateObject(interaction, values);
        }

        addInteraction = action(() => {
            const interaction = createObject<PrototypeInteraction>(
                this.context,
                {
                    trigger: "DRAG",
                    action: "NAVIGATE",
                    destination: this.destinationOptions[0]?.id || "",
                    animation: "SMART_ANIMATE",
                    duration: 230,
                    easing: "EASE_IN_OUT",
                    stiffness: 170,
                    damping: 15
                },
                PrototypeInteraction
            );
            this.context.addObject(
                this.page.prototypeInteractions,
                interaction as any
            );
        });
        deleteInteraction(interaction: PrototypeInteraction) {
            this.context.deleteObject(interaction);
        }

        /**
         * Regenerates the flow graph from the declarative interactions.
         *
         * This is explicit rather than automatic because it rewrites page
         * components; doing it on every keystroke would fight the undo stack.
         */
        generateFlow = action(() => {
            applyPrototypeFlow(this.context, this.page);
        });

        render() {
            return (
                <div className="EezStudio_PrototypePanel">
                    <div className="EezStudio_PrototypePanel_Header">
                        <span>交互</span>
                        <div className="EezStudio_PrototypePanel_HeaderActions">
                            <Icon
                                icon="material:add"
                                size={16}
                                title="Add interaction"
                                onClick={this.addInteraction}
                                style={{ cursor: "pointer" }}
                            />
                        </div>
                    </div>

                    {this.interactions.length > 0 && (
                        <button
                            type="button"
                            className="EezStudio_PrototypePanel_Generate"
                            onClick={this.generateFlow}
                            title="Regenerate flow components and connection lines from these interactions"
                        >
                            生成连线到 Flow
                        </button>
                    )}

                    {this.interactions.length == 0 && (
                        <div className="EezStudio_PrototypePanel_Empty">
                            还没有交互。点击 + 添加一条，或从 Figma 转换生成。
                        </div>
                    )}

                    {this.interactions.map(interaction => (
                        <div
                            className="EezStudio_PrototypePanel_Card"
                            key={interaction.objID}
                        >
                            <div className="EezStudio_PrototypePanel_CardHeader">
                                <Icon
                                    icon={
                                        TRIGGER_ICONS[interaction.trigger] ||
                                        "material:bolt"
                                    }
                                    size={16}
                                />
                                <Icon
                                    icon="material:close"
                                    size={16}
                                    title="Delete interaction"
                                    style={{
                                        marginLeft: "auto",
                                        cursor: "pointer"
                                    }}
                                    onClick={() =>
                                        this.deleteInteraction(interaction)
                                    }
                                />
                            </div>

                            <Row label="Trigger">
                                <FigmaSelect
                                    value={interaction.trigger}
                                    onChange={value =>
                                        this.updateInteraction(interaction, {
                                            trigger: value
                                        })
                                    }
                                >
                                    {PROTOTYPE_TRIGGERS.map(t => (
                                        <option key={t.id} value={t.id}>
                                            {t.label}
                                        </option>
                                    ))}
                                </FigmaSelect>
                            </Row>

                            <Row label="动作">
                                <FigmaSelect
                                    value={interaction.action}
                                    onChange={value =>
                                        this.updateInteraction(interaction, {
                                            action: value
                                        })
                                    }
                                >
                                    {PROTOTYPE_ACTIONS.map(a => (
                                        <option key={a.id} value={a.id}>
                                            {a.label}
                                        </option>
                                    ))}
                                </FigmaSelect>
                            </Row>

                            {interaction.action != "NONE" &&
                                interaction.action != "BACK" && (
                                    <Row label="Destination">
                                        <FigmaSelect
                                            value={this.destinationValue(
                                                interaction
                                            )}
                                            onChange={value =>
                                                this.updateInteraction(
                                                    interaction,
                                                    { destination: value }
                                                )
                                            }
                                        >
                                            {this.destinationOptions.map(d => (
                                                <option key={d.id} value={d.id}>
                                                    {d.label}
                                                </option>
                                            ))}
                                        </FigmaSelect>
                                    </Row>
                                )}

                            <Row label="动画">
                                <FigmaSelect
                                    value={interaction.animation}
                                    onChange={value =>
                                        this.updateInteraction(interaction, {
                                            animation: value
                                        })
                                    }
                                >
                                    {PROTOTYPE_ANIMATIONS.map(a => (
                                        <option key={a.id} value={a.id}>
                                            {a.label}
                                        </option>
                                    ))}
                                </FigmaSelect>
                            </Row>

                            {interaction.animation != "NONE" && (
                                <>
                                    <Row label="时长">
                                        <input
                                            type="number"
                                            className="form-control"
                                            value={interaction.duration}
                                            onChange={event =>
                                                this.updateInteraction(
                                                    interaction,
                                                    {
                                                        duration: Number(
                                                            event.target.value
                                                        )
                                                    }
                                                )
                                            }
                                        />
                                        <span className="EezStudio_PrototypePanel_Unit">
                                            ms
                                        </span>
                                    </Row>

                                    <Row label="曲线">
                                        <FigmaSelect
                                            value={interaction.easing}
                                            onChange={value =>
                                                this.updateInteraction(
                                                    interaction,
                                                    { easing: value }
                                                )
                                            }
                                        >
                                            {PROTOTYPE_EASINGS.map(e => (
                                                <option key={e.id} value={e.id}>
                                                    {e.label}
                                                </option>
                                            ))}
                                        </FigmaSelect>
                                    </Row>

                                    {interaction.easing == "SPRING" && (
                                        <>
                                            <Row label="Stiffness">
                                                <input
                                                    type="number"
                                                    className="form-control"
                                                    value={
                                                        interaction.stiffness
                                                    }
                                                    onChange={event =>
                                                        this.updateInteraction(
                                                            interaction,
                                                            {
                                                                stiffness: Number(
                                                                    event.target
                                                                        .value
                                                                )
                                                            }
                                                        )
                                                    }
                                                />
                                            </Row>
                                            <Row label="Damping">
                                                <input
                                                    type="number"
                                                    className="form-control"
                                                    value={interaction.damping}
                                                    onChange={event =>
                                                        this.updateInteraction(
                                                            interaction,
                                                            {
                                                                damping: Number(
                                                                    event.target
                                                                        .value
                                                                )
                                                            }
                                                        )
                                                    }
                                                />
                                            </Row>
                                        </>
                                    )}
                                </>
                            )}
                        </div>
                    ))}
                </div>
            );
        }
    }
);
