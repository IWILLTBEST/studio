# IWILLTBEST Studio

[中文版](README.zh-CN.md)

A personal build of [EEZ Studio](https://github.com/eez-open/studio) that integrates LVGL widget editing contributions while they are going through upstream review, plus a built-in AI agent bridge for automation. It tracks `eez-open/studio` `master` and is regularly rebased/merged onto it — everything already merged upstream is taken from upstream directly.

## What this fork adds on top of upstream `master`

### LVGL widget native editing (upstream PRs)

| Widget | Upstream PR | Status | Highlights |
|---|---|---|---|
| Chart | [eez-open/studio#1051](https://github.com/eez-open/studio/pull/1051) | **merged upstream** | series (identifier → `state->` handle, color, axis, range), per-series editor-only *Preview value* |
| Table | [eez-open/studio#1052](https://github.com/eez-open/studio/pull/1052) | **merged upstream** | row count, columns with width/headers |
| MessageBox | [eez-open/studio#1055](https://github.com/eez-open/studio/pull/1055) | **merged upstream** | title/text, buttons as real child widgets managed in a SPECIFIC array editor, per-button Event handlers |
| List | [eez-open/studio#1056](https://github.com/eez-open/studio/pull/1056) | open | button & text entries (`lv_list_add_button` / `lv_list_add_text`), bitmap/symbol/expression icons, per-entry Event handlers |
| TileView | [eez-open/studio#1057](https://github.com/eez-open/studio/pull/1057) | open | Tile child widgets with bitmask slide directions |
| Menu | [eez-open/studio#1058](https://github.com/eez-open/studio/pull/1058) | open | Menu page/section child widgets, first page shown via `lv_menu_set_page` |
| GIF | — (fork-only, see [#758](https://github.com/eez-open/studio/issues/758)) | fork | `lv_gif_create` + `lv_gif_set_src` with raw GIF bytes embedded as an `lv_img_dsc_t`; requires `LV_USE_GIF=1` on the device; requires `LV_USE_GIF=1` on the device; the fork ships editor wasm rebuilt with `LV_USE_GIF` for 9.2.2/9.3.0/9.4.0/9.5.0 (upstream 8.4.0 already has it), so the animation plays in Run mode; a per-widget *From file system* switch streams the GIF from the device file system instead (`lv_gif_set_src(obj, "S:/ui_image_x.gif")`, the .gif file is copied next to the generated sources, path prefix from the build *File system path* setting), or points verbatim at an existing device file via the optional *File* property (nothing is emitted - Source then serves only as the editor preview stand-in) |

Related example projects: [eez-open/eez-project-examples#4](https://github.com/eez-open/eez-project-examples/pull/4) (merged) and [#5](https://github.com/eez-open/eez-project-examples/pull/5) (open) — the examples replicate the official LVGL documentation examples.

### More UI languages (v0.34.0)

French, Russian, Spanish and Arabic join English and 简体中文 under Settings → Localization → Language, each with a dictionary covering every UI string. Arabic switches the editor to right-to-left layout. Ported from the upstream pull request [eez-open/studio#1100](https://github.com/eez-open/studio/pull/1100).

### LVGL 9.6 simulator event fix (v0.34.0)

Fixes event dispatch in the LVGL 9.6 Run simulator ([#1](https://github.com/IWILLTBEST/studio/issues/1)): widgets with an assignable value (Slider, Arc, Dropdown, Roller, Spinbox, Textarea…) snapped back to the variable's default value on the next tick. Simulator only — exported firmware code is not affected.

### Figma-style UI redesign (v0.33.0)

A full pass over the editor shell and controls to feel like Figma — the object
model and project format are untouched:

- **Shell**: left activity bar (with resource sub-icons: styles/fonts/bitmaps/themes/LVGL groups moved off the right border), pages + widget-structure stacked panel, floating bottom toolbar that also stays in Run mode, command palette (`Ctrl+Shift+P`, sourced from the live application menu).
- **Geometry fields (X/Y/W/H)**: Figma-style rows with the axis letter inside the field; hold the label and drag horizontally to scrub the value — a whole drag is one undo step. Content-sized widgets (GIF/Label/…) render the value inert (not clickable/focusable, dimmed) with a live unit dropdown to switch back to px/%.
- **Structure tree**: selecting a parent highlights the whole subtree as a continuous rounded block; hovering a row outlines the widget on the canvas.
- **Unified controls**: borderless raised inputs everywhere, color fields with the swatch embedded and focus blue ring, custom dropdown menus and select replacement (also inside dialogs), ghost toolbar buttons with hand-drawn tooltips.
- Full zh-CN localization of every new string (see below).

### LVGL 9.6.0 support (v0.32.0)

- LVGL 9.6.0 in the version registry: style/event constant tables adapted to 9.6 (official `CHECKED`/`UNCHECKED` enums, `GESTURE_*` etc.), editor wasm runtime rebuilt for 9.6 with the `lv_gif_*` family exported.
- C export output stays compatible with 9.5 (`IMG→IMAGE` is an upstream enum rename).
- Verified end-to-end on ESP32-P4 hardware (dual GIF widgets playing).

### Chinese (zh-CN) UI localization (v0.31.x)

A complete UI dictionary (1290+ entries, zero gaps) covering the whole editor
interface including all redesigned areas above; switch language in Settings
without a restart.

### AI agent bridge

A built-in HTTP tool server (`packages/ai-agent`, listening on `127.0.0.1:17620`) that exposes the open project for automation: object-level editing (create/update/delete widgets), project build and check, canvas screenshots, debug/run control with input injection (click/swipe), style and asset tooling. It is what we use for headless and CI verification of the widget work above.

Start it like the official app; the bridge starts automatically with the main window. Tools are invoked with `POST /tool` and a JSON body `{"tool": "<name>", "args": {...}}`.

## Build

Installers for every integrated release are on the [Releases](https://github.com/IWILLTBEST/studio/releases) page (latest: [v0.34.0](https://github.com/IWILLTBEST/studio/releases/tag/v0.34.0) — more UI languages + LVGL 9.6 simulator event fix).

From source, same as upstream:

```bash
npm install
npm run build
```

## Relationship to upstream

- Based on `eez-open/studio` `master` (see the merge commits for the exact base).
- The widget PRs live in [IWILLTBEST/studio-upstream](https://github.com/IWILLTBEST/studio-upstream) as clean single-purpose branches; this repository is the personal integration branch that merges them for daily use.
- Once a PR is merged upstream, the local cherry-picked/merged copy is dropped in favor of the upstream version at the next rebase onto upstream `master`.

## Ownership and License

The contributors are listed in CONTRIB.TXT. This project uses the GPL v3 license, see LICENSE.TXT.
EEZ Studio uses the [C4.1 (Collective Code Construction Contract)](http://rfc.zeromq.org/spec:22) process for contributions.

_Important note: Envox d.o.o. does not claim any ownership rights to the source code generated by the `Build` command except in the case of a project that uses EEZ Flow when it is given under the MIT license._
_The user owns the `.eez-project` file and all the source code generated from the file template definitions that are part of `eez-project` file. EEZ Studio may also generate files that are under MIT, BSD 2.0 or Public Domain license._

## Links

-   [EEZ Studio web page](https://www.envox.eu/studio/studio-introduction/)
-   [Upstream repository](https://github.com/eez-open/studio)
-   [Discord](https://discord.gg/q5KAeeenNG) server
-   [eez-project-examples](https://github.com/eez-open/eez-project-examples)
