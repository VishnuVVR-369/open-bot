// The computer: each teammate's screen, watching and taking one over, and the computer page.
// Code outside this folder imports only from here, or from `server.ts` for the server side.
export { ComputerPage } from "./components/computer-page";
export { ComputerPanel } from "./components/computer-panel";
export { ScreenView } from "./components/screen-view";
export { ComputerOffline, EgressPathIcon, egressPathTone } from "./components/screen-status";
export { DismissRequestButton, TakeOverButton } from "./components/takeover-buttons";
export { useComputer } from "./hooks";
