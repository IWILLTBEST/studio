import {
    ClassInfo,
    EezObject,
    PropertyType,
    registerClass
} from "project-editor/core/object";
import { generalGroup } from "project-editor/ui-components/PropertyGrid/groups";
import { makeObservable, observable } from "mobx";

////////////////////////////////////////////////////////////////////////////////
//
// Declarative prototype model.
//
// This mirrors the way Figma describes an interactive prototype:
//
//   trigger  ->  action  ->  destination  ( + animation )
//
// It is intentionally separate from the flow graph. The flow graph is a build
// artifact generated from this model, so users never have to read a wall of
// animX/animY/objMoveForeground components to understand an interaction.
//
////////////////////////////////////////////////////////////////////////////////

export const PROTOTYPE_TRIGGERS = [
    { id: "NONE", label: "无" },
    { id: "CLICK", label: "单击" },
    { id: "DRAG", label: "拖动" },
    { id: "AFTER_TIMEOUT", label: "延迟触发" },
    { id: "ON_LOAD", label: "当载入时" }
];

export const PROTOTYPE_ACTIONS = [
    { id: "NONE", label: "无" },
    { id: "NAVIGATE", label: "导航到（状态）" },
    { id: "NAVIGATE_SCREEN", label: "导航到（屏幕）" },
    { id: "BACK", label: "后退" }
];

export const PROTOTYPE_ANIMATIONS = [
    { id: "SMART_ANIMATE", label: "智能动画" },
    { id: "NONE", label: "无动画" },
    { id: "FADE", label: "淡入淡出" },
    { id: "MOVE", label: "滑动" }
];

export const PROTOTYPE_EASINGS = [
    { id: "EASE_IN_OUT", label: "Ease In Out" },
    { id: "LINEAR", label: "Linear" },
    { id: "EASE_IN", label: "Ease In" },
    { id: "EASE_OUT", label: "Ease Out" },
    { id: "SPRING", label: "Spring" }
];

////////////////////////////////////////////////////////////////////////////////

/**
 * One state of a state set: the values every animated widget has in that state.
 *
 * `values` is a JSON string rather than a nested object tree so the whole state
 * sits in a single undoable property write and does not need its own class
 * hierarchy. Shape:
 *
 *   { "<widget identifier>": { x, y, w, h, scale, rotation, opacity, hidden } }
 */
export class PrototypeState extends EezObject {
    /**
     * Display name. This is what the canvas shows above the state frame and
     * what the user edits with a double click — free text, never used as a key.
     */
    name: string;
    values: string;
    /**
     * objID of the frame widget that renders this state on the editor canvas.
     *
     * Kept as an explicit link (instead of relying on array order) so frames
     * can be reordered, duplicated or renamed without losing the association.
     */
    frameObjID: string;

    static classInfo: ClassInfo = {
        properties: [
            {
                name: "name",
                type: PropertyType.String,
                propertyGridGroup: generalGroup
            },
            {
                name: "values",
                type: PropertyType.JSON,
                hideInPropertyGrid: true
            },
            {
                name: "frameObjID",
                type: PropertyType.String,
                hideInPropertyGrid: true
            }
        ],
        defaultValue: {
            name: "",
            values: "{}",
            frameObjID: ""
        },
        label: (state: PrototypeState) => state.name || "State"
    };

    getValues(): Record<string, any> {
        try {
            return JSON.parse(this.values || "{}");
        } catch (e) {
            return {};
        }
    }

    override makeEditable() {
        super.makeEditable();
        makeObservable(this, {
            name: observable,
            values: observable,
            frameObjID: observable
        });
    }
}
registerClass("PrototypeState", PrototypeState);

/**
 * A group of states that share one widget tree.
 *
 * `root` is the identifier of the subtree the states apply to, or an empty
 * string when the states describe the whole page (a full-frame carousel such as
 * the 08-Watch wheel). This lets page-level and component-level state machines
 * use the same model.
 */
export class PrototypeStateSet extends EezObject {
    name: string;
    root: string;
    states: PrototypeState[];

    static classInfo: ClassInfo = {
        properties: [
            {
                name: "name",
                type: PropertyType.String,
                propertyGridGroup: generalGroup
            },
            {
                name: "root",
                displayName: "Root widget",
                type: PropertyType.String,
                propertyGridGroup: generalGroup,
                formText: "Leave empty when the states describe the whole page."
            },
            {
                name: "states",
                type: PropertyType.Array,
                typeClass: PrototypeState,
                hideInPropertyGrid: true
            }
        ],
        defaultValue: {
            name: "",
            root: "",
            states: []
        },
        label: (set: PrototypeStateSet) => set.name || "States"
    };

