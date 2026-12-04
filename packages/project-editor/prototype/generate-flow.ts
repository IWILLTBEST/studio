import { createObject } from "project-editor/store";
import { getClassByName } from "project-editor/core/object";
import { ProjectEditor } from "project-editor/project-editor-interface";
import type { ProjectStore } from "project-editor/store";
import type { Page } from "project-editor/features/page/page";
import type {
    PrototypeInteraction,
    PrototypeStateSet
} from "project-editor/prototype/model";
import { findStateByDestination } from "project-editor/prototype/model";
import { ConnectionLine } from "project-editor/flow/connection-line";
import { EventHandler } from "project-editor/flow/component";

////////////////////////////////////////////////////////////////////////////////
//
// Prototype -> flow generator.
//
// Turns the declarative prototype model (trigger / action / destination /
// animation) into real flow components and connection lines. The user edits a
// Figma-like panel; the flow graph stays a build artifact.
//
// Generated components are tagged with `generatedFromPrototype`, so a re-run
// replaces exactly what it created and never touches hand-written flow.
//
////////////////////////////////////////////////////////////////////////////////

function componentClass(store: ProjectStore, name: string) {
    const cls = getClassByName(store, name);
    if (!cls) {
        throw new Error(`Unknown component class: ${name}`);
    }
    return cls;
}

function newComponent(store: ProjectStore, className: string, values: any): any {
    return createObject<any>(store, values, componentClass(store, className));
}

function layoutComponent(component: any, index: number) {
    component.left = 460 + (index % 3) * 210;
    component.top = 60 + Math.floor(index / 3) * 130;
    component.width = 190;
    component.height = 70;
}

function safeName(value: string) {
    let s = (value || "state")
        .replace(/[^\w]/g, "_")
        .toLowerCase()
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "");
    if (!s) s = "state";
    if (/^\d/.test(s)) s = "s_" + s;
    return s;
}

/**
 * Ensures a global integer variable exists; returns its name.
 */
function ensureIntegerVariable(store: ProjectStore, name: string, initial: number) {
    const project = store.project;
    const existing = project.variables.globalVariables.find(
        variable => variable.name == name
    );
    if (existing) {
        return existing.name;
    }
    const variable = createObject<any>(
        store,
        {
            name,
            type: "integer",
            defaultValue: String(initial),
            persistent: false
        },
        ProjectEditor.VariableClass
    );
    project.variables.globalVariables.push(variable);
    return name;
}

/** Animated properties the flow engine supports today. */
const ANIMATED_PROPS: { key: string; action: string }[] = [
    { key: "x", action: "animX" },
    { key: "y", action: "animY" },
    { key: "w", action: "animWidth" },
    { key: "h", action: "animHeight" },
    { key: "opacity", action: "animOpacity" }
];

function targetsOf(state: any): Record<string, any> {
    try {
        return JSON.parse(state.values || "{}");
    } catch (e) {
        return {};
    }
}

/**
 * Builds one guarded state transition.
 *
 *   Compare(stateVar <> toIndex) --True--> LVGL(anim…) --> SetVariable(stateVar)
 *
 * Each animated property reads a tracking variable as its `start` (so a rapid
 * repeated gesture continues from the current visual position instead of
 * snapping back), and the trailing SetVariable writes the new target into the
 * same tracking variables.
 */
