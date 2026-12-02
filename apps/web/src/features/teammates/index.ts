// Teammates: a teammate's page and its tabs, the form that creates and edits one, duplicating
// one, and the areas of life that group them. Code outside this folder imports only from here,
// or from `server.ts` for the server side.
export { TeammateForm } from "./components/teammate-form";
export { DuplicateTeammateDialog } from "./components/duplicate-teammate";
export { TeammateView } from "./components/teammate-view";
export { AreaDialog } from "./components/area-dialog";
export { AreaMenu } from "./components/area-menu";
export { useAreaActions, useFoldedAreas } from "./areas";
