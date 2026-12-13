import './workbench-controls.css'

// Appearance only. Routing, link text and selected state stay with the host.
export const workbenchControls = {
  start: 'qx-workbench-start',
  viewSwitch: 'qx-workbench-switch',
  recentPane: 'qx-workbench-pane',
  allPane: 'qx-workbench-pane qx-workbench-pane--all',
} as const