function buildTransition(
    store: ProjectStore,
    interaction: PrototypeInteraction,
    set: PrototypeStateSet,
    toIndex: number,
    stateVarName: string,
    index: number
) {
    const components: any[] = [];
    const connectionLines: ConnectionLine[] = [];

    const toState = set.states[toIndex];
    const fromState = set.states[0];
    const targets = targetsOf(toState);
    const initial = targetsOf(fromState);

    const guard = newComponent(store, "CompareActionComponent", {
        A: stateVarName,
        B: String(toIndex + 1),
        operator: "<>"
    });
    layoutComponent(guard, index);
    components.push(guard);

    const action = newComponent(store, "LVGLActionComponent", { actions: [] });
    layoutComponent(action, index + 1);
    components.push(action);

    const setState = newComponent(store, "SetVariableActionComponent", {
        entries: []
    });
    layoutComponent(setState, index + 2);
    components.push(setState);

    connectionLines.push(
        createObject<ConnectionLine>(
            store,
            {
                source: guard.objID,
                output: "True",
                target: action.objID,
                input: "@seqin"
            },
            ConnectionLine
        )
    );
    connectionLines.push(
        createObject<ConnectionLine>(
            store,
            {
                source: action.objID,
                output: "@seqout",
                target: setState.objID,
                input: "@seqin"
            },
            ConnectionLine
        )
    );

    const spring = interaction.easing == "SPRING";

    for (const identifier of Object.keys(targets)) {
        const values = targets[identifier] || {};
        const initialValues = initial[identifier] || {};

        for (const prop of ANIMATED_PROPS) {
            const target = values[prop.key];
            if (target === undefined || target === null) continue;

            const start = ensureIntegerVariable(
                store,
                safeName(`${identifier}_${prop.key}`),
                Math.round(
                    initialValues[prop.key] !== undefined
                        ? initialValues[prop.key]
                        : target
                )
            );

            action.actions.push({
                action: prop.action,
                object: identifier,
                objectType: "literal",
                start,
                startType: "expression",
                end: Math.round(target),
                endType: "literal",
                delay: 0,
                delayType: "literal",
                time: interaction.duration,
                timeType: "literal",
                relative: false,
                relativeType: "literal",
                instant: false,
                instantType: "literal",
                path: spring ? "SPRING" : interaction.easing,
                pathType: "literal",
                repeatCount: 0,
                repeatCountType: "literal",
                playback: false,
                playbackType: "literal",
                ...(spring
                    ? {
                          stiffness: interaction.stiffness,
                          stiffnessType: "literal",
                          damping: interaction.damping,
                          dampingType: "literal"
                      }
                    : {})
            });

            setState.entries.push({
                variable: start,
                value: String(Math.round(target))
            });
        }

        // Widgets that only change visibility between states.
        if (values.hidden !== undefined) {
            action.actions.push({
                action: "objSetFlagHidden",
                object: identifier,
                objectType: "literal",
                hidden: !!values.hidden,
                hiddenType: "literal"
            });
        }
    }

    // z-order: cards promoted to the front in the target state.
    for (const identifier of Object.keys(targets)) {
        const values = targets[identifier] || {};
        if (values.z === "front") {
            action.actions.push({
                action: "objMoveForeground",
                object: identifier,
                objectType: "literal"
            });
        }
    }

    setState.entries.push({
        variable: stateVarName,
        value: String(toIndex + 1)
    });

    return { components, connectionLines, entry: guard };
}

export interface GeneratedFlow {
    components: any[];
    connectionLines: ConnectionLine[];
    /** Event handlers added to widgets, so undo can restore them on re-run. */
    touchedWidgets: any[];
}

const TRIGGER_TO_EVENT: Record<string, string> = {
    CLICK: "CLICKED",
    DRAG: "GESTURE"
};

/** Resolves the widget a trigger attaches to; empty source = whole screen. */
function findTriggerWidget(page: Page, identifier: string): any | undefined {
    if (!identifier) {
        return page.lvglScreenWidget;
    }
    let found: any = undefined;
    const walk = (widget: any) => {
        if (!widget || found) return;
        if (widget.identifier == identifier) {
            found = widget;
            return;
        }
        (widget.children || []).forEach(walk);
    };
    walk(page.lvglScreenWidget);
    return found;
}

/**
 * Regenerates the flow for every prototype interaction on the page.
 *
 * A destination that names a state of a state set becomes a guarded transition;
 * `NAVIGATE_SCREEN` becomes a `changeScreen` action.
 */
/**
 * Attaches the interaction trigger to the source widget (or the screen) and
 * connects it to the entry component of the generated chain.
 */
function wireTrigger(
    store: ProjectStore,
    page: Page,
    interaction: PrototypeInteraction,
    entry: any,
    connectionLines: ConnectionLine[],
    touchedWidgets: any[]
) {
    const eventName = TRIGGER_TO_EVENT[interaction.trigger];
    if (!eventName) {
        return;
    }

    const widget = findTriggerWidget(page, interaction.source);
    if (!widget) {
        return;
    }

    if (!widget.eventHandlers) {
        widget.eventHandlers = [];
    }

    const already = widget.eventHandlers.find(
        (handler: any) => handler.eventName == eventName
    );
    if (!already) {
        const handler = createObject<EventHandler>(
            store,
            {
                eventName,
                handlerType: "flow",
                userData: 0
            },
            EventHandler
        );
        (handler as any).generatedFromPrototypeFor = entry.objID;
        widget.eventHandlers.push(handler);
    }

    touchedWidgets.push(widget);

    connectionLines.push(
        createObject<ConnectionLine>(
            store,
            {
                source: widget.objID,
                output: eventName,
                target: entry.objID,
                input: "@seqin"
            },
            ConnectionLine
        )
    );
}