    override makeEditable() {
        super.makeEditable();
        makeObservable(this, {
            name: observable,
            root: observable
        });
    }
}
registerClass("PrototypeStateSet", PrototypeStateSet);

////////////////////////////////////////////////////////////////////////////////

export class PrototypeInteraction extends EezObject {
    trigger: string;
    /** Widget identifier the trigger is attached to; empty = whole screen. */
    source: string;
    action: string;
    /**
     * Target of NAVIGATE: the **objID** of a PrototypeState (never its name —
     * names are free text and may repeat). NAVIGATE_SCREEN keeps a screen name
     * here. Files written before the objID migration still store a state name;
     * `findStateByDestination` resolves those as a fallback.
     */
    destination: string;
    animation: string;
    duration: number;
    easing: string;
    /** Spring parameters, used when easing == "SPRING". */
    stiffness: number;
    damping: number;

    static classInfo: ClassInfo = {
        properties: [
            {
                name: "trigger",
                type: PropertyType.Enum,
                enumItems: PROTOTYPE_TRIGGERS,
                propertyGridGroup: generalGroup
            },
            {
                name: "source",
                displayName: "Source widget",
                type: PropertyType.String,
                propertyGridGroup: generalGroup,
                formText: "Leave empty to attach the trigger to the whole screen."
            },
            {
                name: "action",
                type: PropertyType.Enum,
                enumItems: PROTOTYPE_ACTIONS,
                propertyGridGroup: generalGroup
            },
            {
                name: "destination",
                type: PropertyType.String,
                propertyGridGroup: generalGroup
            },
            {
                name: "animation",
                type: PropertyType.Enum,
                enumItems: PROTOTYPE_ANIMATIONS,
                propertyGridGroup: generalGroup
            },
            {
                name: "duration",
                type: PropertyType.Number,
                propertyGridGroup: generalGroup
            },
            {
                name: "easing",
                type: PropertyType.Enum,
                enumItems: PROTOTYPE_EASINGS,
                propertyGridGroup: generalGroup
            },
            {
                name: "stiffness",
                type: PropertyType.Number,
                propertyGridGroup: generalGroup
            },
            {
                name: "damping",
                type: PropertyType.Number,
                propertyGridGroup: generalGroup
            }
        ],
        defaultValue: {
            trigger: "DRAG",
            source: "",
            action: "NAVIGATE",
            destination: "",
            animation: "SMART_ANIMATE",
            duration: 230,
            easing: "EASE_IN_OUT",
            stiffness: 170,
            damping: 15
        },
        label: (interaction: PrototypeInteraction) => {
            const trigger =
                PROTOTYPE_TRIGGERS.find(t => t.id == interaction.trigger)
                    ?.label || interaction.trigger;
            const action =
                PROTOTYPE_ACTIONS.find(a => a.id == interaction.action)?.label ||
                interaction.action;
            return `${trigger} → ${interaction.destination || "?"} (${action})`;
        }
    };

    override makeEditable() {
        super.makeEditable();
        makeObservable(this, {
            trigger: observable,
            source: observable,
            action: observable,
            destination: observable,
            animation: observable,
            duration: observable,
            easing: observable,
            stiffness: observable,
            damping: observable
        });
    }
}
registerClass("PrototypeInteraction", PrototypeInteraction);

////////////////////////////////////////////////////////////////////////////////

/**
 * Resolve a NAVIGATE destination to a concrete state.
 *
 * objID is the canonical key. State *names* are only accepted as a fallback so
 * that projects converted before the objID migration keep working (those names
 * are ambiguous by nature, hence the migration).
 */
export function findStateByDestination(
    stateSets: PrototypeStateSet[] | undefined,
    destination: string
):
    | {
          set: PrototypeStateSet;
          index: number;
          state: PrototypeState;
      }
    | undefined {
    if (!destination || !stateSets) {
        return undefined;
    }

    for (const set of stateSets) {
        const states = set.states || [];
        const index = states.findIndex(state => state.objID == destination);
        if (index >= 0) {
            return { set, index, state: states[index] };
        }
    }

    for (const set of stateSets) {
        const states = set.states || [];
        const index = states.findIndex(state => state.name == destination);
        if (index >= 0) {
            return { set, index, state: states[index] };
        }
    }

    return undefined;
}

/** Find a state by the frame widget it renders into. */
export function findStateByFrameObjID(
    stateSets: PrototypeStateSet[] | undefined,
    frameObjID: string
): { set: PrototypeStateSet; index: number; state: PrototypeState } | undefined {
    if (!frameObjID || !stateSets) {
        return undefined;
    }
    for (const set of stateSets) {
        const states = set.states || [];
        const index = states.findIndex(
            state => state.frameObjID && state.frameObjID == frameObjID
        );
        if (index >= 0) {
            return { set, index, state: states[index] };
        }
    }
    return undefined;
}
