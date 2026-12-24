/**
 * Visual Sync Engine: the Abstract Visual Tree (JSX elements mapped to source ranges), Tailwind
 * utilities as design variables, targeted source patches with conflict detection, and undo/redo.
 * Pure functions shared by the web editor, the API and the tests.
 */
export * from "./avt.js";
export * from "./jsx-scan.js";
export * from "./tailwind.js";
export * from "./patch.js";
export * from "./history.js";
export * from "./selection.js";