export function generatePrototypeFlow(
    store: ProjectStore,
    page: Page
): GeneratedFlow {
    const allComponents: any[] = [];
    const allLines: ConnectionLine[] = [];
    const touchedWidgets: any[] = [];

    const interactions = page.prototypeInteractions || [];
    const stateSets = page.prototypeStateSets || [];

    const stateVarBySet = new Map<PrototypeStateSet, string>();
    for (const set of stateSets) {
        const varName = ensureIntegerVariable(
            store,
            safeName(`${page.name}_${set.name || "state"}`),
            1
        );
        stateVarBySet.set(set, varName);
    }

    let index = 0;
    for (const interaction of interactions) {
        if (interaction.action == "NONE" || interaction.trigger == "NONE") {
            continue;
        }

        let targetSet: PrototypeStateSet | undefined;
        let targetIndex = -1;
        // objID first, state name only as legacy fallback.
        const resolved = findStateByDestination(
            stateSets,
            interaction.destination
        );
        if (resolved) {
            targetSet = resolved.set;
            targetIndex = resolved.index;
        }

        if (targetSet && targetIndex >= 0) {
            const flow = buildTransition(
                store,
                interaction,
                targetSet,
                targetIndex,
                stateVarBySet.get(targetSet)!,
                index
            );
            allComponents.push(...flow.components);
            allLines.push(...flow.connectionLines);
            wireTrigger(
                store,
                page,
                interaction,
                flow.entry,
                allLines,
                touchedWidgets
            );
            index += flow.components.length;
            continue;
        }

        if (interaction.action == "NAVIGATE_SCREEN") {
            const nav = newComponent(store, "LVGLActionComponent", {
                actions: [
                    {
                        action: "changeScreen",
                        screen: interaction.destination,
                        screenType: "literal",
                        fadeMode: "FADE_IN",
                        fadeModeType: "literal",
                        speed: interaction.duration,
                        speedType: "literal",
                        delay: 0,
                        delayType: "literal",
                        useStack: false,
                        useStackType: "literal"
                    }
                ]
            });
            layoutComponent(nav, index);
            allComponents.push(nav);
            wireTrigger(store, page, interaction, nav, allLines, touchedWidgets);
            index += 1;
        }
    }

    return {
        components: allComponents,
        connectionLines: allLines,
        touchedWidgets
    };
}

/**
 * Attaches generated flow to the page, replacing a previous generation run.
 */
export function applyPrototypeFlow(store: ProjectStore, page: Page) {
    store.undoManager.setCombineCommands(true);

    try {
        const generated = page.components.filter(
            (component: any) => component.generatedFromPrototype
        );
        const generatedIds = new Set(generated.map((c: any) => c.objID));

        // Drop trigger handlers this generator added on previous runs so a
        // re-run does not stack duplicate CLICKED/GESTURE handlers.
        if (generatedIds.size) {
            const widgets: any[] = [];
            const walk = (widget: any) => {
                if (!widget) return;
                widgets.push(widget);
                (widget.children || []).forEach(walk);
            };
            walk(page.lvglScreenWidget);
            for (const widget of widgets) {
                if (!widget.eventHandlers) continue;
                widget.eventHandlers = widget.eventHandlers.filter(
                    (handler: any) =>
                        !generatedIds.has(handler.generatedFromPrototypeFor)
                );
            }
            page.components = page.components.filter(
                (component: any) => !component.generatedFromPrototype
            );
        }

        if (generatedIds.size) {
            page.connectionLines = page.connectionLines.filter(
                line =>
                    !generatedIds.has(line.source) &&
                    !generatedIds.has(line.target)
            );
        }

        const result = generatePrototypeFlow(store, page);
        for (const component of result.components) {
            component.generatedFromPrototype = true;
        }
        page.components.push(...result.components);
        page.connectionLines.push(...result.connectionLines);
    } finally {
        store.undoManager.setCombineCommands(false);
    }
}
